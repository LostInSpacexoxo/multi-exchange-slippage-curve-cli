import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import {
  mkdtempSync,
  readFileSync,
  writeFileSync,
  statSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import nock from "nock";
import { route, cancelOwned } from "../dist/journal.js";
import { planSplit, fetchBooks, venues } from "../dist/index.js";
process.env.NO_PROXY = "*";
nock.disableNetConnect();
function setup(t) {
  process.env.HOME = mkdtempSync(join(tmpdir(), "slip-"));
  t.after(() => {
    rmSync(process.env.HOME, { recursive: true, force: true });
    nock.cleanAll();
  });
  process.env.GATEIO_API_KEY = randomBytes(16).toString("hex");
  process.env.GATEIO_API_SECRET = randomBytes(16).toString("hex");
  return join(
    process.env.HOME,
    ".multi-exchange-slippage-curve-cli",
    "orders.json",
  );
}
const { books } = await fetchBooks("BTC/USDT", { fixture: true });
const plan = planSplit([books[0]], "buy", 50);
test("caps, size rounding and incomplete books", () => {
  assert.throws(() => planSplit(books, "buy", 251), /Session/);
  assert.throws(() => planSplit([books[0]], "buy", 101), /Per-order/);
  assert.throws(
    () => planSplit([{ ...books[0], asks: [[100100, 0.00001]] }], "buy", 50),
    /depth/,
  );
  assert.throws(
    () => planSplit([{ ...books[0], step: "1" }], "sell", 1),
    /minimum/,
  );
  assert.ok(Number(plan.reservedUsd) <= 50);
  assert.ok(planSplit(books, "sell", 50, 2).orders.length <= 2);
});
test("no dry-run writes, no live fixtures, preflight every credential", async (t) => {
  const file = setup(t);
  delete process.env.KUCOIN_API_KEY;
  assert.equal((await route(plan)).dryRun, true);
  await assert.rejects(route(plan, true, true), /fixture/);
  await assert.rejects(
    route(planSplit(books, "buy", 50), true),
    /KUCOIN_API_KEY/,
  );
  assert.throws(() => statSync(file));
});
test("journal binds exact order to owner and market and only cancels it once", async (t) => {
  const file = setup(t);
  nock(/https:\/\/.+/)
    .post(/spot\/orders/)
    .reply(200, { id: "123", status: "open" });
  await route(plan, true);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  const raw = readFileSync(file, "utf8");
  for (const field of ["GATEIO_API_KEY", "GATEIO_API_SECRET"])
    assert.ok(!raw.includes(process.env[field]));
  assert.deepEqual((await cancelOwned(["htx"])).orders, []);
  assert.equal((await cancelOwned(venues)).orders[0].id, "123");
  writeFileSync(file, raw.replace('"123"', '"234"'));
  await assert.rejects(cancelOwned(venues, true), /ownership/);
  writeFileSync(file, raw);
  const apiKey = process.env.GATEIO_API_KEY;
  process.env.GATEIO_API_KEY = randomBytes(16).toString("hex");
  await assert.rejects(cancelOwned(venues, true), /ownership/);
  process.env.GATEIO_API_KEY = apiKey;
  nock(/https:\/\/.+/)
    .delete(/spot\/orders\/123/)
    .reply(500, {});
  await assert.rejects(cancelOwned(venues, true), /unconfirmed/);
  nock(/https:\/\/.+/)
    .delete(/spot\/orders\/123/)
    .reply(200, { id: "123" });
  assert.equal((await cancelOwned(venues, true)).orders[0].state, "closed");
  assert.deepEqual((await cancelOwned(venues, true)).orders, []);
});
test("durable reservation on ambiguous error blocks retries and concurrent sessions", async (t) => {
  const file = setup(t);
  nock(/https:\/\/.+/)
    .post(/spot\/orders/)
    .reply(500, {});
  const pending = route(plan, true);
  await assert.rejects(route(plan, true), /locked/);
  await assert.rejects(pending, /uncertain/);
  assert.equal(JSON.parse(readFileSync(file))[0].state, "pending");
  await assert.rejects(route(plan, true), /Unresolved/);
  assert.deepEqual((await cancelOwned(venues)).orders, []);
});
test("daily usage includes closed orders, open cap spans UTC days", async (t) => {
  const file = setup(t);
  nock(/https:\/\/.+/)
    .post(/spot\/orders/)
    .reply(200, { id: "123", status: "closed" });
  await route(plan, true);
  const [entry] = JSON.parse(readFileSync(file));
  writeFileSync(file, JSON.stringify(Array(11).fill(entry)));
  await assert.rejects(route(plan, true), /Daily/);
  writeFileSync(
    file,
    JSON.stringify(
      Array(10).fill({ ...entry, day: "2020-01-01", state: "open" }),
    ),
  );
  await assert.rejects(route(plan, true), /Open order/);
  writeFileSync(file, "{}");
  await assert.rejects(route(plan, true), /Invalid order journal/);
});

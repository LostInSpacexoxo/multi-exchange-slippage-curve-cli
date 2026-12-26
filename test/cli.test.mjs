import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import { csvCell } from "../dist/output.js";
function cli(command, success = true) {
  const home = mkdtempSync(join(tmpdir(), "slip-cli-"));
  try {
    const { status, stdout, stderr } = spawnSync(
      process.execPath,
      ["--import", "./test/offline.mjs", "dist/cli.js", ...command.split(" ")],
      {
        encoding: "utf8",
        env: { HOME: home, PATH: process.env.PATH },
        timeout: 15000,
      },
    );
    assert.equal(status, success ? 0 : 1, stderr);
    return success ? stdout : stderr;
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}
test("CSV formula injection, quotes, delimiters and line breaks", () => {
  for (const s of [
    "=HYPERLINK(1)",
    " +12",
    "-1",
    "@X",
    "\tX",
    "\uFEFF=1",
    "＝1",
  ])
    assert.equal(csvCell(s), "'" + s);
  assert.equal(csvCell('a,b"\n'), '"a,b""\n"');
  assert.equal(csvCell(-12), "-12");
});
test("curve defaults, CSV subset, comparison and split table", () => {
  const rows = JSON.parse(cli("curve --symbol BTC/USDT --fixture --json")).rows;
  assert.equal(rows.length, 132);
  assert.equal(rows.filter((x) => x.venue === "consolidated").length, 12);
  const csv = cli(
    "curve --symbol ETH/USDT --fixture --side sell --exchanges bybit,htx --tiers 50 --csv",
  )
    .trim()
    .split("\r\n");
  assert.equal(csv.length, 4);
  assert.match(csv[3], /^true,consolidated,multiple,sell,50,/);
  const comparison =
    "compare --symbol BTC/USDT --fixture --side buy --notional-usd 50000";
  assert.match(cli(comparison + " --table"), /Saved vs/);
  assert.ok(JSON.parse(cli(comparison + " --json")).usdSaved > 0);
});
test("order commands default to dry-run and forbid fixture execution or external IDs", () => {
  const args =
    "plan-split --symbol BTC/USDT --fixture --side sell --notional-usd 50 --max-venues 2";
  const plan = JSON.parse(cli(args));
  assert.ok(plan.dryRun && plan.fixture);
  assert.equal(plan.orders.length, 2);
  const error = cli(args + " --live", false);
  assert.match(error, /SIEBLY referral.*0.1% builder fee/);
  assert.match(error, /Fixture/);
  assert.deepEqual(JSON.parse(cli("cancel-owned")), {
    dryRun: true,
    orders: [],
  });
  cli("cancel-owned --order-id 123 --live", false);
});
test("malformed inputs and conflicting flags fail", () => {
  for (const args of [
    "--tiers NaN",
    "--side bid",
    "--json --csv",
    "--live",
    "--exchanges madeup",
  ])
    cli("curve --fixture --symbol BTC/USDT " + args, false);
});

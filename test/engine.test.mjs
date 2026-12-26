import test from "node:test";
import assert from "node:assert/strict";
import { compare, curve, normalizeBook } from "../dist/index.js";

const a = normalizeBook(
  "gateio",
  "BTC_USDT",
  [
    [98, 2],
    [99, 1],
  ],
  [
    [103, 2],
    [101, 1],
  ],
);
const b = normalizeBook("okx", "BTC-USDT", [[98.5, 4]], [[102, 4]]);
test("sorted price priority, quote sizing, local and common references", () => {
  const r = compare([a, b], "buy", 203);
  assert.equal(r.globalMid, 100);
  assert.equal(r.split.vwap, 101.5);
  assert.equal(r.split.worstPrice, 102);
  assert.equal(r.split.globalSlippageBps, 150);
  assert.deepEqual(
    r.split.allocations.map((x) => x.notionalUsd),
    [101, 102],
  );
  const best = r.ranking[0];
  assert.equal(best.venue, "gateio");
  assert.ok(Math.abs(best.vwap - 203 / (1 + 102 / 103)) < 1e-10);
  assert.ok(Math.abs(r.bpsSaved - (best.globalSlippageBps - 150)) < 1e-10);
  assert.equal(r.usdSaved, (203 * r.bpsSaved) / 10000);
  assert.notEqual(
    r.ranking[1].venueSlippageBps,
    r.ranking[1].globalSlippageBps,
  );
});
test("sell direction, partial depth, no fictitious savings", () => {
  const r = compare([a, b], "sell", 500);
  assert.equal(r.split.worstPrice, 98);
  assert.equal(r.split.exhausted, false);
  assert.equal(r.ranking[0].coveragePct, 78.8);
  assert.equal(r.ranking[0].exhausted, true);
  assert.equal(r.bpsSaved, null);
  assert.equal(compare([a, b], "sell", 99).split.globalSlippageBps, 100);
  assert.equal(compare([a, b], "sell", 700).split.exhausted, true);
  assert.equal(compare([a, b], "buy", 307).ranking[0].exhausted, false);
});
test("venue limit selects full depth over a small best quote", () => {
  const r = compare([a, b], "buy", 350, 1);
  assert.equal(r.split.allocations[0].venue, "okx");
  assert.equal(r.bpsSaved, 0);
  assert.equal(curve([a, b]).length, 36);
});
test("invalid inputs fail closed", () => {
  for (const levels of [[], [[0, 1]], [[1, NaN]], [[2, -1]], [[3, 1]]])
    assert.throws(() => normalizeBook("gateio", "X", levels, [[2, 1]]));
  for (const n of [0, -1, Infinity, NaN])
    assert.throws(() => compare([a], "buy", n));
  assert.throws(() => compare([a, a], "buy", 1));
  assert.throws(() => compare([], "sell", 1));
  assert.throws(() => compare([a], "both", 1));
  assert.throws(() => compare([a], "buy", 1, 0));
});

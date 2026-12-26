import test from "node:test";
import assert from "node:assert/strict";
import nock from "nock";
import { fetchBooks, venues, planSplit } from "../dist/index.js";

process.env.NO_PROXY = "*";
nock.disableNetConnect();
const book = { bids: [["99", "2"]], asks: [["101", "3"]] };
const short = { b: book.bids, a: book.asks };
test("real SDKs use public routes and normalize ten book shapes", async () => {
  const responses = {
    "/spot/order_book": book,
    "/market/orderbook/level2_100": { code: "200000", data: book },
    "/market/product_book": {
      pricebook: {
        bids: [{ price: "99", size: "2" }],
        asks: [{ price: "101", size: "3" }],
      },
    },
    "/public/Depth": { error: [], result: { XBTUSDT: book } },
    "/market/depth": { status: "ok", tick: book },
    "/api/v3/depth": book,
    "/v5/market/orderbook": { retCode: 0, result: short },
    "/market/books": { code: "0", msg: "", data: [book] },
    "/api/v3/market/orderbook": { code: "00000", data: short },
  };
  const settings = {
    "/spot/currency_pairs/BTC_USDT": { amount_precision: 5 },
    "/api/v2/symbols/BTC-USDT": {
      code: "200000",
      data: { baseIncrement: "0.00001" },
    },
    "/market/products/BTC-USDT": { base_increment: "0.00001" },
    "/public/AssetPairs": {
      error: [],
      result: { XBTUSDT: { lot_decimals: 5 } },
    },
    "/settings/common/market-symbols": {
      status: "ok",
      data: [{ symbol: "btcusdt", ap: 5 }],
    },
    "/api/v3/exchangeInfo": {
      symbols: [{ filters: [{ filterType: "LOT_SIZE", stepSize: "0.00001" }] }],
    },
    "/market/instruments-info": {
      retCode: 0,
      result: { list: [{ lotSizeFilter: { basePrecision: "0.00001" } }] },
    },
    "/public/instruments": { code: "0", msg: "", data: [{ lotSz: "0.00001" }] },
    "/api/v3/market/instruments": {
      code: "00000",
      data: [{ symbol: "BTCUSDT", quantityPrecision: "5" }],
    },
  };
  const requests = [];
  for (const [suffix, body] of Object.entries({ ...responses, ...settings })) {
    nock(/https:\/\/.+/)
      .get((path) => path.split("?")[0].endsWith(suffix))
      .reply(function (path) {
        requests.push([path, this.req.headers]);
        return [200, body];
      });
  }
  const info = {
    allPerpMetas: [{ universe: [] }],
    perpDexs: [null],
    spotMeta: {
      tokens: [
        { index: 0, name: "USDC", szDecimals: 2 },
        { index: 1, name: "UBTC", szDecimals: 5 },
      ],
      universe: [{ name: "@7", index: 7, tokens: [1, 0] }],
    },
    l2Book: {
      coin: "@7",
      levels: [[{ px: "99", sz: "2" }], [{ px: "101", sz: "3" }]],
    },
  };
  nock(/https:\/\/.+/)
    .post("/info")
    .times(4)
    .reply(function (path, body) {
      requests.push([path, this.req.headers]);
      if (body.type === "l2Book") assert.equal(body.coin, "@7");
      return [200, info[body.type]];
    });
  const result = await fetchBooks("BTC/USDT", { trading: true });
  assert.deepEqual(result.errors, []);
  assert.equal(requests.length, 22);
  for (const [, headers] of requests)
    assert.doesNotMatch(
      Object.keys(headers).join(","),
      /authorization|api-key|signature/i,
    );
  assert.deepEqual(
    result.books.map((b) => b.venue),
    venues,
  );
  for (const b of result.books) {
    assert.equal(b.step, "0.00001");
    assert.equal(planSplit([b], "sell", 50).orders[0].size, "0.50505");
    assert.deepEqual(b.bids, [[99, 2]]);
    assert.deepEqual(b.asks, [[101, 3]]);
  }
  assert.equal(result.books[3].assetId, 10007);
});
test("HTX settings omit symbols and one bad venue is isolated", async () => {
  nock(/https:\/\/.+/)
    .get("/v1/settings/common/market-symbols")
    .reply(200, { status: "ok", data: [{ symbol: "ethusdt", ap: 5 }] });
  nock(/https:\/\/.+/)
    .get("/market/depth")
    .query(true)
    .reply(200, { status: "ok", tick: book });
  nock(/https:\/\/.+/)
    .get(/product.*/)
    .reply(500, { message: "never forward SDK errors" });
  const r = await fetchBooks("ETH/USDT", {
    exchanges: ["coinbase", "htx"],
    trading: true,
  });
  assert.equal(r.books[0]?.step, "0.00001");
  assert.deepEqual(
    r.errors.map((e) => e.venue),
    ["coinbase"],
  );
  assert.doesNotMatch(JSON.stringify(r), /never forward/);
});
test("offline fixtures deterministic and validated", async () => {
  const r = await fetchBooks("eth/usdt", { fixture: true });
  assert.equal(r.books.length, 10);
  assert.deepEqual(r, await fetchBooks("ETH/USDT", { fixture: true }));
  await assert.rejects(fetchBooks("X", { fixture: true }));
  await assert.rejects(
    fetchBooks("BTC/USD", { fixture: true, exchanges: ["oops"] }),
  );
});

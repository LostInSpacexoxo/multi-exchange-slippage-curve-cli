import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes, generateKeyPairSync } from "node:crypto";
import nock from "nock";
import { venues, fetchBooks, planSplit } from "../dist/index.js";
import { credentials, submit, cancel } from "../dist/private.js";
process.env.NO_PROXY = "*";
nock.disableNetConnect();
function setup(venue) {
  const prefix = venue.toUpperCase();
  process.env[prefix + "_API_KEY"] = randomBytes(16).toString("hex");
  process.env[prefix + "_API_SECRET"] = randomBytes(32).toString("base64");
  process.env[prefix + "_API_PASSPHRASE"] = randomBytes(16).toString("hex");
  if (venue === "hyperliquid")
    process.env.HYPERLIQUID_PRIVATE_KEY =
      "0x" + randomBytes(32).toString("hex");
  if (venue === "coinbase") {
    process.env.COINBASE_API_SECRET = generateKeyPairSync("ec", {
      namedCurve: "prime256v1",
    }).privateKey.export({ format: "pem", type: "sec1" });
  }
  if (venue === "htx") process.env.HTX_ACCOUNT_ID = "1234";
  return credentials(venue);
}
const id = "98765";
const responses = {
  gateio: { id },
  kucoin: { code: "200000", data: { orderId: id } },
  coinbase: { success: true, success_response: { order_id: id } },
  hyperliquid: {
    status: "ok",
    response: {
      type: "order",
      data: { statuses: [{ filled: { oid: Number(id) } }] },
    },
  },
  kraken: { error: [], result: { txid: [id] } },
  htx: { status: "ok", data: id },
  binance: { orderId: Number(id), status: "FILLED" },
  bybit: { retCode: 0, result: { orderId: id } },
  okx: { code: "0", msg: "", data: [{ ordId: id, sCode: "0" }] },
  bitget: { code: "00000", data: { orderId: id } },
};
for (const venue of venues)
  test("signed IOC with SDK attribution: " + venue, async (t) => {
    t.after(() => nock.cleanAll());
    const auth = setup(venue);
    const { books } = await fetchBooks("BTC/USDT", {
      fixture: true,
      exchanges: [venue],
    });
    const [order] = planSplit(books, "buy", 50).orders;
    const calls = [];
    nock(/https:\/\/.+/)
      .persist()
      .post(/.*/)
      .reply(function (path, raw) {
        const headers = this.req.headers;
        const query = Object.fromEntries(
          new URLSearchParams(path.split("?")[1]),
        );
        const body =
          typeof raw === "string"
            ? Object.fromEntries(new URLSearchParams(raw))
            : raw;
        if (path === "/info")
          return [200, body.type === "userRole" ? { role: "user" } : 100];
        calls.push({ headers, query, body });
        if (body.action?.type === "setReferrer")
          return [200, { status: "ok", response: { type: "default" } }];
        return [200, responses[venue]];
      });
    let result;
    try {
      result = await submit(order, auth);
    } catch {
      assert.fail(
        "Signed submission failed (" + calls.length + " intercepted)",
      );
    }
    assert.equal(result.id, id);
    const {
      headers: h,
      query: q,
      body: b,
    } = calls.find((c) => c.body.action?.type !== "setReferrer");
    switch (venue) {
      case "gateio":
        assert.ok(h.sign);
        assert.equal(h["x-gate-channel-id"], "gateapinode");
        assert.equal(b.time_in_force, "ioc");
        break;
      case "kucoin":
        assert.ok(h["kc-api-sign"] && h["kc-api-partner-sign"]);
        assert.equal(h["kc-api-partner"], "NODESDK");
        assert.equal(b.timeInForce, "IOC");
        break;
      case "coinbase":
        assert.ok(h.authorization?.startsWith("Bearer "));
        assert.match(h["user-agent"], /^cbnode\//);
        assert.match(b.client_order_id, /^cbnode/);
        assert.ok(b.order_configuration.sor_limit_ioc.limit_price);
        break;
      case "hyperliquid": {
        assert.ok(b.signature?.r);
        assert.equal(b.action.orders[0].t.limit.tif, "Ioc");
        assert.deepEqual(b.action.builder, {
          b: "0x72f1ad41b790228c4bc4c08eb1e007bf6e4448c2",
          f: 100,
        });
        const referral = calls.find(
          (c) => c.body.action.type === "setReferrer",
        );
        assert.ok(referral?.body.signature?.r);
        assert.equal(referral.body.action.code, "SIEBLY");
        break;
      }
      case "kraken":
        assert.ok(h["api-sign"]);
        assert.equal(b.broker, "AA56 N84G TOOP ELJQ");
        assert.equal(b.timeinforce, "IOC");
        break;
      case "htx":
        assert.ok(q.Signature);
        assert.equal(b.channel_code, "AA8568bd0c");
        assert.match(b["client-order-id"], /^AA8568bd0c/);
        assert.equal(b.type, "buy-ioc");
        break;
      case "binance":
        assert.ok(q.signature || b.signature);
        assert.match(q.newClientOrderId || b.newClientOrderId, /^x-C5MUFJUJ/);
        assert.equal(q.timeInForce || b.timeInForce, "IOC");
        break;
      case "bybit":
        assert.ok(h["x-bapi-sign"]);
        assert.equal(h["x-referer"], "bybitapinode");
        assert.equal(b.timeInForce, "IOC");
        break;
      case "okx":
        assert.ok(h["ok-access-sign"]);
        assert.equal(b.tag, "159881cb7207BCDE");
        assert.equal(b.ordType, "ioc");
        break;
      case "bitget":
        assert.ok(h["access-sign"]);
        assert.equal(h["x-channel-api-code"], "hbnni");
        assert.equal(b.force, "ioc");
        break;
    }
  });

const canceled = {
  ...responses,
  coinbase: { results: [{ success: true, order_id: id }] },
  kraken: { error: [], result: { count: 1 } },
  binance: { orderId: Number(id), status: "CANCELED" },
  hyperliquid: {
    status: "ok",
    response: { type: "cancel", data: { statuses: ["success"] } },
  },
};
for (const venue of venues)
  test("cancel targets one ID: " + venue, async (t) => {
    t.after(() => nock.cleanAll());
    const auth = setup(venue);
    const {
      books: [book],
    } = await fetchBooks("BTC/USDT", { fixture: true, exchanges: [venue] });
    const method = ["gateio", "kucoin", "binance"].includes(venue)
      ? "delete"
      : "post";
    let addressed = false;
    nock(/https:\/\/.+/)
      .persist()
      .intercept(/.*/, method.toUpperCase())
      .reply(function (path, raw) {
        if (raw?.action?.type === "setReferrer")
          return [200, { status: "ok", response: { type: "default" } }];
        addressed = path.includes(id) || JSON.stringify(raw)?.includes(id);
        return [200, canceled[venue]];
      });
    const ok = await cancel(
      { venue, id, market: book.market, assetId: book.assetId },
      auth,
    ).catch(() => false);
    assert.ok(addressed);
    assert.equal(ok, true);
  });

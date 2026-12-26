import { createHash } from "node:crypto";
import { RestClient as Gate } from "gateio-api";
import { SpotClient as Kucoin } from "kucoin-api";
import { CBAdvancedTradeClient as Coinbase } from "coinbase-api";
import { RestClient as Hyperliquid } from "@siebly/hyperliquid-api";
import { SpotClient as Kraken } from "@siebly/kraken-api";
import { SpotClient as Htx } from "@siebly/htx-api";
import { MainClient as Binance } from "binance";
import { RestClientV5 as Bybit } from "bybit-api";
import { RestClient as Okx } from "okx-api";
import { RestClientV2 as Bitget } from "bitget-api";
import { network } from "./books.js";
import { check, type Venue } from "./engine.js";
import type { Order } from "./plan.js";

function required(name: string) {
  const value = process.env[name]?.trim();
  check(value, "Missing " + name);
  return value;
}
export function credentials(venue: Venue) {
  const prefix = venue.toUpperCase();
  const apiKey =
    venue === "hyperliquid"
      ? required("HYPERLIQUID_PRIVATE_KEY")
      : required(prefix + "_API_KEY");
  const apiSecret =
    venue === "hyperliquid"
      ? ""
      : required(prefix + "_API_SECRET").replaceAll("\\n", "\n");
  const apiPass = ["kucoin", "okx", "bitget"].includes(venue)
    ? required(prefix + "_API_PASSPHRASE")
    : undefined;
  const account = venue === "htx" ? required("HTX_ACCOUNT_ID") : undefined;
  const owner = createHash("sha256")
    .update(JSON.stringify([venue, apiKey, account]))
    .digest("hex");
  return { apiKey, apiSecret, apiPass, account, owner };
}
type Auth = ReturnType<typeof credentials>;
function accepted(value: unknown, closed = false) {
  check(
    (typeof value === "string" || Number.isSafeInteger(value)) &&
      validId(String(value)),
    "Missing order ID",
  );
  return { id: String(value), closed };
}
export function validId(id: string) {
  return typeof id === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(id);
}
export async function submit(order: Order, auth: Auth) {
  const { apiKey, apiSecret, apiPass, account } = auth;
  const keys = { apiKey, apiSecret };
  const { venue, payload } = order;
  switch (venue) {
    case "gateio": {
      const r = await new Gate(keys, network).submitSpotOrder(payload);
      return accepted(r.id, r.status === "closed" || r.status === "cancelled");
    }
    case "kucoin":
      return accepted(
        (
          await new Kucoin(
            { ...keys, apiPassphrase: apiPass },
            network,
          ).submitHFOrder(payload)
        ).data.orderId,
      );
    case "coinbase": {
      const r = await new Coinbase(keys, network).submitOrder(payload);
      return accepted(r.success && r.success_response?.order_id);
    }
    case "hyperliquid": {
      const r = await new Hyperliquid(
        { privateKey: apiKey },
        network,
      ).submitOrder(payload);
      check(r.status === "ok", "Order failed");
      const status = r.response.data.statuses[0];
      check(status && !("error" in status), "Order failed");
      return "filled" in status
        ? accepted(status.filled.oid, true)
        : accepted(status.resting.oid);
    }
    case "kraken":
      return accepted(
        (await new Kraken(keys, network).submitOrder(payload)).result.txid[0],
      );
    case "htx":
      return accepted(
        (
          await new Htx(keys, network).submitOrder({
            ...payload,
            "account-id": account!,
          })
        ).data,
      );
    case "binance": {
      const r = await new Binance(
        { api_key: apiKey, api_secret: apiSecret },
        network,
      ).submitNewOrder(payload);
      return accepted(
        r.orderId,
        ["EXPIRED", "CANCELED", "FILLED", "EXPIRED_IN_MATCH"].includes(
          r.status,
        ),
      );
    }
    case "bybit": {
      const r = await new Bybit(
        { key: apiKey, secret: apiSecret },
        network,
      ).submitOrder(payload);
      return accepted(r.retCode === 0 && r.result.orderId);
    }
    case "okx": {
      const [r] = await new Okx({ ...keys, apiPass }, network).submitOrder(
        payload,
      );
      return accepted(r.sCode === "0" && r.ordId);
    }
    case "bitget": {
      const r = await new Bitget({ ...keys, apiPass }, network).spotSubmitOrder(
        payload,
      );
      return accepted(r.code === "00000" && r.data.orderId);
    }
  }
}

export interface Owned {
  venue: Venue;
  id: string;
  market: string;
  assetId?: number;
}
export async function cancel(
  { venue, id, market: symbol, assetId }: Owned,
  auth: Auth,
) {
  const { apiKey, apiSecret, apiPass } = auth;
  const keys = { apiKey, apiSecret };
  switch (venue) {
    case "gateio":
      return (
        (
          await new Gate(keys, network).cancelSpotOrder({
            order_id: id,
            currency_pair: symbol,
          })
        ).id === id
      );
    case "kucoin":
      return (
        (
          await new Kucoin(
            { ...keys, apiPassphrase: apiPass },
            network,
          ).cancelHFOrder({ orderId: id, symbol })
        ).data.orderId === id
      );
    case "coinbase": {
      const [r] = (
        await new Coinbase(keys, network).cancelOrders({ order_ids: [id] })
      ).results;
      return r.success && r.order_id === id;
    }
    case "hyperliquid": {
      check(
        assetId !== undefined &&
          Number.isSafeInteger(Number(id)) &&
          String(Number(id)) === id,
        "Invalid Hyperliquid order",
      );
      const r = await new Hyperliquid(
        { privateKey: apiKey },
        network,
      ).cancelOrders({ cancels: [{ a: assetId, o: Number(id) }] });
      return r.status === "ok" && r.response.data.statuses[0] === "success";
    }
    case "kraken": {
      const r = (await new Kraken(keys, network).cancelOrder({ txid: id }))
        .result;
      return r.count === 1 && !r.pending;
    }
    case "htx":
      return (
        (await new Htx(keys, network).cancelOrderById({ orderId: id })).data ===
        id
      );
    case "binance":
      return (
        String(
          (
            await new Binance(
              { api_key: apiKey, api_secret: apiSecret },
              network,
            ).cancelOrder({ symbol, orderId: id })
          ).orderId,
        ) === id
      );
    case "bybit": {
      const r = await new Bybit(
        { key: apiKey, secret: apiSecret },
        network,
      ).cancelOrder({ category: "spot", symbol, orderId: id });
      return r.retCode === 0 && r.result.orderId === id;
    }
    case "okx": {
      const [r] = await new Okx({ ...keys, apiPass }, network).cancelOrder({
        instId: symbol,
        ordId: id,
      });
      return r.sCode === "0" && r.ordId === id;
    }
    case "bitget": {
      const r = await new Bitget({ ...keys, apiPass }, network).spotCancelOrder(
        { symbol, orderId: id },
      );
      return r.code === "00000" && r.data.orderId === id;
    }
  }
}

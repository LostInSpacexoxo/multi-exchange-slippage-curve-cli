import { Decimal } from "decimal.js";
import { check, compare, type Venue, type Book, type Side } from "./engine.js";

export const caps = Object.freeze({
  orderUsd: 100,
  sessionUsd: 250,
  dailyUsd: 500,
  openOrders: 10,
});
function template(
  venue: Venue,
  symbol: string,
  side: Side,
  price: string,
  size: string,
  assetId?: number,
) {
  const upper = side === "buy" ? ("BUY" as const) : ("SELL" as const);
  switch (venue) {
    case "gateio":
      return {
        venue,
        payload: {
          currency_pair: symbol,
          account: "spot",
          side,
          type: "limit",
          amount: size,
          price,
          time_in_force: "ioc",
        },
      } as const;
    case "kucoin":
      return {
        venue,
        payload: {
          symbol,
          side,
          type: "limit",
          price,
          size,
          timeInForce: "IOC",
        },
      } as const;
    case "coinbase":
      return {
        venue,
        payload: {
          product_id: symbol,
          side: upper,
          order_configuration: {
            sor_limit_ioc: { base_size: size, limit_price: price },
          },
        },
      } as const;
    case "hyperliquid": {
      check(
        assetId !== undefined &&
          Number.isSafeInteger(assetId) &&
          assetId >= 10000 &&
          assetId < 100000,
        "Missing Hyperliquid spot ID",
      );
      const orders = [
        {
          a: assetId,
          b: side === "buy",
          p: price,
          s: size,
          r: false,
          t: { limit: { tif: "Ioc" as const } },
        },
      ];
      return { venue, payload: { orders, grouping: "na" } } as const;
    }
    case "kraken":
      return {
        venue,
        payload: {
          pair: symbol,
          type: side,
          ordertype: "limit",
          volume: size,
          price,
          timeinforce: "IOC",
        },
      } as const;
    case "htx":
      return {
        venue,
        payload: {
          symbol,
          "account-id": "<HTX_ACCOUNT_ID>",
          type: `${side}-ioc`,
          amount: size,
          price,
          source: "spot-api",
        },
      } as const;
    case "binance":
      return {
        venue,
        payload: {
          symbol,
          side: upper,
          type: "LIMIT",
          quantity: size,
          price,
          timeInForce: "IOC",
          newOrderRespType: "RESULT",
        },
      } as const;
    case "bybit":
      return {
        venue,
        payload: {
          category: "spot",
          symbol,
          side: side === "buy" ? "Buy" : "Sell",
          orderType: "Limit",
          qty: size,
          price,
          timeInForce: "IOC",
        },
      } as const;
    case "okx":
      return {
        venue,
        payload: {
          instId: symbol,
          tdMode: "cash",
          side,
          ordType: "ioc",
          sz: size,
          px: price,
        },
      } as const;
    case "bitget":
      return {
        venue,
        payload: {
          symbol,
          side,
          orderType: "limit",
          size,
          price,
          force: "ioc",
        },
      } as const;
  }
}

export function planSplit(
  books: readonly Book[],
  side: Side,
  target: number,
  maxVenues = 3,
) {
  check(target <= caps.sessionUsd, "Session notional cap exceeded");
  const { split } = compare(books, side, target, maxVenues);
  check(!split.exhausted, "Insufficient depth for split");
  const orders = split.allocations.map((leg) => {
    const b = books.find((book) => book.venue === leg.venue)!;
    check(b.step, "Size metadata required");
    const step = new Decimal(b.step);
    const price = new Decimal(leg.limitPrice);
    // Never spend more than the allocated quote amount at the buy limit.
    const raw = Decimal.min(
      leg.baseSize,
      new Decimal(leg.notionalUsd).div(price),
    );
    const size = raw.div(step).floor().mul(step);
    check(
      step.gt(0) &&
        size.gt(0) &&
        size.gte(b.minSize ?? 0) &&
        price.mul(size).gte(b.minValue ?? 0),
      `${b.venue}: order below market minimum`,
    );
    const reservePrice =
      side === "buy" ? price : Decimal.max(...b.bids.map((x) => x[0]));
    const reserve = reservePrice.mul(size).toDecimalPlaces(8, Decimal.ROUND_UP);
    check(reserve.lte(caps.orderUsd), "Per-order notional cap exceeded");
    return {
      ...template(
        b.venue,
        b.market,
        side,
        price.toFixed(),
        size.toFixed(),
        b.assetId,
      ),
      market: b.market,
      assetId: b.assetId,
      reservedUsd: reserve.toFixed(),
      size: size.toFixed(),
      price: price.toFixed(),
    };
  });
  const reservedUsd = Decimal.sum(...orders.map((o) => o.reservedUsd));
  check(reservedUsd.lte(caps.sessionUsd), "Session notional cap exceeded");
  return {
    side,
    notionalUsd: target,
    reservedUsd: reservedUsd.toFixed(),
    caps,
    orders,
  };
}
export type Plan = ReturnType<typeof planSplit>;
export type Order = Plan["orders"][number];

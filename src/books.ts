import { RestClient as Gate } from "gateio-api";
import { SpotClient as Kucoin } from "kucoin-api";
import { CBAdvancedTradeClient as Coinbase } from "coinbase-api";
import { RestClient as Hyperliquid } from "@siebly/hyperliquid-api";
import { SpotClient as Kraken } from "@siebly/kraken-api";
import { SpotClient as Htx } from "@siebly/htx-api";
import { MainClient as Binance } from "binance";
import { RestClientV5 as Bybit } from "bybit-api";
import { RestClient as Okx } from "okx-api";
import { RestClientV3 as Bitget } from "bitget-api";
import {
  check,
  normalizeBook,
  venues,
  type Venue,
  type Book,
  type Level,
} from "./engine.js";

export const network = { timeout: 8000, maxRedirects: 0 };
function marketFor(venue: Venue, pair: string) {
  const [base, quote] = pair.split("/");
  switch (venue) {
    case "gateio":
      return base + "_" + quote;
    case "kucoin":
    case "coinbase":
    case "okx":
      return base + "-" + quote;
    case "hyperliquid":
      return (["BTC", "ETH"].includes(base) ? "U" + base : base) + "/USDC";
    case "kraken":
      return (base === "BTC" ? "XBT" : base) + quote;
    case "htx":
      return (base + quote).toLowerCase();
    default:
      return base + quote;
  }
}

function synthetic(venue: Venue, pair: string, market: string): Book {
  const i = venues.indexOf(venue);
  const mid = pair.startsWith("BTC/")
    ? 100000
    : pair.startsWith("ETH/")
      ? 3000
      : 100;
  const levels = (sign: number) =>
    [15 + i * 3, 5000, 35000, 120000, 300000, 600000]
      .slice(0, i === 0 ? 5 : 6)
      .map((value, j): Level => [
        Number((mid * (1 + (sign * (1 + i + j * j * 4)) / 10000)).toFixed(6)),
        value / mid,
      ]);
  return {
    ...normalizeBook(venue, market, levels(-1), levels(1)),
    step: "0.00000001",
    ...(venue === "hyperliquid" ? { assetId: 10001 } : {}),
  };
}
function unit(decimals: unknown) {
  const n = Number(decimals);
  check(Number.isInteger(n) && n >= 0 && n <= 18, "Invalid size precision");
  return n === 0 ? "1" : "0." + "0".repeat(n - 1) + "1";
}
function rules(step: string, minSize: unknown = 0, minValue: unknown = 0) {
  check(Number(step) > 0 && Number.isFinite(Number(step)), "Missing size step");
  return { step, minSize: String(minSize), minValue: String(minValue) };
}
async function publicBook(
  venue: Venue,
  symbol: string,
  trading: boolean,
): Promise<Book> {
  function book(depth: {
    bids: readonly (readonly unknown[])[];
    asks: readonly (readonly unknown[])[];
  }) {
    return normalizeBook(venue, symbol, depth.bids, depth.asks);
  }
  switch (venue) {
    case "gateio": {
      const c = new Gate({}, network);
      const params = { currency_pair: symbol };
      const meta = trading ? await c.getSpotCurrencyPair(params) : null;
      return {
        ...book(await c.getSpotOrderBook({ ...params, limit: 100 })),
        ...(meta &&
          rules(
            unit(meta.amount_precision),
            meta.min_base_amount,
            meta.min_quote_amount,
          )),
      };
    }
    case "kucoin": {
      const c = new Kucoin({}, network);
      const meta = trading ? (await c.getSymbol({ symbol })).data : null;
      return {
        ...book((await c.getOrderBookLevel100({ symbol })).data),
        ...(meta && rules(meta.baseIncrement, meta.baseMinSize, meta.minFunds)),
      };
    }
    case "coinbase": {
      const c = new Coinbase({}, network);
      const params = { product_id: symbol };
      const meta = trading ? await c.getPublicProduct(params) : null;
      const { pricebook } = await c.getPublicProductBook({
        ...params,
        limit: 100,
      });
      const convert = (levels: typeof pricebook.bids) =>
        levels.map((x) => [x.price, x.size]);
      return {
        ...normalizeBook(
          venue,
          symbol,
          convert(pricebook.bids),
          convert(pricebook.asks),
        ),
        ...(meta &&
          rules(meta.base_increment, meta.base_min_size, meta.quote_min_size)),
      };
    }
    case "hyperliquid": {
      const c = new Hyperliquid({}, network);
      const asset = await c.resolveAsset(symbol);
      check(asset.kind === "spot", "Expected spot asset");
      const { levels } = await c.getOrderBook({ coin: symbol });
      const convert = (depth: (typeof levels)[0]) =>
        depth.map((x) => [x.px, x.sz]);
      return {
        ...normalizeBook(venue, symbol, convert(levels[0]), convert(levels[1])),
        assetId: asset.assetId,
        ...rules(unit(asset.szDecimals), 0, 10),
      };
    }
    case "kraken": {
      const c = new Kraken({}, network);
      const params = { pair: symbol };
      const meta = trading
        ? Object.values((await c.getAssetPairs(params)).result)[0]
        : null;
      return {
        ...book(
          Object.values(
            (await c.getOrderBook({ ...params, count: 100 })).result,
          )[0],
        ),
        ...(meta &&
          rules(unit(meta.lot_decimals), meta.ordermin, meta.costmin)),
      };
    }
    case "htx": {
      const c = new Htx({}, network);
      const meta = trading
        ? (await c.getMarketSymbolsSettings()).data.find(
            (x) => x.symbol === symbol,
          )
        : null;
      return {
        ...book((await c.getMarketDepth({ symbol, type: "step0" })).tick),
        ...(meta && rules(unit(meta.ap), meta.lominoa, meta.minov)),
      };
    }
    case "binance": {
      const c = new Binance({}, network);
      const meta = trading
        ? (await c.getExchangeInfo({ symbol })).symbols[0]
        : null;
      const lot = meta?.filters.find((x) => x.filterType === "LOT_SIZE");
      const min = meta?.filters.find(
        (x) => x.filterType === "NOTIONAL" || x.filterType === "MIN_NOTIONAL",
      );
      return {
        ...book(await c.getOrderBook({ symbol, limit: 100 })),
        ...(lot && rules(String(lot.stepSize), lot.minQty, min?.minNotional)),
      };
    }
    case "bybit": {
      const c = new Bybit({}, network);
      const params = { category: "spot" as const, symbol };
      const lot = trading
        ? (await c.getInstrumentsInfo(params)).result.list[0].lotSizeFilter
        : null;
      const { result } = await c.getOrderbook({ ...params, limit: 100 });
      return {
        ...normalizeBook(venue, symbol, result.b, result.a),
        ...(lot && rules(lot.basePrecision, 0, lot.minOrderAmt)),
      };
    }
    case "okx": {
      const c = new Okx({}, network);
      const meta = trading
        ? (await c.getInstruments({ instType: "SPOT", instId: symbol }))[0]
        : null;
      return {
        ...book((await c.getOrderBook({ instId: symbol, sz: "100" }))[0]),
        ...(meta && rules(meta.lotSz, meta.minSz)),
      };
    }
    case "bitget": {
      const c = new Bitget({}, network);
      const params = { category: "SPOT" as const, symbol };
      const meta = trading
        ? (await c.getInstruments(params)).data.find((x) => x.symbol === symbol)
        : null;
      const { data } = await c.getOrderBook({ ...params, limit: "100" });
      return {
        ...normalizeBook(venue, symbol, data.b, data.a),
        ...(meta &&
          rules(
            unit(meta.quantityPrecision),
            meta.minOrderQty,
            meta.minOrderAmount,
          )),
      };
    }
  }
}

export interface BookOptions {
  exchanges?: readonly Venue[];
  fixture?: boolean;
  trading?: boolean;
}
export function validateVenues(list: readonly Venue[]) {
  check(
    list.length &&
      new Set(list).size === list.length &&
      list.every((v) => venues.includes(v)),
    "Expected unique exchange names",
  );
}
export async function fetchBooks(
  symbol: string,
  { exchanges = venues, fixture = false, trading = false }: BookOptions = {},
) {
  symbol = symbol.toUpperCase();
  check(
    /^[A-Z0-9]{2,16}\/(USD|USDC|USDT)$/.test(symbol),
    "Expected BASE/USD, BASE/USDT or BASE/USDC",
  );
  validateVenues(exchanges);
  const results = await Promise.all(
    exchanges.map(async (venue) => {
      const market = marketFor(venue, symbol);
      try {
        const book = fixture
          ? synthetic(venue, symbol, market)
          : await publicBook(venue, market, trading);
        check(!trading || book.step, "Missing size metadata");
        return { book };
      } catch {
        return {
          error: {
            venue,
            market,
            message: "Market data unavailable or invalid",
          },
        };
      }
    }),
  );
  return {
    symbol,
    fixture,
    books: results.flatMap((r) => (r.book ? [r.book] : [])),
    errors: results.flatMap((r) => (r.error ? [r.error] : [])),
  };
}

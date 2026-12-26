import { Decimal } from "decimal.js";

export const venues = [
  "gateio",
  "kucoin",
  "coinbase",
  "hyperliquid",
  "kraken",
  "htx",
  "binance",
  "bybit",
  "okx",
  "bitget",
] as const;
export type Venue = (typeof venues)[number];
export type Side = "buy" | "sell";
export const defaultTiers = [
  1000, 5000, 25000, 100000, 250000, 1000000,
] as const;
export type Level = readonly [price: number, size: number];
export interface Book {
  venue: Venue;
  market: string;
  bids: Level[];
  asks: Level[];
  assetId?: number;
  step?: string;
  minSize?: string;
  minValue?: string;
}
export class InputError extends Error {}
export function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw new InputError(message);
}
export function normalizeBook(
  venue: Venue,
  market: string,
  bids: readonly (readonly unknown[])[],
  asks: readonly (readonly unknown[])[],
): Book {
  function levels(raw: typeof bids, direction: number) {
    check(raw.length, "Missing depth");
    return raw
      .map(([p, s]): Level => {
        const parse = (v: unknown) => {
          check(
            (typeof v === "string" || typeof v === "number") &&
              Number.isFinite(Number(v)) &&
              Number(v) > 0,
            "Invalid book level",
          );
          return Number(v);
        };
        return [parse(p), parse(s)];
      })
      .sort((a, b) => direction * (a[0] - b[0]));
  }
  const book = { venue, market, bids: levels(bids, -1), asks: levels(asks, 1) };
  check(book.bids[0][0] < book.asks[0][0], "Crossed or locked book");
  return book;
}

interface Offer {
  book: Book;
  price: number;
  size: number;
}
function walk(
  offers: Offer[],
  side: Side,
  target: number,
  globalMid: number,
  local?: number,
) {
  let remaining = new Decimal(target),
    base = new Decimal(0);
  const legs = new Map<
    Venue,
    {
      venue: Venue;
      market: string;
      value: Decimal;
      size: Decimal;
      limit: number;
    }
  >();
  let worstPrice = 0;
  for (const {
    book: { venue, market },
    price,
    size,
  } of offers) {
    const value = Decimal.min(remaining, new Decimal(price).mul(size));
    const quantity = value.div(price);
    const leg = legs.get(venue) ?? {
      venue,
      market,
      value: new Decimal(0),
      size: new Decimal(0),
      limit: price,
    };
    leg.value = leg.value.add(value);
    leg.size = leg.size.add(quantity);
    leg.limit = worstPrice = price;
    legs.set(venue, leg);
    remaining = remaining.sub(value);
    base = base.add(quantity);
    if (remaining.isZero()) break;
  }
  const filled = new Decimal(target).sub(remaining);
  const vwap = filled.div(base);
  const bps = (mid: number) =>
    vwap
      .sub(mid)
      .mul(side === "buy" ? 10000 : -10000)
      .div(mid)
      .toNumber();
  return {
    side,
    notionalUsd: target,
    filledUsd: filled.toNumber(),
    baseSize: base.toNumber(),
    vwap: vwap.toNumber(),
    worstPrice,
    venueMid: local ?? null,
    globalMid,
    venueSlippageBps: local ? bps(local) : null,
    globalSlippageBps: bps(globalMid),
    coveragePct: filled.mul(100).div(target).toNumber(),
    exhausted: !remaining.isZero(),
    allocations: [...legs.values()].map(
      ({ venue, market, value, size, limit }) => ({
        venue,
        market,
        notionalUsd: value.toNumber(),
        baseSize: size.toFixed(),
        limitPrice: limit,
      }),
    ),
  };
}
export type Fill = ReturnType<typeof walk>;
function rank(a: Fill, b: Fill) {
  return b.filledUsd - a.filledUsd || a.globalSlippageBps - b.globalSlippageBps;
}
export function compare(
  books: readonly Book[],
  side: Side,
  target: number,
  maxVenues: number = venues.length,
) {
  check(
    books.length &&
      books.every((b) => venues.includes(b.venue)) &&
      new Set(books.map((b) => b.venue)).size === books.length,
    "Expected distinct venue books",
  );
  check(side === "buy" || side === "sell", "Choose buy or sell");
  check(
    Number.isFinite(target) && target > 0,
    "Expected positive USD notional",
  );
  check(
    Number.isInteger(maxVenues) && maxVenues >= 1 && maxVenues <= venues.length,
    "Invalid max venues",
  );
  const sorted = books.map((b) => ({
    ...b,
    ...normalizeBook(b.venue, b.market, b.bids, b.asks),
  }));
  const globalMid =
    (Math.max(...sorted.map((b) => b.bids[0][0])) +
      Math.min(...sorted.map((b) => b.asks[0][0]))) /
    2;
  const offers = sorted.map((book) =>
    (side === "buy" ? book.asks : book.bids).map(([price, size]) => ({
      book,
      price,
      size,
    })),
  );
  const ranking = offers
    .map((depth, i) => {
      const b = sorted[i];
      return {
        venue: b.venue,
        market: b.market,
        ...walk(
          depth,
          side,
          target,
          globalMid,
          (b.asks[0][0] + b.bids[0][0]) / 2,
        ),
      };
    })
    .sort(rank);
  const merged = offers
    .flat()
    .sort((a, b) => (side === "buy" ? a.price - b.price : b.price - a.price));
  let split = walk(merged, side, target, globalMid);
  // At ten venues even the largest constrained search is only 252 subsets.
  if (split.allocations.length > maxVenues) {
    let best: Fill | undefined;
    for (let mask = 1; mask < 1 << books.length; mask++) {
      const subset = new Set(sorted.filter((_, i) => mask & (1 << i)));
      if (subset.size !== maxVenues) continue;
      const candidate = walk(
        merged.filter((o) => subset.has(o.book)),
        side,
        target,
        globalMid,
      );
      if (!best || rank(candidate, best) < 0) best = candidate;
    }
    split = best!;
  }
  const bpsSaved =
    ranking[0].exhausted || split.exhausted
      ? null
      : ranking[0].globalSlippageBps - split.globalSlippageBps;
  return {
    side,
    notionalUsd: target,
    globalMid,
    ranking,
    split,
    bpsSaved,
    usdSaved: bpsSaved === null ? null : (target * bpsSaved) / 10000,
  };
}
export function curve(
  books: readonly Book[],
  side: Side | "both" = "both",
  tiers: readonly number[] = defaultTiers,
) {
  check(tiers.length > 0, "No tiers");
  const sides: Side[] = side === "both" ? ["buy", "sell"] : [side];
  return sides.flatMap((s) =>
    tiers.flatMap((target) => {
      const { ranking, split } = compare(books, s, target);
      return [
        ...ranking,
        { venue: "consolidated" as const, market: "multiple", ...split },
      ];
    }),
  );
}

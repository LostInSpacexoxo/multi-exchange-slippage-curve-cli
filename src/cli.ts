#!/usr/bin/env node
import { parseArgs } from "node:util";
import {
  check,
  InputError,
  compare,
  curve,
  defaultTiers,
  venues,
  type Venue,
} from "./engine.js";
import { validateVenues, fetchBooks } from "./books.js";
import { route, cancelOwned } from "./journal.js";
import { caps, planSplit } from "./plan.js";
import { csv, table } from "./output.js";

const notice =
  "Hyperliquid uses the SIEBLY referral and a 0.1% builder fee. The SDK may submit referral and fee approval actions.";
const help = `multi-exchange-slippage-curve-cli 0.1.0

  curve --symbol BTC/USDT [--side buy|sell|both] [--tiers ${defaultTiers.join(",")}] [--json|--csv|--table]
  compare --symbol BTC/USDT --side buy|sell --notional-usd 50000 [--json|--table]
  plan-split --symbol BTC/USDT --side buy|sell --notional-usd 50 [--max-venues 3] [--live]
  cancel-owned [--live]

Use --exchanges NAME,NAME to filter (${venues.join(", ")}).
Use --fixture for offline market data. Actions default to dry-run JSON.
Live actions require environment credentials. Fixtures cannot be traded.
${notice}`;
function amount(text?: string) {
  check(
    text &&
      /^(?:\d+\.?\d*|\.\d+)$/.test(text) &&
      Number.isFinite(+text) &&
      +text > 0,
    "Expected positive decimal USD amount",
  );
  return +text;
}
const str = { type: "string" } as const;
const flag = { type: "boolean" } as const;
async function main(args: string[]) {
  if (!args.length || args.includes("--help") || args.includes("-h"))
    return console.log(help);
  const {
    values: v,
    positionals,
    tokens,
  } = parseArgs({
    args,
    allowPositionals: true,
    tokens: true,
    options: {
      symbol: str,
      side: str,
      tiers: str,
      exchanges: str,
      "notional-usd": str,
      "max-venues": str,
      live: flag,
      fixture: flag,
      json: flag,
      csv: flag,
      table: flag,
    },
  });
  const [command] = positionals;
  check(
    positionals.length === 1 &&
      ["curve", "compare", "plan-split", "cancel-owned"].includes(command),
    "Expected one command. See --help",
  );
  const options = tokens.filter((t) => t.kind === "option").map((t) => t.name);
  check(new Set(options).size === options.length, "Duplicate option");
  const plan = command === "plan-split",
    cancel = command === "cancel-owned",
    isCurve = command === "curve";
  if (v.live) console.error("LIVE. " + notice);
  check(!v.live || plan || cancel, "Only order actions support --live");
  check(
    !v.fixture || (!v.live && !cancel),
    "Fixture mode requires an offline market-data command or dry plan",
  );
  check(
    [v.table, v.json, v.csv].filter(Boolean).length <= 1,
    "Choose one output format",
  );
  check(!v.csv || isCurve, "CSV is only available for curve");
  check(!v.table || (!plan && !cancel), "Order actions use JSON");
  check(
    (v.tiers === undefined || isCurve) &&
      (v["max-venues"] === undefined || plan) &&
      ((!isCurve && !cancel) || v["notional-usd"] === undefined),
    "Unexpected option for command",
  );
  const exchanges =
    v.exchanges?.split(",").map((s) => s.trim().toLowerCase() as Venue) ??
    venues;
  validateVenues(exchanges);
  const json = (data: unknown) => console.log(JSON.stringify(data, null, 2));
  if (cancel) {
    check(
      v.symbol === undefined && v.side === undefined,
      "cancel-owned only accepts --exchanges, --json and --live",
    );
    return json(await cancelOwned(exchanges, v.live));
  }
  const side = v.side ?? (isCurve ? "both" : undefined);
  check(
    side === "buy" || side === "sell" || (isCurve && side === "both"),
    "Expected --side buy or sell",
  );
  check(v.symbol, "Missing --symbol");
  const tiers =
    v.tiers?.split(",").map((s) => amount(s.trim())) ?? defaultTiers;
  check(tiers.length <= 100, "At most 100 tiers");
  const target = isCurve ? 0 : amount(v["notional-usd"]);
  const maxVenues = amount(v["max-venues"] ?? "3");
  check(
    Number.isInteger(maxVenues) && maxVenues <= venues.length,
    "Invalid --max-venues",
  );
  check(!plan || target <= caps.sessionUsd, "Session notional cap exceeded");
  const { books, ...meta } = await fetchBooks(v.symbol, {
    exchanges,
    fixture: v.fixture,
    trading: plan,
  });
  for (const error of meta.errors)
    console.error(error.venue, error.market, error.message);
  check(books.length, "No usable order books");
  const label = (meta.fixture ? "FIXTURE " : "") + meta.symbol;
  if (isCurve) {
    const rows = curve(books, side, tiers);
    if (v.json) return json({ ...meta, rows });
    return console.log(
      v.csv ? csv(rows, meta.fixture) : label + "\n" + table(rows),
    );
  }
  check(side !== "both", "Choose buy or sell");
  if (plan) {
    check(
      !v.live || !meta.errors.length,
      "Live split requires all selected markets",
    );
    const result = await route(
      planSplit(books, side, target, maxVenues),
      v.live,
      v.fixture,
    );
    return json({ ...meta, ...result });
  }
  const result = compare(books, side, target);
  if (v.json) return json({ ...meta, ...result });
  console.log(label);
  console.log(
    table([
      ...result.ranking,
      { venue: "consolidated", market: "multiple", ...result.split },
    ]),
  );
  console.log(
    "Split",
    result.split.allocations
      .map((a) => a.venue + " $" + a.notionalUsd.toFixed(2))
      .join(", "),
  );
  console.log(
    result.bpsSaved === null
      ? "Savings unavailable without a complete single-venue fill"
      : `Saved vs ${result.ranking[0].venue}  ${result.bpsSaved.toFixed(2)} bps  $${result.usdSaved!.toFixed(2)}`,
  );
}
main(process.argv.slice(2)).catch((error) => {
  console.error(
    error instanceof InputError
      ? error.message
      : "Command failed. Check options, credentials and local journal. See --help.",
  );
  process.exitCode = 1;
});

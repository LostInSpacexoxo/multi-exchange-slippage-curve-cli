# multi-exchange-slippage-curve-cli

```sh
npm install multi-exchange-slippage-curve-cli
npx multi-exchange-slippage-curve-cli curve --symbol BTC/USDT --fixture
```

**Hyperliquid fee and referral notice.** Live Hyperliquid actions can submit the **SIEBLY** referral. Orders can incur a **0.1% builder fee**. The SDK checks approval and may submit a fee approval from an eligible wallet. The CLI preserves these defaults and prints a warning to stderr on live runs. The estimates below exclude all fees.

The CLI and typed ESM library compare spot L2 depth at several USD sizes. Public market data needs no keys. The first command example uses synthetic books and makes no exchange requests. Node.js 22.18+ is required.

To install from GitHub instead, use Git and npm with build scripts enabled.

```sh
npm install github:LostInSpacexoxo/multi-exchange-slippage-curve-cli
npx multi-exchange-slippage-curve-cli --help
```

## Estimate impact

```sh
npx multi-exchange-slippage-curve-cli curve --symbol ETH/USDT --side both --tiers 1000,25000,1000000 --csv --fixture
npx multi-exchange-slippage-curve-cli compare --symbol BTC/USDT --side buy --notional-usd 50000 --exchanges gateio,okx --fixture
```

Fixture output from the second command

```text
FIXTURE BTC/USDT
Venue         Market    Side    USD         VWAP   Worst  Local bp  Global bp  Cover %  Exhausted
gateio        BTC_USDT  buy   50000   100197.552  100370     19.76      19.76   100.00         no
okx           BTC-USDT  buy   50000  100277.2416  100450     27.72      27.72   100.00         no
consolidated  multiple  buy   50000  100161.6606  100250         -      16.17   100.00         no
Split gateio $40077.00, okx $9923.00
Saved vs gateio  3.59 bps  $17.95
```

Remove `--fixture` for current public snapshots. Use `--exchanges` with the comma-separated venue names below. Both analysis commands default to `--table` and accept `--json`. Only `curve` accepts `--csv`. Curves default to both sides at $1,000, $5,000, $25,000, $100,000, $250,000 and $1,000,000. JSON includes the per-venue allocations, filled amounts and errors. The CLI reports unavailable venues to stderr, continues with valid books and fails if none remain.

**Market mapping matters for execution.** Use BASE/USDT, BASE/USDC or BASE/USD. The model assumes one USD per quote unit. Kraken uses XBT for BTC. Hyperliquid uses USDC spot pairs and maps BTC and ETH to UBTC and UETH respectively. These are different assets. Inspect the reported market and exclude any venue whose inventory or settlement currency you cannot use. The SDK resolves the Hyperliquid asset ID from metadata. Fixtures use a synthetic ID.

### Reading a curve

- Buys consume the cheapest asks first. Sells consume the highest bids first. At each level the remaining quote budget divided by price bounds the base quantity. VWAP equals filled quote divided by filled base. Worst is the last price used.
- Local mid averages that venue's best bid and ask. Global mid averages the highest bid and lowest ask across valid books. Buy impact in basis points is `10000 × (VWAP / mid − 1)`. Sell impact reverses the sign. A venue may beat the global mid. Consolidated rows use only the global reference.
- Coverage is filled quote as a percentage of the target. An exhausted row uses only visible fills. Rankings prioritize coverage, then global impact. Savings equal the best complete single-venue impact minus consolidated impact. The USD estimate multiplies that difference by the target and divides by 10,000. Without a full single-venue fill, both savings fields are null.
- The split merges levels in price order. With a venue limit, it evaluates eligible subsets when necessary. This optimizes displayed prices before rounding. Snapshots are asynchronous and depth is finite. Fees, latency, balances, stablecoin deviations and transfers can change the outcome.

## Plan or cancel orders

```sh
npx multi-exchange-slippage-curve-cli plan-split --symbol BTC/USDT --side buy --notional-usd 50 --max-venues 3 --fixture
npx multi-exchange-slippage-curve-cli plan-split --symbol BTC/USDT --side sell --notional-usd 50 --exchanges binance,bybit
npx multi-exchange-slippage-curve-cli cancel-owned --exchanges binance,bybit
```

All three commands above are dry runs. Plans print JSON containing SDK input payloads. The default maximum is three venues. Public plans fetch size increments and available minimums. Each leg uses a limit IOC at its worst price. Size rounds down to the lot step. Buy quantity also respects the quote budget at the limit. The reserved amount may differ from the requested target. Plans fail for insufficient depth, sub-minimum legs or breached caps. Venue filters can still reject an order.

**Adding `--live` to a non-fixture order command sends real requests.** A live plan fetches new books, so its allocation can change. Limit the venue list explicitly. Every selected market must load and every routed venue needs credentials. Orders submit sequentially. A failure stops subsequent legs and earlier orders may have filled. There is no automatic retry. The SDK adds its own attribution fields and generated IDs during submission. HTX replaces the account placeholder in memory.

Use environment variables supplied through your local secret manager. For each venue except Hyperliquid, use the uppercase venue name followed by `_API_KEY` and `_API_SECRET` (for example `BINANCE_API_KEY` and `BINANCE_API_SECRET`).

| Venue | Additional requirements or exceptions |
| --- | --- |
| kucoin, okx, bitget | Also set `KUCOIN_API_PASSPHRASE`, `OKX_API_PASSPHRASE` or `BITGET_API_PASSPHRASE` respectively |
| coinbase | Use the CDP key name and PEM private key as the key and secret |
| htx | Also set `HTX_ACCOUNT_ID` for the spot account |
| hyperliquid | Use only `HYPERLIQUID_PRIVATE_KEY` |

### Local safeguards

Hard limits are **$100 per order, $250 per command, $500 per UTC day and 10 open or pending orders**. These apply to reserved quote notional before fees, using the limit for buys and the best observed bid for sells. Daily usage includes closed orders. The limits cover this local journal only. Use one persistent home directory and keep it private.

The CLI locks writes and atomically saves reservations in `~/.multi-exchange-slippage-curve-cli/orders.json` before submission. Acknowledged orders count as open until a terminal response or confirmed cancellation. `cancel-owned` lists open journal entries by default. With `--live` it verifies ownership against the original credentials and cancels only recorded IDs. It accepts no arbitrary order ID. Rejected cancellations leave entries open.

If a submission is uncertain, a pending record blocks further submissions. After a crash, check that no writer is running before clearing a stale `orders.lock`. Reconcile pending records or already-finished IOC orders against the venue's order history before editing the journal. Keep the day's reserved amounts. Protect journal backups and reconcile before rotating keys. Disable SDK tracing for live commands. There is no telemetry or postinstall hook.

## Typed ESM

```ts
import { fetchBooks, curve, compare, planSplit } from 'multi-exchange-slippage-curve-cli'

const { books, errors } = await fetchBooks('BTC/USDT', {
  fixture: true,
  trading: true,
  exchanges: ['gateio', 'okx']
})
if (errors.length) console.warn(errors)
console.log(curve(books, 'both', [1000, 5000]))
console.log(compare(books, 'buy', 50000).split)
console.log(planSplit(books, 'buy', 50, 2).orders)
```

Set `trading: true` to request sizing metadata for plans. The library produces templates. Live execution is confined to the CLI. For your own snapshots, `normalizeBook(venue, market, bids, asks)` accepts arrays of price and base-size tuples.

## Exchange SDKs

The Siebly SDKs are easy to use because their typed clients describe venue-specific requests and responses, handle signing and provide WebSocket reconnect support. This CLI uses REST snapshots and keeps the SDKs' broker, referral and builder behavior.

| Venue | npm | GitHub |
| --- | --- | --- |
| gateio | [gateio-api](https://www.npmjs.com/package/gateio-api) | [sieblyio/gateio-api](https://github.com/sieblyio/gateio-api) |
| kucoin | [kucoin-api](https://www.npmjs.com/package/kucoin-api) | [sieblyio/kucoin-api](https://github.com/sieblyio/kucoin-api) |
| coinbase | [coinbase-api](https://www.npmjs.com/package/coinbase-api) | [sieblyio/coinbase-api](https://github.com/sieblyio/coinbase-api) |
| hyperliquid | [@siebly/hyperliquid-api](https://www.npmjs.com/package/@siebly/hyperliquid-api) | [sieblyio/hyperliquid-api](https://github.com/sieblyio/hyperliquid-api) |
| kraken | [@siebly/kraken-api](https://www.npmjs.com/package/@siebly/kraken-api) | [sieblyio/kraken-api](https://github.com/sieblyio/kraken-api) |
| htx | [@siebly/htx-api](https://www.npmjs.com/package/@siebly/htx-api) | [sieblyio/htx-api](https://github.com/sieblyio/htx-api) |
| binance | [binance](https://www.npmjs.com/package/binance) | [sieblyio/binance](https://github.com/sieblyio/binance) |
| bybit | [bybit-api](https://www.npmjs.com/package/bybit-api) | [sieblyio/bybit-api](https://github.com/sieblyio/bybit-api) |
| okx | [okx-api](https://www.npmjs.com/package/okx-api) | [sieblyio/okx-api](https://github.com/sieblyio/okx-api) |
| bitget | [bitget-api](https://www.npmjs.com/package/bitget-api) | [sieblyio/bitget-api](https://github.com/sieblyio/bitget-api) |

## Development

```sh
npm ci
npm run typecheck
npm run build
npm run lint
npm test
npm run verify:package
```

The test suite runs offline with generated signing material and intercepted SDK requests. Package verification uses npm and tar, installs the packed artifact into a temporary directory, and checks its contents, executable, imports and declarations.

`npm run test:live` exits non-zero unless explicitly enabled. To exercise public market data across all ten venues, run `RUN_LIVE_TESTS=1 npm run test:live`. It needs no credentials, sends no orders and exits non-zero if any venue fails.

[MIT license](LICENSE)

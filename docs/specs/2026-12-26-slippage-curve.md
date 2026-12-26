# Slippage curves and guarded routing v0.1.0

## Goal
Deliver a typed ESM package and CLI for keyless spot L2 analysis and opt-in limit IOC routing across ten Siebly SDKs.

## Decisions
- Use normalized base sizes and quote notionals, treating USD stablecoin quotes as USD equivalents. Identify actual venue markets. Use the midpoint of the highest bid and lowest ask as the common reference. Compare savings only for complete fills.
- Isolate unavailable markets. Use deterministic offline fixtures. Merge executable levels by price and restrict planned routes to a maximum venue count.
- Keep writes dry by default. Require explicit live intent, environment credentials, risk checks and durable local ownership records. Never submit fixtures. Leave SDK attribution intact.

## Acceptance criteria
- Curve, compare, plan-split and cancel-owned expose useful human and machine output. Plans use SDK-native payloads and enforce order, session, daily and open-order limits.
- All ten SDKs supply public data and preserve their attribution on signed orders. No secrets in output, package or journal.
- npm distribution includes CLI, types, usage, fee disclosures and MIT license.

## Test plan
Check domain math, partial fills, routing, CLI formats, CSV safety, venue isolation, risk and ownership offline. Exercise real SDK signing against local mocks. Run typecheck, build, lint, npm test and clean package verification. Check the live test fails closed without RUN_LIVE_TESTS. Do not contact production in this run.

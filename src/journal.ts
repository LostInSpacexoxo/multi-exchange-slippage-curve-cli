import { createHmac, randomUUID } from "node:crypto";
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Decimal } from "decimal.js";
import { check, InputError, venues, type Venue } from "./engine.js";
import { credentials, submit, cancel, validId } from "./private.js";
import { caps, type Plan } from "./plan.js";

interface RecordEntry {
  venue: Venue;
  market: string;
  assetId?: number;
  day: string;
  reservedUsd: string;
  state: "pending" | "open" | "closed";
  id?: string;
  proof?: string;
}
function location() {
  return join(homedir(), ".multi-exchange-slippage-curve-cli");
}
function today() {
  return new Date().toISOString().slice(0, 10);
}
function read(): RecordEntry[] {
  const file = join(location(), "orders.json");
  if (!existsSync(file)) return [];
  const records: RecordEntry[] = JSON.parse(readFileSync(file, "utf8"));
  check(
    Array.isArray(records) &&
      records.every(
        (r) =>
          venues.includes(r.venue) &&
          typeof r.market === "string" &&
          /^[a-zA-Z0-9_/-]+$/.test(r.market) &&
          /^\d{4}-\d{2}-\d{2}$/.test(r.day) &&
          typeof r.reservedUsd === "string" &&
          Number(r.reservedUsd) > 0 &&
          Number(r.reservedUsd) <= caps.orderUsd &&
          (r.state === "pending"
            ? r.id === undefined
            : (r.state === "open" || r.state === "closed") &&
              r.id &&
              validId(r.id) &&
              r.proof?.length === 64),
      ),
    "Invalid order journal",
  );
  return records;
}
function save(records: RecordEntry[]) {
  const dir = location();
  const temp = join(dir, randomUUID() + ".tmp");
  writeFileSync(temp, JSON.stringify(records, null, 2), {
    flag: "wx",
    mode: 0o600,
    flush: true,
  });
  renameSync(temp, join(dir, "orders.json"));
  if (process.platform !== "win32") {
    const fd = openSync(dir, "r");
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  }
}
async function locked<T>(action: (records: RecordEntry[]) => Promise<T>) {
  check(
    !Object.keys(process.env).some(
      (k) =>
        /^(GATE|KUCOIN|CB|KRAKEN|HTX|BYBIT|BITGET|BINANCE|OKX)TRACE$|^NODE_DEBUG$/.test(
          k,
        ) && process.env[k],
    ),
    "Disable HTTP tracing before live use",
  );
  mkdirSync(location(), { recursive: true, mode: 0o700 });
  const lock = join(location(), "orders.lock");
  try {
    closeSync(openSync(lock, "wx", 0o600));
  } catch {
    throw new InputError("Journal locked or unwritable");
  }
  try {
    return await action(read());
  } finally {
    unlinkSync(lock);
  }
}
function proof(r: RecordEntry, auth: ReturnType<typeof credentials>) {
  return createHmac("sha256", auth.apiSecret || auth.apiKey)
    .update(
      JSON.stringify([
        auth.owner,
        r.venue,
        r.market,
        r.assetId,
        r.id,
        r.day,
        r.reservedUsd,
      ]),
    )
    .digest("hex");
}
function summary(r: RecordEntry) {
  return { venue: r.venue, market: r.market, id: r.id, state: r.state };
}
function checkLimits(records: RecordEntry[], plan: Plan) {
  const used = records
    .filter((r) => r.day === today())
    .reduce((s, r) => s.add(r.reservedUsd), new Decimal(0));
  check(
    used.add(plan.reservedUsd).lte(caps.dailyUsd),
    "Daily notional cap exceeded",
  );
  check(
    records.filter((r) => r.state !== "closed").length + plan.orders.length <=
      caps.openOrders,
    "Open order cap exceeded",
  );
  check(
    !records.some((r) => r.state === "pending"),
    "Unresolved order submission. Reconcile journal before trading.",
  );
}

export async function route(plan: Plan, live = false, fixture = false) {
  if (!live) {
    checkLimits(read(), plan);
    return { dryRun: true, ...plan };
  }
  check(!fixture, "Live fixtures are forbidden");
  return locked(async (records) => {
    checkLimits(records, plan);
    const prepared = plan.orders.map((order) => ({
      order,
      auth: credentials(order.venue),
    }));
    const day = today();
    const submitted = [];
    for (const { order, auth } of prepared) {
      check(day === today(), "UTC day changed. Reconcile journal.");
      const { venue, market, assetId, reservedUsd } = order;
      const record: RecordEntry = {
        venue,
        market,
        assetId,
        reservedUsd,
        day,
        state: "pending",
      };
      records.push(record);
      // Persist exposure before the network call. An ambiguous timeout must not be retried.
      save(records);
      try {
        const result = await submit(order, auth);
        record.id = result.id;
        record.state = result.closed ? "closed" : "open";
        record.proof = proof(record, auth);
        save(records);
        submitted.push(summary(record));
      } catch {
        throw new InputError(
          `${venue}: submission uncertain. Stopped split. Check exchange and journal before retrying.`,
        );
      }
    }
    return { dryRun: false, submitted };
  });
}

export async function cancelOwned(exchanges: readonly Venue[], live = false) {
  const select = (records: RecordEntry[]) =>
    records.filter((r) => r.state === "open" && exchanges.includes(r.venue));
  if (!live) return { dryRun: true, orders: select(read()).map(summary) };
  return locked(async (records) => {
    const prepared = select(records).map((record) => {
      const auth = credentials(record.venue);
      check(
        record.proof === proof(record, auth),
        "Order ownership verification failed",
      );
      return { record, auth };
    });
    const orders = [];
    for (const { record, auth } of prepared) {
      const ok = await cancel({ ...record, id: record.id! }, auth).catch(
        () => false,
      );
      check(
        ok,
        `${record.venue}: cancellation unconfirmed. Check exchange and journal.`,
      );
      record.state = "closed";
      save(records);
      orders.push(summary(record));
    }
    return { dryRun: false, orders };
  });
}

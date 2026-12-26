import type { Fill } from "./engine.js";
type Row = Fill & { venue: string; market: string };
export function csvCell(value: string | number | boolean | null) {
  if (value === null) return "";
  if (typeof value !== "string") return String(value);
  const safe = /^(?:[\t\r\n]|[\s\p{Cc}]*[=+@\-＝＋＠－])/u.test(value)
    ? "'" + value
    : value;
  return /[",\r\n]/.test(safe) ? '"' + safe.replaceAll('"', '""') + '"' : safe;
}
const columns = [
  "venue",
  "market",
  "side",
  "notionalUsd",
  "filledUsd",
  "baseSize",
  "venueMid",
  "globalMid",
  "vwap",
  "worstPrice",
  "venueSlippageBps",
  "globalSlippageBps",
  "coveragePct",
  "exhausted",
] as const;
export function csv(rows: Row[], fixture: boolean) {
  return [
    "fixture," + columns.join(","),
    ...rows.map((row) =>
      [fixture, ...columns.map((k) => row[k])].map(csvCell).join(","),
    ),
  ].join("\r\n");
}
const price = (p: number) => Number(p.toPrecision(10)).toString();
export function table(rows: Row[]) {
  const lines = [
    [
      "Venue",
      "Market",
      "Side",
      "USD",
      "VWAP",
      "Worst",
      "Local bp",
      "Global bp",
      "Cover %",
      "Exhausted",
    ],
    ...rows.map((r) => [
      r.venue,
      r.market,
      r.side,
      String(r.notionalUsd),
      price(r.vwap),
      price(r.worstPrice),
      r.venueSlippageBps?.toFixed(2) ?? "-",
      r.globalSlippageBps.toFixed(2),
      r.coveragePct.toFixed(2),
      r.exhausted ? "yes" : "no",
    ]),
  ];
  const widths = lines[0].map((_, i) =>
    Math.max(...lines.map((line) => line[i].length)),
  );
  return lines
    .map((line) =>
      line
        .map((cell, i) =>
          i < 3 ? cell.padEnd(widths[i]) : cell.padStart(widths[i]),
        )
        .join("  "),
    )
    .join("\n");
}

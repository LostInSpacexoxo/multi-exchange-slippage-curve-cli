import { execFileSync } from "node:child_process";
if (process.env.RUN_LIVE_TESTS !== "1") {
  console.error(
    "Public network test disabled. Set RUN_LIVE_TESTS=1 to opt in.",
  );
  process.exit(1);
}
execFileSync("npm", ["run", "build"], { stdio: "inherit" });
const { fetchBooks, venues } = await import("../dist/index.js");
const { books, errors } = await fetchBooks("BTC/USDT");
for (const venue of venues) {
  const book = books.find((b) => b.venue === venue);
  console.log(
    venue,
    book ? "PASS" : "FAIL",
    book
      ? [
          book.market,
          book.bids.length + " bids",
          book.asks.length + " asks",
        ].join(" ")
      : errors.find((e) => e.venue === venue)?.message,
  );
}
if (books.length !== venues.length) process.exitCode = 1;

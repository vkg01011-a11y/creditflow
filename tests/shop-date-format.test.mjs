import test from "node:test";
import assert from "node:assert/strict";
import { formatShopDate, formatShopDateTime } from "../app/domain/shop-date-format.mjs";

test("formats timestamps in the Shopify store timezone instead of the host timezone", () => {
  const timestamp = "2026-12-19T00:30:00.000Z";
  assert.match(formatShopDateTime(timestamp, "America/New_York"), /18 Dec 2026/);
  assert.match(formatShopDateTime(timestamp, "Asia/Kolkata"), /19 Dec 2026/);
});

test("date-only labels follow the supplied store timezone at midnight boundaries", () => {
  const timestamp = "2026-12-19T00:30:00.000Z";
  assert.match(formatShopDate(timestamp, "America/New_York"), /18 Dec 2026/);
  assert.match(formatShopDate(timestamp, "Asia/Kolkata"), /19 Dec 2026/);
});

test("invalid timestamps are safely represented and invalid zones never use browser local time", () => {
  assert.equal(formatShopDateTime("not-a-date", "Asia/Kolkata"), "—");
  assert.match(formatShopDate("2026-12-19T00:30:00.000Z", "invalid-time-zone"), /19 Dec 2026/);
});

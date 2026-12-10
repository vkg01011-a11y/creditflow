import test from "node:test";
import assert from "node:assert/strict";
import {
  addDateOnlyDays,
  dateOnlyInTimeZone,
  dateRangeUtcBounds,
  evaluateRuleSchedule,
  normalizeDateOnly,
} from "../app/domain/shop-time.mjs";

test("validates and increments date-only values without using host timezone", () => {
  assert.equal(normalizeDateOnly("2024-02-29"), "2024-02-29");
  assert.throws(() => normalizeDateOnly("2025-02-29"), /valid calendar date/);
  assert.equal(addDateOnlyDays("2024-02-28", 1), "2024-02-29");
});

test("uses the shop timezone to evaluate inclusive schedule dates", () => {
  const result = evaluateRuleSchedule({
    startsOn: "2026-11-30",
    endsOn: "2026-11-30",
    timeZone: "Asia/Kolkata",
    evaluatedAt: new Date("2026-11-30T18:20:00Z"),
  });
  assert.equal(result.localDate, "2026-11-30");
  assert.equal(result.active, true);
  assert.equal(evaluateRuleSchedule({
    startsOn: "2026-12-01",
    timeZone: "Asia/Kolkata",
    evaluatedAt: new Date("2026-11-30T18:20:00Z"),
  }).reason, "SCHEDULE_NOT_STARTED");
});

test("date range bounds follow DST changes in the shop timezone", () => {
  const { start, endExclusive } = dateRangeUtcBounds("2026-03-08", "2026-03-08", "America/New_York");
  assert.equal(start.toISOString(), "2026-03-08T05:00:00.000Z");
  assert.equal(endExclusive.toISOString(), "2026-03-09T04:00:00.000Z");
  assert.equal(dateOnlyInTimeZone(start, "America/New_York"), "2026-03-08");
});

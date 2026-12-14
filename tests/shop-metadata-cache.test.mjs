import test from "node:test";
import assert from "node:assert/strict";
import {
  hasCompleteShopMetadata,
  shouldServeCachedShopMetadata,
  shopMetadataRefreshClaimCondition,
} from "../app/domain/shop-metadata-cache.mjs";

const now = Date.parse("2026-12-01T00:00:00.000Z");
const ttlMs = 24 * 60 * 60 * 1000;

function complete(overrides = {}) {
  return {
    shopName: "Pikmora QA Store",
    primaryCurrencyCode: "INR",
    timezone: "Asia/Kolkata",
    shopMetadataSyncedAt: new Date(now - 60_000),
    shopMetadataRetryAfter: null,
    ...overrides,
  };
}

test("metadata is complete only when all required Shopify fields are present", () => {
  assert.equal(hasCompleteShopMetadata(complete()), true);
  assert.equal(hasCompleteShopMetadata(complete({ shopName: null })), false);
  assert.equal(hasCompleteShopMetadata(complete({ primaryCurrencyCode: null })), false);
  assert.equal(hasCompleteShopMetadata(complete({ timezone: null })), false);
});

test("fresh complete metadata is served from cache", () => {
  assert.equal(shouldServeCachedShopMetadata(complete(), { now, ttlMs }), true);
});

test("complete metadata inside retry backoff is served stale to avoid retry storms", () => {
  assert.equal(shouldServeCachedShopMetadata(complete({
    shopMetadataSyncedAt: new Date(now - ttlMs - 1),
    shopMetadataRetryAfter: new Date(now + 60_000),
  }), { now, ttlMs }), true);
});

test("incomplete metadata is never treated as a usable fresh cache or blocked by stale backoff", () => {
  const partial = complete({
    shopName: null,
    shopMetadataSyncedAt: new Date(now - 60_000),
    shopMetadataRetryAfter: new Date(now + 5 * 60_000),
  });
  assert.equal(shouldServeCachedShopMetadata(partial, { now, ttlMs }), false);

  const condition = shopMetadataRefreshClaimCondition(partial, { now, ttlMs });
  assert.deepEqual(condition, {
    shopMetadataRetryAfter: partial.shopMetadataRetryAfter,
  });
});

test("complete stale metadata retains TTL and retry guard in atomic claim predicate", () => {
  const stale = complete({
    shopMetadataSyncedAt: new Date(now - ttlMs - 1),
    shopMetadataRetryAfter: null,
  });
  const condition = shopMetadataRefreshClaimCondition(stale, { now, ttlMs });
  assert.deepEqual(condition, {
    shopMetadataSyncedAt: { lte: new Date(now - ttlMs) },
    OR: [
      { shopMetadataRetryAfter: null },
      { shopMetadataRetryAfter: { lte: new Date(now) } },
    ],
  });
});

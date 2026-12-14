export function hasCompleteShopMetadata(record) {
  return Boolean(
    typeof record?.shopName === "string" && record.shopName.trim() &&
    typeof record?.primaryCurrencyCode === "string" && /^[A-Z]{3}$/.test(record.primaryCurrencyCode) &&
    typeof record?.timezone === "string" && record.timezone.trim(),
  );
}

export function shouldServeCachedShopMetadata(record, { now, ttlMs }) {
  if (!hasCompleteShopMetadata(record)) return false;
  const syncedAt = record.shopMetadataSyncedAt instanceof Date
    ? record.shopMetadataSyncedAt.getTime()
    : 0;
  const retryAfter = record.shopMetadataRetryAfter instanceof Date
    ? record.shopMetadataRetryAfter.getTime()
    : 0;
  return (syncedAt > 0 && now - syncedAt < ttlMs) || retryAfter > now;
}

/**
 * Build an atomic updateMany predicate. Incomplete metadata ignores a stale
 * backoff timestamp but uses compare-and-swap on that exact value, preserving
 * a single refresh owner across concurrent app instances.
 */
export function shopMetadataRefreshClaimCondition(record, { now, ttlMs }) {
  if (!hasCompleteShopMetadata(record)) {
    return { shopMetadataRetryAfter: record.shopMetadataRetryAfter ?? null };
  }

  const staleMetadataCondition = record.shopMetadataSyncedAt
    ? { shopMetadataSyncedAt: { lte: new Date(now - ttlMs) } }
    : { shopMetadataSyncedAt: null };

  return {
    ...staleMetadataCondition,
    OR: [
      { shopMetadataRetryAfter: null },
      { shopMetadataRetryAfter: { lte: new Date(now) } },
    ],
  };
}

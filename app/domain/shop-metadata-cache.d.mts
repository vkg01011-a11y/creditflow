export type ShopMetadataCacheRecord = {
  shopName?: string | null;
  primaryCurrencyCode?: string | null;
  timezone?: string | null;
  shopMetadataSyncedAt?: Date | null;
  shopMetadataRetryAfter?: Date | null;
};

export function hasCompleteShopMetadata(record: ShopMetadataCacheRecord | null | undefined): boolean;
export function shouldServeCachedShopMetadata(
  record: ShopMetadataCacheRecord | null | undefined,
  options: { now: number; ttlMs: number },
): boolean;
export function shopMetadataRefreshClaimCondition(
  record: ShopMetadataCacheRecord,
  options: { now: number; ttlMs: number },
): Record<string, unknown>;

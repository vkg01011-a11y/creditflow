export function buildPrivacyJobClaimSql() {
  return [
    'WITH picked AS (',
    '  SELECT "id"',
    '  FROM "PrivacyRequest"',
    '  WHERE (',
    '    "status" IN (',
    '      \'RECEIVED\'::"PrivacyRequestStatus",',
    '      \'RETRY_PENDING\'::"PrivacyRequestStatus"',
    '    )',
    '    AND ("nextAttemptAt" IS NULL OR "nextAttemptAt" <= NOW())',
    '  ) OR (',
    '    "status" = \'PROCESSING\'::"PrivacyRequestStatus"',
    '    AND ("lockedAt" IS NULL OR "lockedAt" <= NOW() - INTERVAL \'15 minutes\')',
    '  )',
    '  ORDER BY "receivedAt" ASC',
    '  LIMIT $1',
    '  FOR UPDATE SKIP LOCKED',
    ')',
    'UPDATE "PrivacyRequest" AS item',
    'SET',
    '  "status" = \'PROCESSING\'::"PrivacyRequestStatus",',
    '  "attemptCount" = item."attemptCount" + 1,',
    '  "lockedAt" = NOW(),',
    '  "lockedBy" = $2,',
    '  "nextAttemptAt" = NULL,',
    '  "lastError" = NULL',
    'FROM picked',
    'WHERE item."id" = picked."id"',
    'RETURNING item."id", item."shop", item."webhookId", item."type", item."payload", item."attemptCount"',
  ].join("\n");
}

export function buildNotificationJobClaimSql(excludedShopCount = 0) {
  const safeExcludedShopCount = Number.isInteger(excludedShopCount) && excludedShopCount > 0
    ? excludedShopCount
    : 0;
  const placeholders = Array.from(
    { length: safeExcludedShopCount },
    (_value, index) => "$" + String(index + 3),
  ).join(", ");
  const exclusion = safeExcludedShopCount > 0
    ? 'NOT ("shop" IN (' + placeholders + ')) AND '
    : "";

  return [
    'WITH picked AS (',
    '  SELECT "id"',
    '  FROM "Notification"',
    '  WHERE ' + exclusion + '((',
    '    "status" = \'QUEUED\'::"NotificationStatus"',
    '    AND ("scheduledAt" IS NULL OR "scheduledAt" <= NOW())',
    '  ) OR (',
    '    "status" = \'PROCESSING\'::"NotificationStatus"',
    '    AND ("lockedAt" IS NULL OR "lockedAt" <= NOW() - INTERVAL \'15 minutes\')',
    '  ))',
    '  ORDER BY "scheduledAt" ASC NULLS FIRST, "createdAt" ASC',
    '  LIMIT $1',
    '  FOR UPDATE SKIP LOCKED',
    ')',
    'UPDATE "Notification" AS item',
    'SET',
    '  "status" = \'PROCESSING\'::"NotificationStatus",',
    '  "attemptCount" = item."attemptCount" + 1,',
    '  "firstAttemptAt" = COALESCE(item."firstAttemptAt", NOW()),',
    '  "lockedAt" = NOW(),',
    '  "lockedBy" = $2,',
    '  "scheduledAt" = NULL,',
    '  "lastError" = NULL,',
    '  "updatedAt" = NOW()',
    'FROM picked',
    'WHERE item."id" = picked."id"',
    'RETURNING item."id", item."shop", item."customerGid", item."dedupeKey", item."type", item."templateKey", item."metadata", item."attemptCount", item."firstAttemptAt"',
  ].join("\n");
}

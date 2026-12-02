ALTER TABLE "AutomationRule"
  ADD COLUMN "collectionMode" TEXT NOT NULL DEFAULT 'ALL',
  ADD COLUMN "collectionIds" TEXT NOT NULL DEFAULT '[]',
  ADD COLUMN "startsOn" VARCHAR(10),
  ADD COLUMN "endsOn" VARCHAR(10),
  ADD COLUMN "scheduleTimeZone" VARCHAR(64);

CREATE INDEX "CreditGrant_shop_status_shopifyAccountGid_issuedAt_idx"
  ON "CreditGrant"("shop", "status", "shopifyAccountGid", "issuedAt");

CREATE INDEX "WebhookEvent_shop_topic_status_triggeredAt_idx"
  ON "WebhookEvent"("shop", "topic", "status", "triggeredAt");

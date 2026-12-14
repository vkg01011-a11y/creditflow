ALTER TYPE "NotificationStatus" ADD VALUE IF NOT EXISTS 'ACCEPTED';
ALTER TYPE "NotificationStatus" ADD VALUE IF NOT EXISTS 'DELIVERED';
ALTER TYPE "NotificationStatus" ADD VALUE IF NOT EXISTS 'BOUNCED';
ALTER TYPE "NotificationStatus" ADD VALUE IF NOT EXISTS 'SUPPRESSED';

ALTER TABLE "Notification"
  ADD COLUMN "providerStatusAt" TIMESTAMP(3),
  ADD COLUMN "firstAttemptAt" TIMESTAMP(3),
  ADD COLUMN "creditReversalId" TEXT,
  ADD COLUMN "refundGid" TEXT;

UPDATE "Notification"
SET "firstAttemptAt" = "createdAt"
WHERE "attemptCount" > 0;

CREATE UNIQUE INDEX "Notification_creditReversalId_key"
  ON "Notification"("creditReversalId");
CREATE INDEX "Notification_provider_providerMessageId_idx"
  ON "Notification"("provider", "providerMessageId");
CREATE INDEX "Notification_shop_refundGid_idx"
  ON "Notification"("shop", "refundGid");

ALTER TABLE "Notification"
  ADD CONSTRAINT "Notification_creditReversalId_fkey"
  FOREIGN KEY ("creditReversalId") REFERENCES "CreditReversal"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "EmailProviderEvent" (
  "id" TEXT NOT NULL,
  "providerEventId" TEXT NOT NULL,
  "notificationId" TEXT NOT NULL,
  "providerMessageId" TEXT NOT NULL,
  "eventType" VARCHAR(40) NOT NULL,
  "occurredAt" TIMESTAMP(3) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "EmailProviderEvent_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "EmailProviderEvent_providerEventId_key"
  ON "EmailProviderEvent"("providerEventId");
CREATE INDEX "EmailProviderEvent_notificationId_occurredAt_idx"
  ON "EmailProviderEvent"("notificationId", "occurredAt");
CREATE INDEX "EmailProviderEvent_providerMessageId_idx"
  ON "EmailProviderEvent"("providerMessageId");

ALTER TABLE "EmailProviderEvent"
  ADD CONSTRAINT "EmailProviderEvent_notificationId_fkey"
  FOREIGN KEY ("notificationId") REFERENCES "Notification"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "EmailSuppression" (
  "id" TEXT NOT NULL,
  "shop" TEXT NOT NULL,
  "customerGid" TEXT NOT NULL,
  "recipientHash" VARCHAR(64) NOT NULL,
  "reason" VARCHAR(40) NOT NULL,
  "sourceEventId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "EmailSuppression_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "EmailSuppression_shop_customerGid_recipientHash_key"
  ON "EmailSuppression"("shop", "customerGid", "recipientHash");
CREATE INDEX "EmailSuppression_shop_recipientHash_idx"
  ON "EmailSuppression"("shop", "recipientHash");
CREATE INDEX "EmailSuppression_shop_customerGid_idx"
  ON "EmailSuppression"("shop", "customerGid");
CREATE INDEX "EmailSuppression_shop_createdAt_idx"
  ON "EmailSuppression"("shop", "createdAt");

ALTER TABLE "EmailSuppression"
  ADD CONSTRAINT "EmailSuppression_shop_fkey"
  FOREIGN KEY ("shop") REFERENCES "Merchant"("shop")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "EmailNotificationSettings"
  ADD COLUMN "reversalSubject" VARCHAR(180) NOT NULL DEFAULT 'Your store credit was adjusted after a refund',
  ADD COLUMN "reversalHeadline" VARCHAR(120) NOT NULL DEFAULT 'Your reward credit was adjusted',
  ADD COLUMN "reversalMessage" VARCHAR(500) NOT NULL DEFAULT 'We adjusted {{ reversed_amount }} from your Shopify Store Credit after refund {{ refund_reference }}. Any remaining Store Credit is still available in Shopify.',
  ADD COLUMN "reversalCtaLabel" VARCHAR(40) NOT NULL DEFAULT 'Continue shopping';

ALTER TABLE "EmailNotificationSettings"
  ALTER COLUMN "accentColor" SET DEFAULT '#5B21B6';

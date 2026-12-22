-- Optional, per-merchant Brand Indicators for Message Identification (BIMI) setup.
-- These fields never gate custom email delivery.
ALTER TABLE "EmailNotificationSettings"
  ADD COLUMN IF NOT EXISTS "bimiEnabled" BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS "bimiDismissed" BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS "bimiLogoUrl" VARCHAR(2048),
  ADD COLUMN IF NOT EXISTS "bimiCertificateUrl" VARCHAR(2048),
  ADD COLUMN IF NOT EXISTS "bimiLastCheckedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "bimiLastCheckResult" JSONB;

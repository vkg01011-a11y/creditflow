-- Store one encrypted, domain-restricted Resend Sending Access key per merchant.
-- Tokens are encrypted by the application before they ever reach PostgreSQL.
ALTER TABLE "EmailNotificationSettings"
  ADD COLUMN IF NOT EXISTS "resendSendingApiKeyId" VARCHAR(128),
  ADD COLUMN IF NOT EXISTS "resendSendingApiKeyDomainId" VARCHAR(128),
  ADD COLUMN IF NOT EXISTS "resendSendingApiKeyCiphertext" TEXT,
  ADD COLUMN IF NOT EXISTS "resendSendingApiKeyIv" VARCHAR(24),
  ADD COLUMN IF NOT EXISTS "resendSendingApiKeyAuthTag" VARCHAR(32),
  ADD COLUMN IF NOT EXISTS "resendSendingKeyStatus" VARCHAR(24),
  ADD COLUMN IF NOT EXISTS "resendSendingKeyProvisioningAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "resendSendingKeyProvisioningToken" VARCHAR(36),
  ADD COLUMN IF NOT EXISTS "resendSendingKeyProvisionedAt" TIMESTAMP(3);

CREATE INDEX IF NOT EXISTS "EmailNotificationSettings_resendSendingKeyStatus_resendSendingKeyProvisioningAt_idx"
  ON "EmailNotificationSettings" ("resendSendingKeyStatus", "resendSendingKeyProvisioningAt");

ALTER TABLE "EmailNotificationSettings"
  ADD COLUMN "replyToEmailVerifiedAt" TIMESTAMP(3),
  ADD COLUMN "pendingReplyToEmail" VARCHAR(254),
  ADD COLUMN "replyToVerificationCodeHash" VARCHAR(64),
  ADD COLUMN "replyToVerificationExpiresAt" TIMESTAMP(3),
  ADD COLUMN "replyToVerificationSentAt" TIMESTAMP(3),
  ADD COLUMN "replyToVerificationAttemptCount" INTEGER NOT NULL DEFAULT 0;

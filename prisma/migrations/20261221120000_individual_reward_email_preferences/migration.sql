ALTER TABLE "EmailNotificationSettings"
  ADD COLUMN "issuedEmailEnabled" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "reversalEmailEnabled" BOOLEAN NOT NULL DEFAULT true;

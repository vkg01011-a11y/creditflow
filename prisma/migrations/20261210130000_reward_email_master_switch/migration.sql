ALTER TABLE "EmailNotificationSettings"
  ADD COLUMN "emailNotificationsEnabled" BOOLEAN NOT NULL DEFAULT true;

-- Preserve any legacy disabled state as the master switch. Template records and
-- all other email settings remain intact.
UPDATE "EmailNotificationSettings"
SET "emailNotificationsEnabled" = false,
    "issuedEmailMode" = 'SHOPIFY_NATIVE'
WHERE "issuedEmailMode" = 'DISABLED';

-- Historical SENT rows were written immediately after Resend accepted a send
-- request; they did not have delivery webhook evidence.
UPDATE "Notification"
SET
  "status" = 'ACCEPTED'::"NotificationStatus",
  "providerStatusAt" = COALESCE("providerStatusAt", "sentAt", "updatedAt")
WHERE "status" = 'SENT'::"NotificationStatus";

ALTER TABLE "EmailNotificationSettings"
  ADD COLUMN "resendDomainId" VARCHAR(128),
  ADD COLUMN "resendDomainName" VARCHAR(253),
  ADD COLUMN "resendDomainStatus" VARCHAR(32),
  ADD COLUMN "resendDomainRecords" JSONB,
  ADD COLUMN "resendDomainVerifiedAt" TIMESTAMP(3),
  ADD COLUMN "senderEmail" VARCHAR(254);

CREATE UNIQUE INDEX "EmailNotificationSettings_resendDomainId_key"
  ON "EmailNotificationSettings"("resendDomainId");

CREATE UNIQUE INDEX "EmailNotificationSettings_resendDomainName_key"
  ON "EmailNotificationSettings"("resendDomainName");

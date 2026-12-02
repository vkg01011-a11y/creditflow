ALTER TABLE "PromotionalWidget"
  ADD COLUMN "automationRuleId" TEXT,
  ADD COLUMN "description" VARCHAR(240),
  ADD COLUMN "supportingText" VARCHAR(240),
  ADD COLUMN "termsAndConditions" VARCHAR(500),
  ADD COLUMN "ctaLabel" VARCHAR(40),
  ADD COLUMN "ctaUrl" VARCHAR(2048),
  ADD COLUMN "rewardDisplay" VARCHAR(24) NOT NULL DEFAULT 'AMOUNT',
  ADD COLUMN "borderRadius" INTEGER NOT NULL DEFAULT 14,
  ADD COLUMN "fontSize" INTEGER NOT NULL DEFAULT 14,
  ADD COLUMN "icon" VARCHAR(16) NOT NULL DEFAULT 'SPARKLES',
  ADD COLUMN "mobilePresentation" VARCHAR(16) NOT NULL DEFAULT 'STACKED',
  ADD COLUMN "startsAt" VARCHAR(16),
  ADD COLUMN "endsAt" VARCHAR(16),
  ADD COLUMN "scheduleTimeZone" VARCHAR(64) NOT NULL DEFAULT 'UTC';

CREATE INDEX "PromotionalWidget_automationRuleId_idx"
  ON "PromotionalWidget"("automationRuleId");

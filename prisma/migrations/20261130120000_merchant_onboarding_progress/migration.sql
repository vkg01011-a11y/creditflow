ALTER TABLE "Merchant"
ADD COLUMN "onboardingCompletedSteps" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
ADD COLUMN "onboardingCompletedAt" TIMESTAMP(3);

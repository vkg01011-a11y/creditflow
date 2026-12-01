
CREATE TABLE "PromotionalWidget" (
  "id" TEXT NOT NULL,
  "shop" TEXT NOT NULL,
  "name" VARCHAR(80) NOT NULL,
  "placements" TEXT[] NOT NULL DEFAULT ARRAY['PRODUCT']::TEXT[],
  "headline" VARCHAR(120) NOT NULL,
  "message" VARCHAR(240) NOT NULL,
  "profileHeadline" VARCHAR(120) NOT NULL DEFAULT 'Your next order can earn Store Credit',
  "profileMessage" VARCHAR(240) NOT NULL DEFAULT 'Add products to your cart to see your estimated Store Credit reward.',
  "style" VARCHAR(20) NOT NULL DEFAULT 'CARD',
  "accentColor" VARCHAR(7) NOT NULL DEFAULT '#5B21B6',
  "backgroundColor" VARCHAR(7) NOT NULL DEFAULT '#F7F2FC',
  "textColor" VARCHAR(7) NOT NULL DEFAULT '#28183B',
  "priority" INTEGER NOT NULL DEFAULT 100,
  "enabled" BOOLEAN NOT NULL DEFAULT false,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "PromotionalWidget_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "PromotionalWidget_shop_enabled_priority_idx" ON "PromotionalWidget"("shop","enabled","priority");
CREATE INDEX "PromotionalWidget_shop_createdAt_idx" ON "PromotionalWidget"("shop","createdAt");
ALTER TABLE "PromotionalWidget" ADD CONSTRAINT "PromotionalWidget_shop_fkey"
  FOREIGN KEY ("shop") REFERENCES "Merchant"("shop") ON DELETE CASCADE ON UPDATE CASCADE;


export type PromotionalWidgetPlacement = "PRODUCT" | "CART" | "CHECKOUT" | "CUSTOMER_PROFILE";
export type PromotionalWidgetStyle = "CARD" | "INLINE" | "BANNER";
export type PromotionalWidgetSettings = {
  name: string;
  placements: PromotionalWidgetPlacement[];
  headline: string;
  message: string;
  profileHeadline: string;
  profileMessage: string;
  style: PromotionalWidgetStyle;
  accentColor: string;
  backgroundColor: string;
  textColor: string;
  priority: number;
  enabled: boolean;
};
export type PromotionalWidgetPreviewLine = {
  variantId: string;
  quantity: number;
  lineTotal: string | number;
};
export function normalizePromotionalWidgetSettings(input: unknown): PromotionalWidgetSettings;
export function normalizePromotionalWidgetPreviewRequest(input: Record<string, unknown> & {
  placement: PromotionalWidgetPlacement;
  currencyCode?: string | null;
  orderSubtotal?: string | number | null;
  lines?: PromotionalWidgetPreviewLine[];
}): {
  placement: PromotionalWidgetPlacement;
  currencyCode: string | null;
  lines: Array<{
    variantId: string;
    numericVariantId: string;
    quantity: number;
    lineTotal: string;
    lineTotalMinorUnits: string;
  }>;
  orderSubtotal: string | null;
  orderSubtotalMinorUnits: string | null;
};
export const PROMOTIONAL_WIDGET_PLACEMENTS: readonly PromotionalWidgetPlacement[];

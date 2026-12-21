const MANUALLY_RESOLVABLE_REFUND_REVIEW_CODES = new Set([
  "PAYMENT_ONLY_REFUND_NO_LINE_ITEMS",
  "SHIPPING_ONLY_REFUND_NO_LINE_ITEMS",
  "TAX_OR_ADJUSTMENT_ONLY_REFUND_NO_LINE_ITEMS",
  "REFUND_NO_MERCHANDISE_LINES",
  "REFUND_DETAILS_INCOMPLETE",
  "MANUAL_RESOLUTION_REJECTED",
  "MANUAL_RESOLUTION_INSUFFICIENT_STORE_CREDIT",
  "MANUAL_BALANCE_LOOKUP_FAILED",
]);

const LEGACY_REVIEW_MESSAGES = new Map([
  [
    "the refund contains no merchandise line items. review it manually before changing store credit.",
    "REFUND_NO_MERCHANDISE_LINES",
  ],
]);

/**
 * Older refund rows stored a plain-language reason before review codes were
 * introduced. Recognize only the exact known legacy message; unknown or
 * financially uncertain reasons remain blocked from manual resolution.
 */
export function reviewCodeFromMessage(value) {
  const message = typeof value === "string" ? value.trim() : "";
  const prefixedCode = /^([A-Z0-9_]+):/.exec(message)?.[1];
  if (prefixedCode) return prefixedCode;

  const normalizedLegacyMessage = message.replace(/\\s+/g, " ").toLowerCase();
  return LEGACY_REVIEW_MESSAGES.get(normalizedLegacyMessage) ?? null;
}

export function isManuallyResolvableReviewCode(code) {
  return typeof code === "string" && MANUALLY_RESOLVABLE_REFUND_REVIEW_CODES.has(code);
}

export const MAX_WEBHOOK_ATTEMPTS = 8;

const INITIAL_RETRY_DELAY_MS = 30_000;
const MAX_RETRY_DELAY_MS = 60 * 60 * 1000;

export const D28_TEST_FIRST_DELIVERY_MARKER =
  "D28_TEST_FIRST_DELIVERY_REJECTED";

/**
 * Classify the one-time D28 staging-only refund webhook failure injection.
 * The route looks up existingEvent by the authenticated (shop, webhookId)
 * unique key before calling this helper.
 */
export function classifyD28RefundWebhookDelivery({
  shop,
  targetShop,
  orderGid,
  targetOrderGid,
  topic,
  payloadHash,
  existingEvent,
}) {
  if (
    !targetOrderGid ||
    shop !== targetShop ||
    orderGid !== targetOrderGid
  ) {
    return "NORMAL";
  }

  if (!existingEvent) return "REJECT_FIRST_DELIVERY";

  if (
    existingEvent.topic === topic &&
    existingEvent.payloadHash === payloadHash &&
    existingEvent.lastError === D28_TEST_FIRST_DELIVERY_MARKER
  ) {
    return "ACKNOWLEDGE_REDELIVERY";
  }

  return "NORMAL";
}

export function getWebhookRetryDelayMs(attemptCount) {
  if (!Number.isInteger(attemptCount) || attemptCount < 1) {
    throw new RangeError("attemptCount must be a positive integer.");
  }

  const exponentialDelay =
    INITIAL_RETRY_DELAY_MS * (2 ** Math.min(attemptCount - 1, 20));

  return Math.min(exponentialDelay, MAX_RETRY_DELAY_MS);
}

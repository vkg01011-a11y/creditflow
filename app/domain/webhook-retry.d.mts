export const MAX_WEBHOOK_ATTEMPTS: number;
export const D28_TEST_FIRST_DELIVERY_MARKER: "D28_TEST_FIRST_DELIVERY_REJECTED";

export type D28RefundWebhookDeliveryAction =
  | "NORMAL"
  | "REJECT_FIRST_DELIVERY"
  | "ACKNOWLEDGE_REDELIVERY";

export function classifyD28RefundWebhookDelivery(input: {
  shop: string;
  targetShop: string;
  orderGid: string;
  targetOrderGid: string | null;
  topic: string;
  payloadHash: string;
  existingEvent: {
    topic: string;
    payloadHash: string | null;
    lastError: string | null;
  } | null;
}): D28RefundWebhookDeliveryAction;

export function getWebhookRetryDelayMs(attemptCount: number): number;

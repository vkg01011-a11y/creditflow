import type { PrismaClient } from "@prisma/client";
import {
  hashEmailForShop,
  isPermanentEmailSuppression,
  mapResendEventStatus,
  shouldApplyProviderStatus,
} from "../domain/resend-webhook.mjs";

type ResendEventInput = {
  eventId: string;
  notificationId?: string | null;
  providerMessageId: string;
  eventType: string;
  occurredAt: Date;
  recipients?: string[];
  bounceType?: string | null;
};

function isUniqueConstraintError(error: unknown) {
  return typeof error === "object" && error !== null && "code" in error &&
    (error as { code?: unknown }).code === "P2002";
}

export async function applyResendEmailEvent(
  db: PrismaClient,
  input: ResendEventInput,
) {
  const mappedStatus = mapResendEventStatus(input.eventType);
  if (!mappedStatus) return { received: true, ignored: true };
  const permanentBounce = input.eventType === "email.bounced" &&
    typeof input.bounceType === "string" &&
    input.bounceType.toLowerCase() === "permanent";
  // Temporary bounces can later recover to delivered. Permanent bounces are
  // terminal suppression states so a later event cannot misreport delivery.
  const status = permanentBounce ? "SUPPRESSED" : mappedStatus;

  const notification = input.notificationId
    ? await db.notification.findUnique({ where: { id: input.notificationId } })
    : await db.notification.findFirst({
      where: { provider: "resend", providerMessageId: input.providerMessageId },
    });
  if (!notification || ![
    "CREDIT_ISSUED", "CREDIT_EXPIRING", "CREDIT_REVERSED",
  ].includes(notification.type)) {
    return { received: true, ignored: true };
  }

  try {
    await db.$transaction(async (tx) => {
      await tx.emailProviderEvent.create({
        data: {
          providerEventId: input.eventId,
          notificationId: notification.id,
          providerMessageId: input.providerMessageId,
          eventType: input.eventType,
          occurredAt: input.occurredAt,
        },
      });

      const latest = await tx.notification.findUnique({
        where: { id: notification.id },
        select: { status: true, providerStatusAt: true, sentAt: true },
      });
      if (!latest) return;
      const shouldApply = shouldApplyProviderStatus({
        currentStatus: latest.status,
        currentAt: latest.providerStatusAt,
        nextStatus: status,
        nextAt: input.occurredAt,
      });
      await tx.notification.update({
        where: { id: notification.id },
        data: {
          provider: "resend",
          providerMessageId: input.providerMessageId,
          ...(shouldApply ? {
            status,
            providerStatusAt: input.occurredAt,
            sentAt: latest.sentAt ?? input.occurredAt,
            lastError: status === "FAILED" || status === "BOUNCED" || status === "SUPPRESSED"
              ? "Email provider reported " + input.eventType + "."
              : null,
          } : {}),
        },
      });

      if (isPermanentEmailSuppression(input.eventType, {
        bounce: { type: input.bounceType ?? undefined },
      })) {
        for (const recipient of input.recipients ?? []) {
          const recipientHash = hashEmailForShop(
            notification.shop,
            recipient,
            process.env.SHOPIFY_API_SECRET,
          );
          if (!recipientHash) continue;
          const reason = input.eventType === "email.bounced"
            ? "PERMANENT_BOUNCE"
            : input.eventType.toUpperCase();
          await tx.emailSuppression.upsert({
            where: { shop_customerGid_recipientHash: {
              shop: notification.shop,
              customerGid: notification.customerGid,
              recipientHash,
            } },
            create: {
              shop: notification.shop,
              customerGid: notification.customerGid,
              recipientHash,
              reason,
              sourceEventId: input.eventId,
            },
            update: { reason, sourceEventId: input.eventId },
          });
        }
      }
    });
  } catch (error) {
    if (isUniqueConstraintError(error)) return { received: true, duplicate: true };
    throw error;
  }

  return { received: true };
}

import { createHash } from "node:crypto";
import type { ActionFunctionArgs } from "react-router";
import { Prisma } from "@prisma/client";

import { authenticate } from "../shopify.server";
import db from "../db.server";
import { normalizeRefundPayload } from "../domain/webhook-payload.mjs";
import {
  classifyD28RefundWebhookDelivery,
  D28_TEST_FIRST_DELIVERY_MARKER,
} from "../domain/webhook-retry.mjs";

const D28_TEST_SHOP = "creditflow-dev-vivek.myshopify.com";

export const action = async ({ request }: ActionFunctionArgs) => {
  const { apiVersion, payload, shop, topic, webhookId } =
    await authenticate.webhook(request);

  if (topic !== "REFUNDS_CREATE") {
    return new Response("Webhook topic not handled by this endpoint.", { status: 200 });
  }

  const normalized = normalizeRefundPayload(payload);
  const serialized = JSON.stringify(normalized);
  const payloadHash = createHash("sha256").update(serialized).digest("hex");
  const where = { shop_webhookId: { shop, webhookId } };

  // Temporary D28 acceptance-test hook. It is inert unless the exact D28
  // order GID is configured on the staging web service, and it is additionally
  // restricted to the named development shop. Never configure this in prod.
  const d28TargetOrderGid =
    process.env.CREDITFLOW_D28_TEST_ORDER_GID?.trim() || null;

  if (shop === D28_TEST_SHOP && d28TargetOrderGid) {
    const existingEvent = normalized.orderGid === d28TargetOrderGid
      ? await db.webhookEvent.findUnique({
          where,
          select: { topic: true, payloadHash: true, lastError: true },
        })
      : null;

    let d28Action = classifyD28RefundWebhookDelivery({
      shop,
      targetShop: D28_TEST_SHOP,
      orderGid: normalized.orderGid,
      targetOrderGid: d28TargetOrderGid,
      topic,
      payloadHash,
      existingEvent,
    });

    if (d28Action === "REJECT_FIRST_DELIVERY") {
      // createMany + skipDuplicates makes the first-failure marker atomic for
      // concurrent copies of the same authenticated Shopify webhook ID.
      const inserted = await db.webhookEvent.createMany({
        data: [{
          shop,
          webhookId,
          topic,
          apiVersion,
          status: "RECEIVED",
          payload: normalized as Prisma.InputJsonValue,
          payloadHash,
          lastError: D28_TEST_FIRST_DELIVERY_MARKER,
        }],
        skipDuplicates: true,
      });

      if (inserted.count === 1) {
        console.warn("[CreditFlow] D28 staging test intentionally rejected the first refund delivery.", {
          shop,
          orderGid: normalized.orderGid,
          refundGid: normalized.refundGid,
          webhookId,
        });
        return new Response(
          "Temporary D28 staging test: first delivery intentionally rejected to trigger Shopify retry.",
          { status: 503 },
        );
      }

      // A concurrent request may have inserted the same (shop, webhookId)
      // after the initial lookup. Re-read it and acknowledge only the identical
      // payload carrying our one-time test marker.
      const racedEvent = await db.webhookEvent.findUnique({
        where,
        select: { topic: true, payloadHash: true, lastError: true },
      });
      d28Action = classifyD28RefundWebhookDelivery({
        shop,
        targetShop: D28_TEST_SHOP,
        orderGid: normalized.orderGid,
        targetOrderGid: d28TargetOrderGid,
        topic,
        payloadHash,
        existingEvent: racedEvent,
      });
    }

    if (d28Action === "ACKNOWLEDGE_REDELIVERY") {
      await db.webhookEvent.update({
        where,
        data: { lastError: null },
      });
      console.info("[CreditFlow] D28 staging test acknowledged the redelivery of the same refund webhook.", {
        shop,
        orderGid: normalized.orderGid,
        refundGid: normalized.refundGid,
        webhookId,
        payloadHash,
      });
      return new Response(null, { status: 200 });
    }
  }

  await db.webhookEvent.upsert({
    where,
    create: {
      shop, webhookId, topic, apiVersion, status: "RECEIVED",
      payload: normalized as Prisma.InputJsonValue, payloadHash,
    },
    update: {},
  });

  return new Response(null, { status: 200 });
};

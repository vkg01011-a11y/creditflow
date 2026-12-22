import type { ActionFunctionArgs } from "react-router";

import db from "../db.server";
import { getShopMetadata } from "../services/merchant.server";
import { getBillingStatus, hasDeveloperEmailTestAccess } from "../services/billing.server";
import { safeEmailError, sendCreditEmailPreview } from "../services/email-notifications.server";
import {
  ensureMerchantResendSendingKey,
  hasMerchantResendSendingKey,
} from "../services/resend-credentials.server";
import { authenticate } from "../shopify.server";

export const action = async ({ request }: ActionFunctionArgs) => {
  if (request.method !== "POST") {
    return Response.json({ error: "Method not allowed." }, { status: 405 });
  }

  const { admin, session } = await authenticate.admin(request);
  const shop = session.shop;
  const form = await request.formData();
  const recipient = String(form.get("recipient") ?? "").trim();
  const type = String(form.get("type") ?? "issued");
  const submissionId = String(form.get("submissionId") ?? "");
  if (!/^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/.test(recipient) || recipient.length > 254) {
    return Response.json({ error: "Enter a valid test-recipient email address." }, { status: 400 });
  }
  if (type !== "issued" && type !== "expiring" && type !== "reversed") {
    return Response.json({ error: "Choose a valid preview email." }, { status: 400 });
  }
  if (!/^[0-9a-f-]{36}$/i.test(submissionId)) {
    return Response.json({ error: "Refresh this page and try again." }, { status: 400 });
  }

  let billing;
  try {
    billing = await getBillingStatus(admin, shop);
  } catch {
    return Response.json({ error: "Pikmora Perks could not verify the current plan. Save settings and try again later." }, { status: 503 });
  }
  const developerEmailTestAccess = await hasDeveloperEmailTestAccess(admin, shop);
  if (!billing.emailEntitled && !developerEmailTestAccess) {
    return Response.json({ error: "Branded email previews can be sent on Professional and Business plans." }, { status: 403 });
  }
  let settings = await db.emailNotificationSettings.findUnique({ where: { shop } });
  if (!settings) {
    return Response.json({ error: "Save your email design before sending a preview." }, { status: 409 });
  }
  const verifiedMerchantSender = settings.resendDomainStatus === "verified" &&
    typeof settings.senderEmail === "string" &&
    typeof settings.resendDomainName === "string" &&
    settings.senderEmail.toLowerCase().endsWith("@" + settings.resendDomainName.toLowerCase());
  if (!verifiedMerchantSender || !settings.resendDomainId) {
    return Response.json({ error: "Custom email test sending requires a verified merchant sending domain." }, { status: 503 });
  }

  try {
    await ensureMerchantResendSendingKey(db, shop, settings.resendDomainId);
    settings = await db.emailNotificationSettings.findUnique({ where: { shop } });
    if (!hasMerchantResendSendingKey(shop, settings)) {
      return Response.json({ error: "This store's domain-restricted sending key is not ready yet. Refresh domain verification and try again." }, { status: 503 });
    }
    const shopMetadata = await getShopMetadata(shop, () => admin.graphql(`#graphql
      query CreditFlowEmailPreviewShop {
        shop {
          name
          currencyCode
          ianaTimezone
        }
      }
    `));
    if (!shopMetadata.currencyCode) {
      return Response.json({ error: "The shop currency is not available yet. Try again after shop details load." }, { status: 503 });
    }
    await sendCreditEmailPreview({
      shop,
      shopName: shopMetadata.storeName,
      currencyCode: shopMetadata.currencyCode,
      storeTimezone: shopMetadata.timezone,
      settings: settings as unknown as Record<string, unknown>,
      recipient,
      type,
      submissionId,
    });
    return Response.json({ message: "Resend accepted the preview request. Check the test inbox and spam folder." });
  } catch (error) {
    const providerMessage = safeEmailError(error);
    console.error("[CreditFlow] Test email preview failed", {
      shop,
      type,
      errorName: error instanceof Error ? error.name : "UnknownError",
      providerMessage,
    });
    const lower = providerMessage.toLowerCase();
    const message = /only send testing emails to your own email address/.test(lower)
      ? "Resend is still using its restricted test sender. Verify this exact sending domain in the same Resend account as Pikmora's sending API key before sending to other inboxes."
      : /domain.{0,40}not verified|not verified.{0,40}domain/.test(lower)
        ? "Resend does not recognise this sending domain as verified for Pikmora's current sending API key. Check that the sender domain and API key belong to the same Resend account."
        : providerMessage && providerMessage !== "Email delivery failed."
          ? "The email provider rejected the preview: " + providerMessage
          : "Pikmora could not send the preview. Check the sending domain, API key and recipient address.";
    return Response.json({ error: message }, { status: 502 });
  }
};

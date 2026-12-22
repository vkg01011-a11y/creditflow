import { randomInt, randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import type { ActionFunctionArgs } from "react-router";

import db from "../db.server";
import { authenticate } from "../shopify.server";
import {
  hashReplyToVerificationCode,
  normalizeReplyToEmail,
  verifyReplyToVerificationCode,
} from "../domain/reply-to-verification.mjs";
import {
  safeEmailError,
  sendReplyToVerificationEmail,
} from "../services/email-notifications.server";
import {
  ensureMerchantResendSendingKey,
  hasMerchantResendSendingKey,
} from "../services/resend-credentials.server";
import { getBillingStatus, hasDeveloperEmailTestAccess } from "../services/billing.server";
import {
  buildSenderEmail,
  createResendSendingDomain,
  getResendDomainQuotaSummary,
  getResendSendingDomain,
  normalizeSenderLocalPart,
  normalizeSendingDomain,
  verifyResendSendingDomain,
  type ResendDnsRecord,
  type ResendSendingDomain,
} from "../services/email-domains.server";

type DomainSettings = {
  shop?: string;
  resendDomainId: string | null;
  resendDomainName: string | null;
  resendDomainStatus: string | null;
  resendDomainRecords: unknown;
  resendDomainVerifiedAt: Date | null;
  senderEmail: string | null;
  senderName?: string | null;
  replyToEmail?: string | null;
  replyToEmailVerifiedAt?: Date | null;
  pendingReplyToEmail?: string | null;
  replyToVerificationCodeHash?: string | null;
  replyToVerificationExpiresAt?: Date | null;
  replyToVerificationSentAt?: Date | null;
  replyToVerificationAttemptCount?: number;
  resendSendingApiKeyId?: string | null;
  resendSendingApiKeyDomainId?: string | null;
  resendSendingApiKeyCiphertext?: string | null;
  resendSendingApiKeyIv?: string | null;
  resendSendingApiKeyAuthTag?: string | null;
  resendSendingKeyStatus?: string | null;
};

function publicDomain(settings: DomainSettings | null) {
  if (!settings?.resendDomainId || !settings.resendDomainName) return null;
  const records = Array.isArray(settings.resendDomainRecords)
    ? settings.resendDomainRecords as ResendDnsRecord[]
    : [];
  return {
    name: settings.resendDomainName,
    status: settings.resendDomainStatus ?? "pending",
    senderEmail: settings.senderEmail ?? "",
    verifiedAt: settings.resendDomainVerifiedAt?.toISOString() ?? null,
    records,
    sendingKeyReady: hasMerchantResendSendingKey(
      typeof settings.shop === "string" ? settings.shop : "",
      settings,
    ),
  };
}

async function loadSettings(shop: string) {
  return db.emailNotificationSettings.findUnique({
    where: { shop },
    select: {
      shop: true,
      resendDomainId: true,
      resendDomainName: true,
      resendDomainStatus: true,
      resendDomainRecords: true,
      resendDomainVerifiedAt: true,
      senderEmail: true,
      senderName: true,
      replyToEmail: true,
      replyToEmailVerifiedAt: true,
      pendingReplyToEmail: true,
      replyToVerificationCodeHash: true,
      replyToVerificationExpiresAt: true,
      replyToVerificationSentAt: true,
      replyToVerificationAttemptCount: true,
      resendSendingApiKeyId: true,
      resendSendingApiKeyDomainId: true,
      resendSendingApiKeyCiphertext: true,
      resendSendingApiKeyIv: true,
      resendSendingApiKeyAuthTag: true,
      resendSendingKeyStatus: true,
    },
  });
}

export const action = async ({ request }: ActionFunctionArgs) => {
  if (request.method !== "POST") {
    return Response.json({ error: "Method not allowed." }, { status: 405 });
  }

  const { admin, session } = await authenticate.admin(request);
  const shop = session.shop;
  const form = await request.formData();
  const intent = String(form.get("intent") ?? "");

  try {
    let billing;
    try {
      billing = await getBillingStatus(admin, shop);
    } catch {
      return Response.json({ error: "Pikmora could not verify this store's plan. Try again later." }, { status: 503 });
    }
    const developerEmailTestAccess = await hasDeveloperEmailTestAccess(admin, shop);
    if (!billing.emailEntitled && !developerEmailTestAccess) {
      return Response.json({ error: "Custom sending domains require an eligible paid plan." }, { status: 403 });
    }
    const existing = await loadSettings(shop);

    if (intent === "send-reply-to-code" || intent === "verify-reply-to-code") {
      const verifiedSender = existing?.resendDomainStatus === "verified" &&
        typeof existing.senderEmail === "string" &&
        typeof existing.resendDomainName === "string" &&
        existing.senderEmail.toLowerCase().endsWith("@" + existing.resendDomainName.toLowerCase());
      if (!verifiedSender) {
        return Response.json({ error: "Verify your sending domain before configuring a customer reply inbox." }, { status: 409 });
      }
      if (intent === "send-reply-to-code") {
        const recipient = normalizeReplyToEmail(form.get("replyToEmail"));
        const now = new Date();
        if (existing.replyToVerificationSentAt &&
          now.getTime() - existing.replyToVerificationSentAt.getTime() < 60_000) {
          return Response.json({ error: "Please wait 60 seconds before requesting another verification code." }, { status: 429 });
        }
        const secret = process.env.SHOPIFY_API_SECRET;
        if (!secret || secret.length < 16) {
          return Response.json({ error: "Reply-to verification is unavailable because secure verification is not configured. Contact support." }, { status: 503 });
        }
        if (!existing?.resendDomainId) {
          return Response.json({ error: "Connect a verified sending domain before sending a reply-inbox code." }, { status: 409 });
        }
        await ensureMerchantResendSendingKey(db, shop, existing.resendDomainId);
        const sendSettings = await loadSettings(shop);
        if (!hasMerchantResendSendingKey(shop, sendSettings)) {
          return Response.json({ error: "The store's domain-restricted sending key is not ready yet. Refresh the domain status and try again." }, { status: 503 });
        }
        const code = String(randomInt(100000, 1000000));
        const challengeId = randomUUID();
        const codeHash = hashReplyToVerificationCode(shop, recipient, code, secret);
        await sendReplyToVerificationEmail({
          shop,
          shopName: "Pikmora Perks",
          settings: sendSettings as unknown as Record<string, unknown>,
          recipient,
          code,
          challengeId,
        });
        await db.emailNotificationSettings.update({
          where: { shop },
          data: {
            pendingReplyToEmail: recipient,
            replyToVerificationCodeHash: codeHash,
            replyToVerificationExpiresAt: new Date(now.getTime() + 15 * 60_000),
            replyToVerificationSentAt: now,
            replyToVerificationAttemptCount: 0,
          },
        });
        return Response.json({
          success: true,
          message: "Verification code sent. Check that inbox and enter the six-digit code here.",
          pendingReplyToEmail: recipient,
        });
      }

      const pendingEmail = existing.pendingReplyToEmail;
      const codeHash = existing.replyToVerificationCodeHash;
      const expiresAt = existing.replyToVerificationExpiresAt;
      const attemptCount = existing.replyToVerificationAttemptCount ?? 0;
      if (!pendingEmail || !codeHash || !expiresAt) {
        return Response.json({ error: "Request a new verification code first." }, { status: 409 });
      }
      if (expiresAt.getTime() <= Date.now()) {
        await db.emailNotificationSettings.update({
          where: { shop },
          data: {
            pendingReplyToEmail: null,
            replyToVerificationCodeHash: null,
            replyToVerificationExpiresAt: null,
            replyToVerificationSentAt: null,
            replyToVerificationAttemptCount: 0,
          },
        });
        return Response.json({ error: "That verification code has expired. Request a new one." }, { status: 410 });
      }
      if (attemptCount >= 5) {
        return Response.json({ error: "Too many incorrect attempts. Request a new verification code." }, { status: 429 });
      }
      const code = String(form.get("code") ?? "").trim();
      if (!verifyReplyToVerificationCode(
        shop,
        pendingEmail,
        code,
        process.env.SHOPIFY_API_SECRET ?? "",
        codeHash,
      )) {
        const nextAttempts = attemptCount + 1;
        await db.emailNotificationSettings.update({
          where: { shop },
          data: {
            replyToVerificationAttemptCount: nextAttempts,
            ...(nextAttempts >= 5 ? {
              pendingReplyToEmail: null,
              replyToVerificationCodeHash: null,
              replyToVerificationExpiresAt: null,
              replyToVerificationSentAt: null,
              replyToVerificationAttemptCount: 0,
            } : {}),
          },
        });
        return Response.json({
          error: nextAttempts >= 5
            ? "Too many incorrect attempts. Request a new verification code."
            : "That code is incorrect. Check the code and try again.",
        }, { status: nextAttempts >= 5 ? 429 : 400 });
      }
      const verifiedAt = new Date();
      const saved = await db.emailNotificationSettings.update({
        where: { shop },
        data: {
          replyToEmail: pendingEmail,
          replyToEmailVerifiedAt: verifiedAt,
          pendingReplyToEmail: null,
          replyToVerificationCodeHash: null,
          replyToVerificationExpiresAt: null,
          replyToVerificationSentAt: null,
          replyToVerificationAttemptCount: 0,
        },
        select: { replyToEmail: true, replyToEmailVerifiedAt: true },
      });
      return Response.json({
        success: true,
        message: "Customer reply inbox verified. Pikmora will now use this address for replies.",
        replyToEmail: saved.replyToEmail,
        replyToEmailVerifiedAt: saved.replyToEmailVerifiedAt?.toISOString() ?? null,
      });
    }

    if (!process.env.RESEND_DOMAIN_MANAGEMENT_API_KEY) {
      return Response.json({ error: "Pikmora's email provider is not configured for domain management. Contact support." }, { status: 503 });
    }

    if (intent === "create") {
      if (existing?.resendDomainId) {
        return Response.json({ error: "This store already has a sending domain connected. Use the existing domain setup below." }, { status: 409 });
      }
      const domainName = normalizeSendingDomain(form.get("domain"));
      const senderLocalPart = normalizeSenderLocalPart(form.get("senderLocalPart") ?? "rewards");
      const usedByAnotherStore = await db.emailNotificationSettings.findFirst({
        where: { resendDomainName: domainName, shop: { not: shop } },
        select: { shop: true },
      });
      if (usedByAnotherStore) {
        return Response.json({ error: "This sending domain is already connected to another store in Pikmora." }, { status: 409 });
      }

      let domainQuota;
      try {
        domainQuota = await getResendDomainQuotaSummary();
      } catch (quotaError) {
        console.error("[Pikmora] Unable to verify shared Resend domain capacity", {
          errorName: quotaError instanceof Error ? quotaError.name : "UnknownError",
        });
        return Response.json({
          error: "Pikmora could not verify its current email-domain capacity. Please try again shortly; no domain or DNS records have been created.",
        }, { status: 503 });
      }
      if (domainQuota.isAtLimit) {
        return Response.json({
          error: "Pikmora has reached its current shared email-domain capacity. Please contact Pikmora support before trying again; no domain or DNS records have been created.",
        }, { status: 409 });
      }

      const providerDomain = await createResendSendingDomain(domainName);
      const senderEmail = buildSenderEmail(senderLocalPart, providerDomain.name);
      await db.emailNotificationSettings.upsert({
        where: { shop },
        create: {
          shop,
          resendDomainId: providerDomain.id,
          resendDomainName: providerDomain.name,
          resendDomainStatus: providerDomain.status,
          resendDomainRecords: providerDomain.records as unknown as Prisma.InputJsonValue,
          resendDomainVerifiedAt: providerDomain.status === "verified" ? new Date() : null,
          senderEmail,
        },
        update: {
          resendDomainId: providerDomain.id,
          resendDomainName: providerDomain.name,
          resendDomainStatus: providerDomain.status,
          resendDomainRecords: providerDomain.records as unknown as Prisma.InputJsonValue,
          resendDomainVerifiedAt: providerDomain.status === "verified" ? new Date() : null,
          senderEmail,
        },
      });
      if (providerDomain.status === "verified") {
        await ensureMerchantResendSendingKey(db, shop, providerDomain.id);
      }
      const fresh = await loadSettings(shop);
      return Response.json({
        success: true,
        message: providerDomain.status === "verified"
          ? "Domain added and its dedicated sending key is ready."
          : "Domain added. Copy the DNS records below into your domain provider, then verify them.",
        domain: publicDomain(fresh),
      });
    }

    if (!existing?.resendDomainId) {
      return Response.json({ error: "Connect a sending domain before using this action." }, { status: 409 });
    }

    if (intent === "save-sender") {
      if (existing.resendDomainStatus !== "verified") {
        return Response.json({ error: "Verify your sending domain before changing its sender address." }, { status: 409 });
      }
      const senderLocalPart = normalizeSenderLocalPart(form.get("senderLocalPart"));
      const senderEmail = buildSenderEmail(senderLocalPart, existing.resendDomainName ?? "");
      const saved = await db.emailNotificationSettings.update({
        where: { shop },
        data: { senderEmail },
        select: {
          shop: true,
          resendDomainId: true, resendDomainName: true, resendDomainStatus: true,
          resendDomainRecords: true, resendDomainVerifiedAt: true, senderEmail: true,
          resendSendingApiKeyId: true, resendSendingApiKeyDomainId: true,
          resendSendingApiKeyCiphertext: true, resendSendingApiKeyIv: true,
          resendSendingApiKeyAuthTag: true, resendSendingKeyStatus: true,
        },
      });
      return Response.json({ success: true, message: "Sender address updated.", domain: publicDomain(saved) });
    }

    if (intent !== "verify" && intent !== "refresh") {
      return Response.json({ error: "Choose a valid domain action." }, { status: 400 });
    }

    if (intent === "verify") {
      await verifyResendSendingDomain(existing.resendDomainId);
    }
    const providerDomain: ResendSendingDomain = await getResendSendingDomain(existing.resendDomainId);
    await db.emailNotificationSettings.update({
      where: { shop },
      data: {
        resendDomainStatus: providerDomain.status,
        resendDomainRecords: providerDomain.records as unknown as Prisma.InputJsonValue,
        resendDomainVerifiedAt: providerDomain.status === "verified"
          ? existing.resendDomainVerifiedAt ?? new Date()
          : null,
        ...(providerDomain.status === "verified" && !existing.senderEmail
          ? { senderEmail: buildSenderEmail("rewards", providerDomain.name) }
          : {}),
      },
      select: {
        resendDomainId: true, resendDomainName: true, resendDomainStatus: true,
        resendDomainRecords: true, resendDomainVerifiedAt: true, senderEmail: true,
      },
    });
    if (providerDomain.status === "verified") {
      await ensureMerchantResendSendingKey(db, shop, providerDomain.id);
    }
    const fresh = await loadSettings(shop);
    const statusMessage = providerDomain.status === "verified"
      ? "Your sending domain is verified and its dedicated sending key is ready. Pikmora will send this store's emails using its domain-restricted key."
      : "The provider status is " + providerDomain.status + ". DNS changes can take some time to propagate; refresh this page and verify again.";
    return Response.json({ success: true, message: statusMessage, domain: publicDomain(fresh) });
  } catch (error) {
    const message = safeEmailError(error) || "Unable to update your sending domain.";
    const lower = message.toLowerCase();
    const providerMessage = /only send testing emails to your own email address/.test(lower)
      ? "Resend is still using its restricted test sender. Verify the exact sending domain in the same Resend account as Pikmora's sending API key before sending to other inboxes."
      : /domain.{0,40}not verified|not verified.{0,40}domain/.test(lower)
        ? "Resend does not recognise this sending domain as verified for the API key currently configured in Pikmora. Check that both belong to the same Resend account."
        : message;
    return Response.json({ error: providerMessage }, { status: 400 });
  }
};

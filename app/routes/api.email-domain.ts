import type { Prisma } from "@prisma/client";
import type { ActionFunctionArgs } from "react-router";

import db from "../db.server";
import { authenticate } from "../shopify.server";
import { getBillingStatus, hasDeveloperEmailTestAccess } from "../services/billing.server";
import {
  buildSenderEmail,
  createResendSendingDomain,
  getResendSendingDomain,
  normalizeSenderLocalPart,
  normalizeSendingDomain,
  verifyResendSendingDomain,
  type ResendDnsRecord,
  type ResendSendingDomain,
} from "../services/email-domains.server";

type DomainSettings = {
  resendDomainId: string | null;
  resendDomainName: string | null;
  resendDomainStatus: string | null;
  resendDomainRecords: unknown;
  resendDomainVerifiedAt: Date | null;
  senderEmail: string | null;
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
  };
}

async function loadSettings(shop: string) {
  return db.emailNotificationSettings.findUnique({
    where: { shop },
    select: {
      resendDomainId: true,
      resendDomainName: true,
      resendDomainStatus: true,
      resendDomainRecords: true,
      resendDomainVerifiedAt: true,
      senderEmail: true,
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
    if (!process.env.RESEND_DOMAIN_MANAGEMENT_API_KEY) {
      return Response.json({ error: "Pikmora's email provider is not configured for domain management. Contact support." }, { status: 503 });
    }

    const existing = await loadSettings(shop);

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

      const providerDomain = await createResendSendingDomain(domainName);
      const senderEmail = buildSenderEmail(senderLocalPart, providerDomain.name);
      const saved = await db.emailNotificationSettings.upsert({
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
      return Response.json({
        success: true,
        message: "Domain added. Copy the DNS records below into your domain provider, then verify them.",
        domain: publicDomain(saved),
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
          resendDomainId: true, resendDomainName: true, resendDomainStatus: true,
          resendDomainRecords: true, resendDomainVerifiedAt: true, senderEmail: true,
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
    const saved = await db.emailNotificationSettings.update({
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
    const statusMessage = providerDomain.status === "verified"
      ? "Your sending domain is verified. Pikmora will now send custom reward emails from your domain."
      : "The provider status is " + providerDomain.status + ". DNS changes can take some time to propagate; refresh this page and verify again.";
    return Response.json({ success: true, message: statusMessage, domain: publicDomain(saved) });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unable to update your sending domain.";
    return Response.json({ error: message }, { status: 400 });
  }
};

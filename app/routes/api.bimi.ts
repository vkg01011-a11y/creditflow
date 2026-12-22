import type { ActionFunctionArgs } from "react-router";
import { Prisma } from "@prisma/client";

import db from "../db.server";
import { authenticate } from "../shopify.server";
import { getBillingStatus, hasDeveloperEmailTestAccess } from "../services/billing.server";
import { checkBimiDns } from "../services/bimi.server";
import { buildBimiDnsRecord, normalizeBimiAssetUrl } from "../domain/bimi.mjs";

function serializeBimiSettings(settings: {
  bimiEnabled: boolean;
  bimiDismissed: boolean;
  bimiLogoUrl: string | null;
  bimiCertificateUrl: string | null;
  bimiLastCheckedAt: Date | null;
  bimiLastCheckResult: Prisma.JsonValue | null;
}) {
  return {
    enabled: settings.bimiEnabled,
    dismissed: settings.bimiDismissed,
    logoUrl: settings.bimiLogoUrl ?? "",
    certificateUrl: settings.bimiCertificateUrl ?? "",
    lastCheckedAt: settings.bimiLastCheckedAt?.toISOString() ?? null,
    lastCheck: settings.bimiLastCheckResult,
  };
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
    const developerAccess = await hasDeveloperEmailTestAccess(admin, shop);
    if (!billing.emailEntitled && !developerAccess) {
      return Response.json({ error: "BIMI setup is available with an eligible Custom Email plan." }, { status: 403 });
    }

    const existing = await db.emailNotificationSettings.findUnique({
      where: { shop },
      select: {
        shop: true,
        resendDomainName: true,
        resendDomainStatus: true,
        bimiEnabled: true,
        bimiDismissed: true,
        bimiLogoUrl: true,
        bimiCertificateUrl: true,
        bimiLastCheckedAt: true,
        bimiLastCheckResult: true,
      },
    });

    if (!existing?.resendDomainName || existing.resendDomainStatus !== "verified") {
      return Response.json({ error: "Connect and verify your sending domain before configuring the optional inbox logo." }, { status: 409 });
    }

    if (intent === "dismiss") {
      const updated = await db.emailNotificationSettings.update({
        where: { shop },
        data: { bimiDismissed: true },
      });
      return Response.json({
        success: true,
        message: "BIMI setup skipped. Custom email delivery is unchanged; you can reopen this setup any time.",
        settings: serializeBimiSettings(updated),
      });
    }

    if (intent === "save") {
      const logoUrl = normalizeBimiAssetUrl(String(form.get("logoUrl") ?? ""), "logo");
      const certificateInput = String(form.get("certificateUrl") ?? "").trim();
      const certificateUrl = certificateInput
        ? normalizeBimiAssetUrl(certificateInput, "certificate")
        : null;
      const updated = await db.emailNotificationSettings.update({
        where: { shop },
        data: {
          bimiEnabled: true,
          bimiDismissed: false,
          bimiLogoUrl: logoUrl,
          bimiCertificateUrl: certificateUrl,
          bimiLastCheckedAt: null,
          bimiLastCheckResult: Prisma.DbNull,
        },
      });
      const dnsRecord = buildBimiDnsRecord(existing.resendDomainName, logoUrl, certificateUrl ?? "");
      return Response.json({
        success: true,
        message: "Optional BIMI settings saved. Add this TXT record to your DNS, then check the setup.",
        settings: serializeBimiSettings(updated),
        dnsRecord,
      });
    }

    if (intent === "check") {
      if (!existing.bimiEnabled || !existing.bimiLogoUrl) {
        return Response.json({ error: "Save your BIMI logo URL first. This setup is optional; custom reward emails work without it." }, { status: 409 });
      }
      const report = await checkBimiDns(
        existing.resendDomainName,
        existing.bimiLogoUrl,
        existing.bimiCertificateUrl,
      );
      const updated = await db.emailNotificationSettings.update({
        where: { shop },
        data: {
          bimiLastCheckedAt: new Date(report.checkedAt),
          bimiLastCheckResult: report as unknown as Prisma.InputJsonValue,
        },
      });
      return Response.json({
        success: true,
        message: "BIMI DNS check completed. DNS matching does not validate the SVG contents or certificate issuer.",
        settings: serializeBimiSettings(updated),
        dnsRecord: buildBimiDnsRecord(
          existing.resendDomainName,
          existing.bimiLogoUrl,
          existing.bimiCertificateUrl ?? "",
        ),
        report,
      });
    }

    return Response.json({ error: "Choose a valid BIMI action." }, { status: 400 });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unable to update the optional BIMI setup.";
    const status = message.includes("DNS lookup is temporarily unavailable") ? 503 : 400;
    return Response.json({ error: message }, { status });
  }
};

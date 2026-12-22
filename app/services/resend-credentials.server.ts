import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";

import {
  decryptResendApiKey,
  encryptResendApiKey,
  validateResendCredentialEncryptionKey,
} from "../domain/resend-api-credential.mjs";
import {
  createResendSendingApiKey,
  revokeResendSendingApiKey,
} from "./email-domains.server";

type CredentialSettings = {
  shop?: unknown;
  resendDomainId?: unknown;
  resendDomainStatus?: unknown;
  resendSendingApiKeyId?: unknown;
  resendSendingApiKeyDomainId?: unknown;
  resendSendingApiKeyCiphertext?: unknown;
  resendSendingApiKeyIv?: unknown;
  resendSendingApiKeyAuthTag?: unknown;
  resendSendingKeyStatus?: unknown;
};

const PROVISIONING_STALE_MS = 5 * 60 * 1000;

export function hasMerchantResendSendingKey(shop: string, settings: CredentialSettings | null | undefined) {
  return Boolean(
    settings &&
    typeof shop === "string" && shop.trim() &&
    settings.resendDomainStatus === "verified" &&
    typeof settings.resendDomainId === "string" && settings.resendDomainId &&
    settings.resendSendingKeyStatus === "ACTIVE" &&
    settings.resendSendingApiKeyDomainId === settings.resendDomainId &&
    typeof settings.resendSendingApiKeyCiphertext === "string" && settings.resendSendingApiKeyCiphertext &&
    typeof settings.resendSendingApiKeyIv === "string" && settings.resendSendingApiKeyIv &&
    typeof settings.resendSendingApiKeyAuthTag === "string" && settings.resendSendingApiKeyAuthTag,
  );
}

export function getMerchantResendSendingApiKey(shop: string, settings: CredentialSettings | null | undefined) {
  if (!hasMerchantResendSendingKey(shop, settings) || typeof settings?.resendDomainId !== "string") {
    throw new Error("This store's verified sending domain is not ready for branded email. Refresh domain verification and try again.");
  }
  const ciphertext = settings.resendSendingApiKeyCiphertext;
  const iv = settings.resendSendingApiKeyIv;
  const authTag = settings.resendSendingApiKeyAuthTag;
  if (typeof ciphertext !== "string" || typeof iv !== "string" || typeof authTag !== "string") {
    throw new Error("This merchant's Resend sending credential is incomplete. Reconnect the sending domain.");
  }
  return decryptResendApiKey({
    ciphertext,
    iv,
    authTag,
  }, shop, settings.resendDomainId, process.env.RESEND_CREDENTIAL_ENCRYPTION_KEY);
}

/**
 * Idempotently creates a domain-scoped Sending Access key once a Resend domain
 * is verified. A short DB lease prevents concurrent requests creating duplicate
 * keys for the same merchant/domain. The raw token is encrypted immediately.
 */
export async function ensureMerchantResendSendingKey(
  db: PrismaClient,
  shop: string,
  domainId: string,
): Promise<{ ready: true; keyId: string }> {
  const managementKey = process.env.RESEND_DOMAIN_MANAGEMENT_API_KEY?.trim();
  const encryptionSecret = process.env.RESEND_CREDENTIAL_ENCRYPTION_KEY;
  validateResendCredentialEncryptionKey(encryptionSecret);

  const settings = await db.emailNotificationSettings.findUnique({
    where: { shop },
    select: {
      shop: true,
      resendDomainId: true,
      resendDomainStatus: true,
      resendSendingApiKeyId: true,
      resendSendingApiKeyDomainId: true,
      resendSendingApiKeyCiphertext: true,
      resendSendingApiKeyIv: true,
      resendSendingApiKeyAuthTag: true,
      resendSendingKeyStatus: true,
    },
  });
  if (!settings || settings.resendDomainId !== domainId || settings.resendDomainStatus !== "verified") {
    throw new Error("Verify the merchant's Resend domain before provisioning its sending credential.");
  }

  if (hasMerchantResendSendingKey(shop, settings)) {
    // Validate decryption now so a wrong/missing platform encryption secret is
    // discovered during setup, not during a later customer notification.
    getMerchantResendSendingApiKey(shop, settings);
    return { ready: true, keyId: String(settings.resendSendingApiKeyId ?? "") };
  }

  if (!managementKey) throw new Error("Pikmora's Resend management key is not configured. Contact support.");

  const claimToken = randomUUID();
  const staleBefore = new Date(Date.now() - PROVISIONING_STALE_MS);
  const claim = await db.emailNotificationSettings.updateMany({
    where: {
      shop,
      resendDomainId: domainId,
      resendDomainStatus: "verified",
      OR: [
        { resendSendingKeyStatus: null },
        { resendSendingKeyStatus: "FAILED", resendSendingKeyProvisioningAt: { lt: staleBefore } },
        { resendSendingKeyStatus: "FAILED", resendSendingKeyProvisioningAt: null },
        { resendSendingKeyStatus: "PROVISIONING", resendSendingKeyProvisioningAt: { lt: staleBefore } },
        { resendSendingKeyStatus: "PROVISIONING", resendSendingKeyProvisioningAt: null },
        { resendSendingKeyStatus: "ACTIVE", resendSendingApiKeyDomainId: { not: domainId } },
        { resendSendingKeyStatus: "ACTIVE", resendSendingApiKeyDomainId: null },
        { resendSendingKeyStatus: "ACTIVE", resendSendingApiKeyCiphertext: null },
        { resendSendingKeyStatus: "ACTIVE", resendSendingApiKeyIv: null },
        { resendSendingKeyStatus: "ACTIVE", resendSendingApiKeyAuthTag: null },
      ],
    },
    data: {
      resendSendingKeyStatus: "PROVISIONING",
      resendSendingKeyProvisioningAt: new Date(),
      resendSendingKeyProvisioningToken: claimToken,
    },
  });

  if (claim.count !== 1) {
    const current = await db.emailNotificationSettings.findUnique({
      where: { shop },
      select: {
        resendDomainId: true, resendDomainStatus: true,
        resendSendingApiKeyId: true, resendSendingApiKeyDomainId: true,
        resendSendingApiKeyCiphertext: true, resendSendingApiKeyIv: true,
        resendSendingApiKeyAuthTag: true, resendSendingKeyStatus: true,
      },
    });
    if (hasMerchantResendSendingKey(shop, current)) {
      getMerchantResendSendingApiKey(shop, current);
      return { ready: true, keyId: current?.resendSendingApiKeyId ?? "" };
    }
    throw new Error("Pikmora is already preparing this store's email sending credential. Refresh the domain status and try again in a few minutes.");
  }

  const previousKeyId = settings.resendSendingApiKeyId;
  let createdKeyId: string | null = null;
  try {
    const created = await createResendSendingApiKey(domainId, shop);
    createdKeyId = created.id;
    const encrypted = encryptResendApiKey(created.token, shop, domainId, encryptionSecret);
    const saved = await db.emailNotificationSettings.updateMany({
      where: { shop, resendDomainId: domainId, resendSendingKeyProvisioningToken: claimToken },
      data: {
        resendSendingApiKeyId: created.id,
        resendSendingApiKeyDomainId: domainId,
        resendSendingApiKeyCiphertext: encrypted.ciphertext,
        resendSendingApiKeyIv: encrypted.iv,
        resendSendingApiKeyAuthTag: encrypted.authTag,
        resendSendingKeyStatus: "ACTIVE",
        resendSendingKeyProvisionedAt: new Date(),
        resendSendingKeyProvisioningAt: null,
        resendSendingKeyProvisioningToken: null,
      },
    });
    if (saved.count !== 1) {
      await revokeResendSendingApiKey(created.id).catch(() => undefined);
      throw new Error("The store's domain changed while its sending credential was being saved. Refresh domain setup and try again.");
    }

    if (previousKeyId && previousKeyId !== created.id) {
      await revokeResendSendingApiKey(previousKeyId).catch((error: unknown) => {
        console.warn("[CreditFlow] Unable to revoke a replaced merchant Resend API key", {
          shop,
          errorName: error instanceof Error ? error.name : "UnknownError",
        });
      });
    }
    return { ready: true, keyId: created.id };
  } catch (error) {
    if (createdKeyId) await revokeResendSendingApiKey(createdKeyId).catch(() => undefined);
    await db.emailNotificationSettings.updateMany({
      where: { shop, resendDomainId: domainId, resendSendingKeyProvisioningToken: claimToken },
      data: {
        resendSendingKeyStatus: "FAILED",
        resendSendingKeyProvisioningAt: new Date(),
        resendSendingKeyProvisioningToken: null,
      },
    }).catch(() => undefined);
    throw error;
  }
}


/**
 * Backfills missing domain-scoped Resend credentials for verified merchants.
 * Called by the existing authenticated worker; bounded batches and per-shop
 * provisioning leases make it safe across overlapping worker invocations.
 */
export async function provisionPendingMerchantResendSendingKeys(
  db: PrismaClient,
  excludedShops: string[] = [],
  requestedLimit = 3,
): Promise<{ scanned: number; provisioned: number; failed: number; blocked: string | null }> {
  const managementKey = process.env.RESEND_DOMAIN_MANAGEMENT_API_KEY?.trim();
  if (!managementKey) {
    return { scanned: 0, provisioned: 0, failed: 0, blocked: "MISSING_MANAGEMENT_KEY" };
  }

  try {
    validateResendCredentialEncryptionKey(process.env.RESEND_CREDENTIAL_ENCRYPTION_KEY);
  } catch {
    return { scanned: 0, provisioned: 0, failed: 0, blocked: "INVALID_ENCRYPTION_KEY" };
  }

  const numericLimit = Number(requestedLimit);
  const limit = Number.isInteger(numericLimit)
    ? Math.min(5, Math.max(1, numericLimit))
    : 3;
  const staleBefore = new Date(Date.now() - PROVISIONING_STALE_MS);
  const candidates = await db.emailNotificationSettings.findMany({
    where: {
      resendDomainStatus: "verified",
      resendDomainId: { not: null },
      ...(excludedShops.length ? { shop: { notIn: excludedShops } } : {}),
      OR: [
        { resendSendingKeyStatus: null },
        { resendSendingKeyStatus: "FAILED", resendSendingKeyProvisioningAt: { lt: staleBefore } },
        { resendSendingKeyStatus: "FAILED", resendSendingKeyProvisioningAt: null },
        { resendSendingKeyStatus: "PROVISIONING", resendSendingKeyProvisioningAt: { lt: staleBefore } },
        { resendSendingKeyStatus: "PROVISIONING", resendSendingKeyProvisioningAt: null },
        { resendSendingKeyStatus: "ACTIVE", resendSendingApiKeyDomainId: null },
        { resendSendingKeyStatus: "ACTIVE", resendSendingApiKeyCiphertext: null },
        { resendSendingKeyStatus: "ACTIVE", resendSendingApiKeyIv: null },
        { resendSendingKeyStatus: "ACTIVE", resendSendingApiKeyAuthTag: null },
      ],
    },
    orderBy: { updatedAt: "asc" },
    take: limit,
    select: { shop: true, resendDomainId: true },
  });

  let provisioned = 0;
  let failed = 0;
  await Promise.all(candidates.map(async (candidate) => {
    if (!candidate.resendDomainId) return;
    try {
      await ensureMerchantResendSendingKey(db, candidate.shop, candidate.resendDomainId);
      provisioned += 1;
    } catch (error) {
      failed += 1;
      console.warn("[CreditFlow] Merchant Resend key provisioning failed", {
        errorName: error instanceof Error ? error.name : "UnknownError",
      });
    }
  }));

  return { scanned: candidates.length, provisioned, failed, blocked: null };
}

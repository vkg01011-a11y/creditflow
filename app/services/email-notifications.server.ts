import type { PrismaClient } from "@prisma/client";
import type { authenticate } from "../shopify.server";
import { getBillingStatus, hasDeveloperEmailTestAccess } from "./billing.server";
import { renderCreditEmail } from "../domain/email-template.mjs";
import { getWebhookRetryDelayMs, MAX_WEBHOOK_ATTEMPTS } from "../domain/webhook-retry.mjs";
import { hashEmailForShop } from "../domain/resend-webhook.mjs";
import { currencyFractionDigits, fromMinorUnits, toMinorUnits } from "../domain/money.mjs";
import { isEmailTypeEnabled } from "../domain/email-preferences.mjs";
import { getMerchantResendSendingApiKey, ensureMerchantResendSendingKey } from "./resend-credentials.server";

type JsonRecord = Record<string, unknown>;

type ShopifyAdmin = NonNullable<
  Awaited<ReturnType<typeof authenticate.webhook>>["admin"]
>;

type NotificationLike = {
  id: string;
  shop: string;
  customerGid: string;
  dedupeKey: string;
  type: "CREDIT_ISSUED" | "CREDIT_EXPIRING" | "CREDIT_REVERSED";
  templateKey: string;
  metadata: unknown;
  attemptCount: number;
  firstAttemptAt?: Date | null;
};

type ExpiryScanGrant = {
  id: string;
  customerGid: string;
  amount: { toString(): string };
  currencyCode: string;
  expiresAt: Date | null;
  shopifyAccountGid: string | null;
  shopifyTransactionGid: string | null;
  ruleSnapshot?: unknown;
};

const EXPIRY_SCAN_PAGE_SIZE = 500;
const EXPIRY_SCAN_INTERVAL_MS = 4 * 60 * 1000;
const MAX_EXPIRY_SCAN_PAGES_PER_RUN = 2;

type ShopifyNotificationContext = {
  errors?: Array<{ message?: string }>;
  data?: {
    customer?: {
      email?: string | null;
      firstName?: string | null;
    } | null;
    storeCreditAccount?: {
      id: string;
      balance?: { amount: string; currencyCode: string } | null;
      transactions?: {
        edges?: Array<{
          node?: {
            id?: string;
            expiresAt?: string | null;
            remainingAmount?: { amount: string; currencyCode: string } | null;
          } | null;
        }>;
      };
    } | null;
    shop?: {
      name?: string | null;
      ianaTimezone?: string | null;
      myshopifyDomain?: string | null;
      primaryDomain?: { url?: string | null } | null;
    } | null;
  };
};

type ShopifyCustomerEmailContext = {
  errors?: Array<{ message?: string }>;
  data?: {
    customer?: { email?: string | null; firstName?: string | null } | null;
    shop?: {
      name?: string | null;
      ianaTimezone?: string | null;
      myshopifyDomain?: string | null;
      primaryDomain?: { url?: string | null } | null;
    } | null;
  };
};

type EmailRetryError = Error & { emailRetryable?: boolean };

function emailDeliveryError(message: string, retryable: boolean): EmailRetryError {
  const error = new Error(message) as EmailRetryError;
  error.emailRetryable = retryable;
  return error;
}

function asRecord(value: unknown): JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as JsonRecord
    : {};
}

function safeMessage(value: unknown) {
  if (!(value instanceof Error)) return "Email delivery failed.";

  return value.message
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+[.][A-Z]{2,}/gi, "[email]")
    .replace(/re_[A-Za-z0-9_-]{16,}/g, "[provider-key]")
    .slice(0, 1000);
}

export function formatMoney(amount: string, currencyCode: string) {
  try {
    const currency = currencyCode.toUpperCase();
    const digits = currencyFractionDigits(currency);
    const normalized = fromMinorUnits(toMinorUnits(String(amount), currency), currency);
    const [whole, fraction = ""] = normalized.split(".");
    const integerFormatter = new Intl.NumberFormat(undefined, {
      maximumFractionDigits: 0,
      useGrouping: true,
    });
    const integerParts = integerFormatter.formatToParts(BigInt(whole));
    const currencyParts = new Intl.NumberFormat(undefined, {
      style: "currency",
      currency,
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    }).formatToParts(0);
    let insertedInteger = false;
    return currencyParts.map((part) => {
      if (part.type === "integer" && !insertedInteger) {
        insertedInteger = true;
        return integerParts.map((integerPart) => integerPart.value).join("");
      }
      if (part.type === "fraction") return fraction;
      return part.value;
    }).join("");
  } catch {
    return currencyCode + " " + amount;
  }
}

function formatExpiryDate(value: string, timezone?: string | null) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return value;

  const timeZone = timezone || "UTC";
  try {
    const dateLabel = new Intl.DateTimeFormat("en-US", {
      month: "long",
      day: "numeric",
      year: "numeric",
      timeZone,
    }).format(date);
    const timeLabel = new Intl.DateTimeFormat("en-US", {
      hour: "2-digit",
      minute: "2-digit",
      hour12: true,
      timeZone,
    }).format(date);
    const zoneLabel = new Intl.DateTimeFormat("en-US", {
      timeZone,
      timeZoneName: "short",
    }).formatToParts(date).find((part) => part.type === "timeZoneName")?.value;

    return dateLabel + " at " + timeLabel + (zoneLabel ? " (" + zoneLabel + ")" : "");
  } catch {
    return new Intl.DateTimeFormat("en-US", {
      month: "long",
      day: "numeric",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: true,
      timeZone: "UTC",
    }).format(date) + " (UTC)";
  }
}

function senderAddress(
  storeName: string,
  senderName?: string | null,
  settings?: { resendDomainName?: unknown; resendDomainStatus?: unknown; senderEmail?: unknown },
) {
  const merchantDomain = typeof settings?.resendDomainName === "string"
    ? settings.resendDomainName.toLowerCase()
    : "";
  const merchantSender = typeof settings?.senderEmail === "string"
    ? settings.senderEmail.trim()
    : "";
  const verifiedMerchantSender = settings?.resendDomainStatus === "verified" &&
    merchantDomain &&
    /^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/.test(merchantSender) &&
    merchantSender.toLowerCase().endsWith("@" + merchantDomain)
      ? merchantSender
      : "";
  if (!verifiedMerchantSender) {
    throw new Error("Connect and verify your own sending domain before using custom reward emails.");
  }
  const address = merchantSender;

  const name = (senderName?.trim() || storeName || "Store credit")
    .replace(/[\r\n<>"]/g, "")
    .slice(0, 100);

  return name + " <" + address + ">";
}

function shopUrl(context: ShopifyNotificationContext, shop: string) {
  const candidate =
    context.data?.shop?.primaryDomain?.url ||
    (context.data?.shop?.myshopifyDomain
      ? "https://" + context.data.shop.myshopifyDomain
      : "https://" + shop);

  try {
    const parsed = new URL(candidate);
    return parsed.protocol === "https:" ? parsed.toString() : "https://" + shop;
  } catch {
    return "https://" + shop;
  }
}

async function getShopifyNotificationContext(
  admin: ShopifyAdmin,
  customerGid: string,
  accountGid: string,
  transactionGid: string,
): Promise<ShopifyNotificationContext> {
  const response = await admin.graphql(
    `#graphql
      query CreditFlowEmailContext($customerId: ID!, $accountId: ID!, $transactionQuery: String!) {
        customer(id: $customerId) {
          email
          firstName
        }
        storeCreditAccount(id: $accountId) {
          id
          balance {
            amount
            currencyCode
          }
          transactions(first: 1, query: $transactionQuery) {
            edges {
              node {
                ... on StoreCreditAccountCreditTransaction {
                  id
                  expiresAt
                  remainingAmount {
                    amount
                    currencyCode
                  }
                }
              }
            }
          }
        }
        shop {
          name
          ianaTimezone
          myshopifyDomain
          primaryDomain {
            url
          }
        }
      }
    `,
    {
      variables: {
        customerId: customerGid,
        accountId: accountGid,
        transactionQuery: "type:credit AND id:" + transactionGid.split("/").pop(),
      },
    },
  );

  const body = (await response.json()) as ShopifyNotificationContext;
  if (body.errors?.length) {
    throw new Error(
      body.errors.map((item) => item.message || "Shopify query failed").join("; "),
    );
  }
  return body;
}

async function getShopifyCustomerEmailContext(
  admin: ShopifyAdmin,
  customerGid: string,
): Promise<ShopifyCustomerEmailContext> {
  const response = await admin.graphql(`#graphql
    query CreditFlowRefundEmailContext($customerId: ID!) {
      customer(id: $customerId) { email firstName }
      shop {
        name
        ianaTimezone
        myshopifyDomain
        primaryDomain { url }
      }
    }
  `, { variables: { customerId: customerGid } });
  const body = (await response.json()) as ShopifyCustomerEmailContext;
  if (body.errors?.length) {
    throw new Error(body.errors.map((item) => item.message || "Shopify query failed").join("; "));
  }
  return body;
}

async function sendWithResend({
  apiKey,
  to,
  from,
  replyTo,
  subject,
  html,
  text,
  idempotencyKey,
  notificationId,
}: {
  apiKey: string;
  to: string;
  from: string;
  replyTo?: string | null;
  subject: string;
  html: string;
  text: string;
  idempotencyKey: string;
  notificationId?: string;
}) {
  if (!apiKey) throw emailDeliveryError("This merchant's Resend sending credential is not configured.", false);

  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: "Bearer " + apiKey,
      "Content-Type": "application/json",
      "Idempotency-Key": idempotencyKey.slice(0, 256),
      "User-Agent": "CreditFlow/1.0",
    },
    body: JSON.stringify({
      from,
      to: [to],
      subject,
      html,
      text,
      ...(replyTo ? { reply_to: replyTo } : {}),
      ...(notificationId ? {
        tags: [{ name: "pikmora_notification_id", value: notificationId }],
      } : {}),
    }),
    signal: AbortSignal.timeout(10_000),
  });

  const payload = await response.json().catch(() => ({})) as {
    id?: string;
    message?: string;
    error?: { message?: string };
  };

  if (!response.ok || !payload.id) {
    const providerMessage = payload.error?.message || payload.message ||
      "Email provider rejected the message (HTTP " + response.status + ").";
    const invalidIdempotentRequest = response.status === 409 &&
      /invalid_idempotent_request/i.test(providerMessage);
    const retryable = response.ok || (!invalidIdempotentRequest &&
      (response.status === 408 || response.status === 409 ||
       response.status === 429 || response.status >= 500));
    throw emailDeliveryError(providerMessage, retryable);
  }

  return payload.id;
}

export async function sendCreditEmailPreview({
  shop,
  shopName,
  currencyCode,
  storeTimezone,
  settings,
  recipient,
  type,
  submissionId,
}: {
  shop: string;
  shopName: string;
  currencyCode: string;
  storeTimezone?: string | null;
  settings: Record<string, unknown>;
  recipient: string;
  type: "issued" | "expiring" | "reversed";
  submissionId: string;
}) {
  const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
  const email = renderCreditEmail({
    type,
    settings,
    data: {
      shopName,
      customerFirstName: "Alex",
      creditAmount: formatMoney("25", currencyCode),
      storeCreditBalance: formatMoney("125", currencyCode),
      remainingAmount: formatMoney("25", currencyCode),
      expiryDate: formatExpiryDate(expiresAt.toISOString(), storeTimezone),
      reversedAmount: formatMoney("5", currencyCode),
      refundReference: "#1001",
      shopUrl: "https://" + shop,
      rewardReason: "your example order #1001",
    },
  });
  const providerMessageId = await sendWithResend({
    apiKey: getMerchantResendSendingApiKey(shop, settings),
    to: recipient,
    from: senderAddress(shopName, typeof settings.senderName === "string" ? settings.senderName : null, settings),
    replyTo: settings.replyToEmailVerifiedAt instanceof Date && typeof settings.replyToEmail === "string" ? settings.replyToEmail : null,
    subject: email.subject,
    html: email.html,
    text: email.text,
    idempotencyKey: "creditflow-email-preview:" + shop + ":" + submissionId,
  });
  return { providerMessageId };
}

export async function sendReplyToVerificationEmail({
  shop,
  shopName,
  settings,
  recipient,
  code,
  challengeId,
}: {
  shop: string;
  shopName: string;
  settings: Record<string, unknown>;
  recipient: string;
  code: string;
  challengeId: string;
}) {
  const subject = "Confirm your customer reply inbox";
  const text = [
    "Use this verification code to confirm that you control the inbox for customer replies:",
    code,
    "This code expires in 15 minutes. If you did not request it, you can ignore this email.",
  ].join("\\n\\n");
  const html = `<div style="font-family:Arial,sans-serif;max-width:520px;margin:0 auto;padding:32px;color:#202124">
    <h2 style="font-size:22px;margin:0 0 16px">Confirm your reply inbox</h2>
    <p style="font-size:15px;line-height:1.6">Use this code in Pikmora Perks to confirm that you control this email address.</p>
    <p style="font-size:32px;font-weight:700;letter-spacing:8px;margin:24px 0">${code}</p>
    <p style="font-size:13px;color:#666;line-height:1.6">This code expires in 15 minutes. If you did not request it, ignore this message.</p>
  </div>`;
  const providerMessageId = await sendWithResend({
    apiKey: getMerchantResendSendingApiKey(shop, settings),
    to: recipient,
    from: senderAddress(shopName, typeof settings.senderName === "string" ? settings.senderName : null, settings),
    subject,
    html,
    text,
    idempotencyKey: "creditflow-reply-to-verification:" + shop + ":" + challengeId,
  });
  return { providerMessageId };
}

export async function queueExpiringCreditNotifications(
  db: PrismaClient,
  now = new Date(),
  excludedShops: string[] = [],
) {
  // The worker runs every five minutes. Re-scan often enough that short (1-day)
  // reminders are queued near their intended send time rather than almost a day late.
  const scanThreshold = new Date(now.getTime() - EXPIRY_SCAN_INTERVAL_MS);
  const staleScanThreshold = new Date(now.getTime() - 5 * 60 * 1000);
  const settingsRows = await db.emailNotificationSettings.findMany({
    where: {
      ...(excludedShops.length > 0 ? { shop: { notIn: excludedShops } } : {}),
      emailNotificationsEnabled: true,
      issuedEmailMode: "CREDITFLOW_CUSTOM",
      expiryReminderEnabled: true,
      OR: [
        { lastExpiryScanAt: null },
        { lastExpiryScanAt: { lte: scanThreshold } },
        { expiryScanCursor: { not: null }, expiryScanInProgress: false },
        {
          expiryScanInProgress: true,
          lastExpiryScanAt: { lte: staleScanThreshold },
        },
      ],
    },
    orderBy: { lastExpiryScanAt: "asc" },
    take: 20,
  });

  let queued = 0;
  const dayMs = 24 * 60 * 60 * 1000;

  for (const settings of settingsRows) {
    const claimed = await db.emailNotificationSettings.updateMany({
      where: {
        id: settings.id,
        lastExpiryScanAt: settings.lastExpiryScanAt,
        expiryScanCursor: settings.expiryScanCursor,
        emailNotificationsEnabled: true,
        expiryReminderEnabled: true,
        expiryScanInProgress: settings.expiryScanInProgress,
      },
      data: { lastExpiryScanAt: now, expiryScanInProgress: true },
    });
    if (claimed.count === 0) continue;

    try {
      const rawDays = Array.isArray(settings.expiryReminderDays)
        ? settings.expiryReminderDays
        : [7, 1];
      const reminderDays = [...new Set(
        rawDays
          .map(Number)
          .filter((day) => Number.isInteger(day) && day >= 1 && day <= 30),
      )].sort((a, b) => a - b);

      if (reminderDays.length === 0) {
        await db.emailNotificationSettings.updateMany({
          where: { id: settings.id, lastExpiryScanAt: now, expiryScanInProgress: true },
          data: { expiryScanInProgress: false, expiryScanCursor: null },
        });
        continue;
      }

      const maxExpiry = new Date(now.getTime() + Math.max(...reminderDays) * dayMs);
      let cursor: string | null = settings.expiryScanCursor;
      let pagesProcessed = 0;
      let completed = false;
      let ownsLease = true;
      while (pagesProcessed < MAX_EXPIRY_SCAN_PAGES_PER_RUN) {
        const grants: ExpiryScanGrant[] = await db.creditGrant.findMany({
          where: {
            shop: settings.shop,
            status: { in: ["ISSUED", "PARTIALLY_REVERSED"] },
            expiresAt: { gt: now, lte: maxExpiry },
            shopifyAccountGid: { not: null },
            shopifyTransactionGid: { not: null },
            ...(cursor ? { id: { gt: cursor } } : {}),
          },
          orderBy: { id: "asc" },
          take: EXPIRY_SCAN_PAGE_SIZE,
          select: {
            id: true,
            customerGid: true,
            amount: true,
            currencyCode: true,
            expiresAt: true,
            shopifyAccountGid: true,
            shopifyTransactionGid: true,
            ruleSnapshot: true,
          },
        });
        if (grants.length === 0) {
          completed = true;
          break;
        }

        const notifications = [];
        for (const grant of grants) {
          if (!grant.expiresAt || !grant.shopifyAccountGid || !grant.shopifyTransactionGid) continue;
          const ruleSnapshot = asRecord(grant.ruleSnapshot);
          if (ruleSnapshot.notifyCustomer !== true) continue;
          const daysRemaining = Math.max(
            1,
            Math.ceil((grant.expiresAt.getTime() - now.getTime()) / dayMs),
          );
          const reminderDay = reminderDays.find((day) => daysRemaining <= day);
          if (!reminderDay) continue;

          notifications.push({
            shop: settings.shop,
            customerGid: grant.customerGid,
            dedupeKey: "credit-expiring:" + settings.shop + ":" + grant.id + ":" + reminderDay,
            type: "CREDIT_EXPIRING" as const,
            status: "QUEUED" as const,
            templateKey: "CREDIT_EXPIRING",
            scheduledAt: now,
            metadata: {
              creditGrantId: grant.id,
              amount: String(grant.amount),
              currencyCode: grant.currencyCode,
              expiresAt: grant.expiresAt.toISOString(),
              shopifyAccountGid: grant.shopifyAccountGid,
              shopifyTransactionGid: grant.shopifyTransactionGid,
              reminderDays: reminderDay,
            },
          });
        }

        if (notifications.length > 0) {
          const result = await db.notification.createMany({
            data: notifications,
            skipDuplicates: true,
          });
          queued += result.count;
        }
        cursor = grants[grants.length - 1].id;
        pagesProcessed += 1;

        const progress = await db.emailNotificationSettings.updateMany({
          where: { id: settings.id, lastExpiryScanAt: now, expiryScanInProgress: true },
          data: { expiryScanCursor: cursor },
        });
        if (progress.count === 0) {
          ownsLease = false;
          break;
        }
        if (grants.length < EXPIRY_SCAN_PAGE_SIZE) {
          completed = true;
          break;
        }
      }

      if (!ownsLease) continue;

      await db.emailNotificationSettings.updateMany({
        where: { id: settings.id, lastExpiryScanAt: now, expiryScanInProgress: true },
        data: {
          expiryScanInProgress: false,
          expiryScanCursor: completed ? null : cursor,
        },
      });
    } catch (error) {
      await db.emailNotificationSettings.updateMany({
        where: { id: settings.id, lastExpiryScanAt: now },
        data: {
          lastExpiryScanAt: settings.lastExpiryScanAt,
          expiryScanInProgress: false,
        },
      });
      console.error("[CreditFlow] Expiry notification scan failed", {
        shop: settings.shop,
        errorName: error instanceof Error ? error.name : "UnknownError",
      });
    }
  }

  return { queued };
}

export async function processCreditEmailNotification({
  db,
  admin,
  notification,
}: {
  db: PrismaClient;
  admin: ShopifyAdmin;
  notification: NotificationLike;
}): Promise<{ status: "ACCEPTED" | "SKIPPED" | "SUPPRESSED"; providerMessageId?: string; subject?: string }> {
  const metadata = asRecord(notification.metadata);
  const isIssued = notification.type === "CREDIT_ISSUED";
  const isExpiring = notification.type === "CREDIT_EXPIRING";
  const isReversed = notification.type === "CREDIT_REVERSED";

  if (!isIssued || metadata.issuedEmailMode === "CREDITFLOW_CUSTOM") {
    const billing = await getBillingStatus(admin, notification.shop);
    if (!billing.emailEntitled) {
      const developerEmailTestAccess = await hasDeveloperEmailTestAccess(admin, notification.shop);
      if (!developerEmailTestAccess) return { status: "SKIPPED" };
    }
  }

  let settings = await db.emailNotificationSettings.findUnique({
    where: { shop: notification.shop },
  });

  // Master and per-type preferences can suppress queued items before any
  // customer lookup or provider call, including notifications queued earlier.
  if (!isEmailTypeEnabled(settings, notification.type)) {
    return { status: "SKIPPED" };
  }
  if (isIssued && metadata.issuedEmailMode !== "CREDITFLOW_CUSTOM") {
    return { status: "SKIPPED" };
  }
  if (isExpiring && (
    !settings?.expiryReminderEnabled || settings.issuedEmailMode !== "CREDITFLOW_CUSTOM"
  )) {
    return { status: "SKIPPED" };
  }
  if (isReversed && settings?.issuedEmailMode !== "CREDITFLOW_CUSTOM") {
    return { status: "SKIPPED" };
  }
  if (isExpiring) {
    const configuredDays = Array.isArray(settings?.expiryReminderDays)
      ? settings.expiryReminderDays.map(Number)
      : [];
    const queuedReminderDay = Number(metadata.reminderDays);
    if (!configuredDays.includes(queuedReminderDay)) {
      return { status: "SKIPPED" };
    }
  }

  let customerEmail: string | null | undefined;
  let customerFirstName: string | null | undefined;
  let shopName = notification.shop;
  let storeTimezone: string | null | undefined;
  let storeContext: ShopifyNotificationContext["data"] | ShopifyCustomerEmailContext["data"] | undefined;
  let currencyCode = String(metadata.currencyCode ?? "");
  let storeCreditBalance = "";
  let remainingAmount = String(metadata.amount ?? "0");
  let reversedAmount = "";
  let expiresAt = typeof metadata.expiresAt === "string" ? metadata.expiresAt : "";
  let type: "issued" | "expiring" | "reversed";

  if (isReversed) {
    const creditReversalId = String(metadata.creditReversalId ?? "");
    const refundGid = String(metadata.refundGid ?? "");
    if (!creditReversalId || !refundGid) {
      throw new Error("The reversal notification is missing its refund reference.");
    }
    const reversal = await db.creditReversal.findFirst({
      where: {
        id: creditReversalId,
        shop: notification.shop,
        refundGid,
        status: "REVERSED",
        shopifyTransactionGid: { not: null },
      },
      select: { amount: true, currencyCode: true, shopifyTransactionGid: true },
    });
    if (!reversal?.shopifyTransactionGid) return { status: "SKIPPED" };

    const context = await getShopifyCustomerEmailContext(admin, notification.customerGid);
    const customer = context.data?.customer;
    const store = context.data?.shop;
    customerEmail = customer?.email;
    customerFirstName = customer?.firstName;
    storeContext = context.data;
    shopName = store?.name || notification.shop;
    storeTimezone = store?.ianaTimezone;
    currencyCode = reversal.currencyCode;
    remainingAmount = reversal.amount.toString();
    reversedAmount = reversal.amount.toString();
    type = "reversed";
  } else {
    const accountGid = String(metadata.shopifyAccountGid ?? "");
    const transactionGid = String(metadata.shopifyTransactionGid ?? "");
    if (!accountGid || !transactionGid) {
      throw new Error("The notification is missing its Shopify credit references.");
    }

    const transactionNumericId = transactionGid.split("/").pop() ?? "";
    if (!/^\d+$/.test(transactionNumericId)) {
      throw new Error("The Shopify credit transaction reference is invalid.");
    }

    const context = await getShopifyNotificationContext(
      admin,
      notification.customerGid,
      accountGid,
      transactionGid,
    );
    const customer = context.data?.customer;
    const account = context.data?.storeCreditAccount;
    const store = context.data?.shop;
    if (!customer?.email || !account) return { status: "SKIPPED" };

    const creditTransaction = account.transactions?.edges?.[0]?.node;
    if (!creditTransaction) {
      throw new Error("The Shopify credit transaction could not be found for email verification.");
    }
    customerEmail = customer.email;
    customerFirstName = customer.firstName;
    storeContext = context.data;
    shopName = store?.name || notification.shop;
    storeTimezone = store?.ianaTimezone;
    if (account.balance?.amount && account.balance.currencyCode) {
      storeCreditBalance = formatMoney(account.balance.amount, account.balance.currencyCode);
    }
    expiresAt = creditTransaction.expiresAt ?? "";
    if (isExpiring) {
      if (!creditTransaction.remainingAmount || !creditTransaction.remainingAmount.currencyCode) {
        throw new Error("Shopify did not return the credit transaction's current remaining amount.");
      }
      currencyCode = creditTransaction.remainingAmount.currencyCode;
      remainingAmount = creditTransaction.remainingAmount.amount;
      expiresAt = creditTransaction.expiresAt ?? "";
    }
    type = isExpiring ? "expiring" : "issued";
  }

  if (!customerEmail) return { status: "SKIPPED" };
  const recipientHash = hashEmailForShop(
    notification.shop,
    customerEmail,
    process.env.SHOPIFY_API_SECRET,
  );
  if (recipientHash) {
    const suppression = await db.emailSuppression.findFirst({
      where: { shop: notification.shop, recipientHash },
      select: { id: true },
    });
    if (suppression) return { status: "SUPPRESSED" };
  }

  if (isExpiring) {
    if (!expiresAt || new Date(expiresAt).getTime() <= Date.now()) {
      return { status: "SKIPPED" };
    }
    const currentDaysRemaining = Math.max(
      1,
      Math.ceil((new Date(expiresAt).getTime() - Date.now()) / (24 * 60 * 60 * 1000)),
    );
    const configuredDays = Array.isArray(settings?.expiryReminderDays)
      ? settings.expiryReminderDays.map(Number).sort((a, b) => a - b)
      : [];
    const currentReminderDay = configuredDays.find((day) => currentDaysRemaining <= day);
    if (currentReminderDay !== Number(metadata.reminderDays)) return { status: "SKIPPED" };
    if (!(Number(remainingAmount) > 0) || !Number.isFinite(Number(remainingAmount))) {
      return { status: "SKIPPED" };
    }
  }

  const orderName = String(metadata.orderName ?? "").trim();
  const refundGid = String(metadata.refundGid ?? "");
  const refundNumericId = refundGid.split("/").pop() ?? "";
  const email = renderCreditEmail({
    type,
    settings: settings ?? {},
    data: {
      shopName,
      customerFirstName: customerFirstName ?? "",
      creditAmount: formatMoney(String(metadata.amount ?? remainingAmount), currencyCode),
      remainingAmount: formatMoney(String(remainingAmount), currencyCode),
      expiryDate: expiresAt
        ? formatExpiryDate(expiresAt, storeTimezone)
        : "",
      storeCreditBalance,
      reversedAmount: formatMoney(reversedAmount, currencyCode),
      refundReference: refundNumericId ? "#" + refundNumericId : "your recent refund",
      shopUrl: shopUrl({ data: storeContext }, notification.shop),
      rewardReason: isIssued && orderName && !/^(?:gid:\/\/|\d+$)/i.test(orderName)
        ? "order " + orderName
        : "your qualifying order",
    },
  });

  // Resend retains idempotency keys for 24 hours. Stop an uncertain retry
  // before that window expires so the worker cannot silently send a duplicate.
  if (notification.attemptCount > 1 && (
    !notification.firstAttemptAt ||
    Date.now() - notification.firstAttemptAt.getTime() >= 23 * 60 * 60 * 1000
  )) {
    throw emailDeliveryError(
      "The previous submission is uncertain and the provider idempotency window may have expired. Reconcile Resend before retrying.",
      false,
    );
  }

  if (settings?.resendDomainStatus === "verified" && settings.resendDomainId) {
    await ensureMerchantResendSendingKey(db, notification.shop, settings.resendDomainId);
    settings = await db.emailNotificationSettings.findUnique({
      where: { shop: notification.shop },
    });
  }

  const providerMessageId = await sendWithResend({
    to: customerEmail,
    from: senderAddress(shopName, settings?.senderName, settings ?? undefined),
    apiKey: getMerchantResendSendingApiKey(notification.shop, settings),
    replyTo: settings?.replyToEmailVerifiedAt instanceof Date && typeof settings.replyToEmail === "string" ? settings.replyToEmail : null,
    subject: email.subject,
    html: email.html,
    text: email.text,
    idempotencyKey: notification.dedupeKey,
    notificationId: notification.id,
  });

  return { status: "ACCEPTED", providerMessageId, subject: email.subject };
}

export function getNotificationRetryAt(attemptCount: number, now = Date.now()) {
  return new Date(now + getWebhookRetryDelayMs(attemptCount));
}

export function shouldFailNotification(attemptCount: number) {
  return attemptCount >= MAX_WEBHOOK_ATTEMPTS;
}

export function isRetryableEmailFailure(error: unknown) {
  return !(error instanceof Error) ||
    typeof (error as EmailRetryError).emailRetryable !== "boolean" ||
    (error as EmailRetryError).emailRetryable === true;
}

export function safeEmailError(error: unknown) {
  return safeMessage(error);
}

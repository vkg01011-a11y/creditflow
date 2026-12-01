import { createCipheriv, createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type { ActionFunctionArgs } from "react-router";
import type { Prisma } from "@prisma/client";

import db from "../db.server";
import { unauthenticated } from "../shopify.server";
import { loadNativeStoreCreditAnalytics } from "../services/native-store-credit-analytics.server";
import { getShopMetadata } from "../services/merchant.server";
import { MAX_WEBHOOK_ATTEMPTS, getWebhookRetryDelayMs } from "../domain/webhook-retry.mjs";
import { processFulfilledOrder } from "../services/fulfillment-reward.server";
import { getBillingStatus, reserveOrderUsageEvent, reserveUnverifiedOrderUsageEvent, deliverOrderUsageEvent } from "../services/billing.server";
import { BILLING_REVIEW_MESSAGES, classifyUsageAtOccurrence, getBillingReviewMessage } from "../domain/billing-policy.mjs";
import type { ShopifyFulfilledOrder } from "../services/fulfillment-reward.server";
import { buildAutomationExecutionKey } from "../domain/automation-execution.mjs";
import { processRefund, type NormalizedRefundPayload } from "../services/refund-reversal.server";
import {
  processCreditEmailNotification,
  queueExpiringCreditNotifications,
  getNotificationRetryAt,
  isRetryableEmailFailure,
  shouldFailNotification,
  safeEmailError,
} from "../services/email-notifications.server";
import {
  processCustomerDataRequest,
  processCustomerRedaction,
  processShopRedaction,
} from "../services/privacy.server";
import { allocateWorkerQueueLimits } from "../domain/worker-batch.mjs";
import { buildNotificationJobClaimSql, buildPrivacyJobClaimSql } from "../domain/worker-claim-sql.mjs";

type WebhookJob = {
  id: string;
  shop: string;
  topic: string;
  webhookId: string;
  payload: Prisma.JsonValue | null;
  triggeredAt: Date | null;
  receivedAt: Date;
  attemptCount: number;
};

type PrivacyJob = {
  id: string;
  shop: string;
  webhookId: string;
  type: "CUSTOMERS_DATA_REQUEST" | "CUSTOMERS_REDACT" | "SHOP_REDACT";
  payload: Prisma.JsonValue | null;
  attemptCount: number;
};

type NotificationJob = {
  id: string;
  shop: string;
  customerGid: string;
  dedupeKey: string;
  type: "CREDIT_ISSUED" | "CREDIT_EXPIRING" | "CREDIT_REVERSED";
  templateKey: string;
  metadata: Prisma.JsonValue | null;
  attemptCount: number;
  firstAttemptAt: Date | null;
};

type BillingUsageJob = {
  id: string;
  shop: string;
  orderGid: string;
  planAtOccurrence: string;
  idempotencyKey: string;
  occurredAt: Date;
  attemptCount: number;
};

type Counts = {
  billingUsageSent: number;
  billingUsageSkipped: number;
  billingUsageRetryPending: number;
  billingUsageReviewRequired: number;
  webhooksProcessed: number;
  webhooksRetryPending: number;
  webhooksReviewRequired: number;
  webhooksFailed: number;
  refundsProcessed: number;
  refundsRetryPending: number;
  refundsReviewRequired: number;
  privacyProcessed: number;
  privacyRetryPending: number;
  privacyFailed: number;
  notificationsProcessed: number;
  notificationsSkipped: number;
  notificationsRetryPending: number;
  notificationsFailed: number;
};

const MAX_BATCH_SIZE = 10;

function isAuthorized(request: Request, secret: string) {
  const supplied = Buffer.from(request.headers.get("authorization") ?? "");
  const expected = Buffer.from("Bearer " + secret);

  return (
    supplied.length === expected.length &&
    timingSafeEqual(supplied, expected)
  );
}

async function runTemporaryStagingDiagnostics() {
  if (!process.env.PIKMORA_STAGING_DIAGNOSTICS_TOKEN) return;
  const shop = "creditflow-dev-vivek.myshopify.com";

  try {
    const [sessions, rules, grants, reversals, emailSettings, notificationRows] = await Promise.all([
      db.session.findMany({
        where: { shop },
        orderBy: { expires: "desc" },
        take: 5,
        select: { isOnline: true, scope: true, expires: true },
      }),
      db.automationRule.findMany({
        where: { shop, archivedAt: null },
        orderBy: [{ priority: "asc" }, { createdAt: "desc" }],
        take: 30,
        select: {
          name: true, enabled: true, priority: true, trigger: true,
          rewardType: true, rewardBase: true, percentage: true, fixedAmount: true,
          minimumOrderValue: true, maximumReward: true, productMode: true,
          collectionMode: true, requirePrepaid: true, expiryDays: true,
          notifyCustomer: true, conditions: true,
        },
      }),
      db.creditGrant.findMany({
        where: { shop },
        orderBy: { createdAt: "desc" },
        take: 500,
        select: { status: true, shopifyAccountGid: true, issuedAt: true },
      }),
      db.creditReversal.findMany({
        where: { shop },
        orderBy: { createdAt: "desc" },
        take: 10,
        select: {
          status: true, amount: true, refundedBaseAmount: true,
          currencyCode: true, errorMessage: true, createdAt: true,
        },
      }),
      db.emailNotificationSettings.findUnique({
        where: { shop },
        select: { issuedEmailMode: true, expiryReminderEnabled: true, expiryReminderDays: true },
      }),
      db.notification.findMany({
        where: { shop },
        orderBy: { createdAt: "desc" },
        take: 500,
        select: { status: true, type: true, provider: true },
      }),
    ]);

    const { admin } = await unauthenticated.admin(shop);
    const accessResponse = await admin.graphql(`#graphql
      query PikmoraTemporaryReadOnlyDiagnostics {
        shop { name currencyCode ianaTimezone }
        currentAppInstallation { accessScopes { handle } }
      }
    `);
    const accessBody = await accessResponse.json() as {
      data?: {
        shop?: { name?: string; currencyCode?: string; ianaTimezone?: string };
        currentAppInstallation?: { accessScopes?: Array<{ handle: string }> };
      };
      errors?: Array<{ path?: Array<string | number>; extensions?: { code?: string } }>;
    };
    const grantedScopes = (accessBody.data?.currentAppInstallation?.accessScopes ?? [])
      .map((scope) => scope.handle);

    // Refresh harmless Shopify shop metadata through the existing validated
    // cache service. This populates the Merchant row and does not touch balances.
    const syncedShopMetadata = await getShopMetadata(shop, () => admin.graphql(`#graphql
      query PikmoraTemporaryShopMetadataRefresh {
        shop { name currencyCode ianaTimezone }
      }
    `));
    const merchantAfterMetadataSync = await db.merchant.findUnique({
      where: { shop },
      select: {
        status: true, shopName: true, primaryCurrencyCode: true, timezone: true,
        shopMetadataSyncedAt: true,
      },
    });

    // Only explicit staging QA mode can enable the known fixed-credit test
    // rule, and then customer notifications are forcibly disabled. Normal
    // operation always leaves this QA rule paused.
    const qaModeEnabled = process.env.PIKMORA_STAGING_QA_MODE === "enable";
    const qaRuleBefore = rules.find((rule) => rule.name === "CreditFlow QA - Fixed Credit");
    const qaRuleChangeResult = await db.automationRule.updateMany({
      where: {
        shop,
        name: "CreditFlow QA - Fixed Credit",
        archivedAt: null,
        ...(qaModeEnabled ? {} : { enabled: true }),
      },
      data: qaModeEnabled
        ? { enabled: true, notifyCustomer: false }
        : { enabled: false },
    });
    const rulesAfterQaChange = await db.automationRule.findMany({
      where: { shop, archivedAt: null },
      orderBy: [{ priority: "asc" }, { createdAt: "desc" }],
      take: 30,
      select: {
        name: true, enabled: true, priority: true, trigger: true,
        rewardType: true, rewardBase: true, percentage: true, fixedAmount: true,
        minimumOrderValue: true, maximumReward: true, productMode: true,
        collectionMode: true, requirePrepaid: true, expiryDays: true,
        notifyCustomer: true, conditions: true,
      },
    });
    const expectedScopes = [
      "read_orders", "read_all_orders", "read_customers", "read_products",
      "read_store_credit_accounts", "read_store_credit_account_transactions",
      "write_store_credit_account_transactions",
    ];
    const scopeStatus = Object.fromEntries(expectedScopes.map((scope) => [
      scope, grantedScopes.includes(scope),
    ]));

    const accountGid: string | null = grants.find((grant) =>
      grant.status === "ISSUED" && grant.shopifyAccountGid,
    )?.shopifyAccountGid ?? null;
    let accountProbe: Record<string, unknown> = {
      attempted: false, balanceRead: "NOT_TESTED", transactionRead: "NOT_TESTED",
      analyticsHistoryRead: "NOT_TESTED",
    };
    if (accountGid) {
      accountProbe = { attempted: true, balanceRead: "FAILED", transactionRead: "NOT_TESTED", analyticsHistoryRead: "NOT_TESTED" };
      const accountResponse = await admin.graphql(`#graphql
        query PikmoraTemporaryReadOnlyStoreCreditProbe($id: ID!) {
          storeCreditAccount(id: $id) { id balance { amount currencyCode } }
        }
      `, { variables: { id: accountGid } });
      const accountBody = await accountResponse.json() as {
        data?: { storeCreditAccount?: { id: string; balance?: { amount: string; currencyCode: string } } | null };
        errors?: Array<{ path?: Array<string | number>; extensions?: { code?: string } }>;
      };
      if (accountResponse.ok && !accountBody.errors?.length && accountBody.data?.storeCreditAccount?.balance) {
        accountProbe.balanceRead = "VERIFIED";
        const simpleHistoryResponse = await admin.graphql(`#graphql
          query PikmoraTemporaryReadOnlyTransactionProbe($id: ID!) {
            storeCreditAccount(id: $id) {
              transactions(first: 1) { nodes { __typename } pageInfo { hasNextPage } }
            }
          }
        `, { variables: { id: accountGid } });
        const simpleHistoryBody = await simpleHistoryResponse.json() as {
          data?: { storeCreditAccount?: { transactions?: { nodes?: unknown[] } | null } | null };
          errors?: Array<{ path?: Array<string | number>; extensions?: { code?: string } }>;
        };
        accountProbe.transactionRead = simpleHistoryResponse.ok &&
          !simpleHistoryBody.errors?.length &&
          Boolean(simpleHistoryBody.data?.storeCreditAccount?.transactions)
          ? "VERIFIED" : "FAILED";

        try {
          const detailedHistoryResponse = await admin.graphql(`#graphql
            query PikmoraTemporaryDetailedHistoryProbe($id: ID!, $first: Int!, $after: String) {
              storeCreditAccount(id: $id) {
                id
                transactions(first: $first, after: $after, sortKey: CREATED_AT, reverse: true) {
                  edges {
                    node {
                      __typename
                      amount { amount currencyCode }
                      createdAt
                      event
                      origin { __typename }
                      ... on StoreCreditAccountCreditTransaction { id }
                      ... on StoreCreditAccountDebitTransaction { id }
                      ... on StoreCreditAccountDebitRevertTransaction { id }
                    }
                  }
                  pageInfo { hasNextPage endCursor }
                }
              }
            }
          `, { variables: { id: accountGid, first: 100, after: null } });
          const detailedHistoryBody = await detailedHistoryResponse.json() as {
            data?: { storeCreditAccount?: { transactions?: { edges?: unknown[]; pageInfo?: unknown } | null } | null };
            errors?: Array<{ path?: Array<string | number>; extensions?: { code?: string } }>;
          };
          accountProbe.analyticsHistoryRead = detailedHistoryResponse.ok &&
            !detailedHistoryBody.errors?.length &&
            Boolean(detailedHistoryBody.data?.storeCreditAccount?.transactions?.pageInfo)
            ? "VERIFIED" : "FAILED";
          accountProbe.analyticsHistoryHttpStatus = detailedHistoryResponse.status;
          accountProbe.analyticsHistoryErrorCodes = (detailedHistoryBody.errors ?? [])
            .map((error) => error.extensions?.code ?? "UNKNOWN");
          accountProbe.analyticsHistoryErrorPaths = (detailedHistoryBody.errors ?? [])
            .map((error) => (error.path ?? []).map(String).join(".")).filter(Boolean);
        } catch (error) {
          accountProbe.analyticsHistoryRead = "THREW";
          accountProbe.analyticsHistoryErrorName = error instanceof Error ? error.name : typeof error;
          const rawMessage = error instanceof Error ? error.message : String(error);
          accountProbe.analyticsHistoryErrorMessage = rawMessage
            .replace(/gid:\/\/shopify\/[A-Za-z]+\/[^\s,;]+/g, "[SHOPIFY_ID]")
            .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[EMAIL]")
            .replace(/Bearer\s+[A-Za-z0-9._~-]+/gi, "Bearer [REDACTED]")
            .replace(/(?:re|whsec)_[A-Za-z0-9_-]+/g, "[SECRET]")
            .slice(0, 240);
        }
      } else {
        accountProbe.errorCodes = (accountBody.errors ?? []).map((error) => error.extensions?.code ?? "UNKNOWN");
        accountProbe.errorPaths = (accountBody.errors ?? []).map((error) => (error.path ?? []).map(String).join(".")).filter(Boolean);
        accountProbe.httpStatus = accountResponse.status;
      }
    }

    const resendStatus: Record<string, unknown> = {
      apiKeyPresent: Boolean(process.env.RESEND_API_KEY),
      endpoint: "https://creditflow-staging-web.onrender.com/webhooks/resend",
      webhook: "NOT_CHECKED",
      senderDomain: "NOT_CHECKED",
    };
    const resendApiKey = process.env.RESEND_API_KEY?.trim();
    if (resendApiKey) {
      const resendHeaders = {
        Authorization: "Bearer " + resendApiKey,
        "Content-Type": "application/json",
      };
      const requiredEvents = [
        "email.sent", "email.delivered", "email.delivery_delayed",
        "email.bounced", "email.failed", "email.suppressed", "email.complained",
      ];
      try {
        const listResponse = await fetch("https://api.resend.com/webhooks", {
          headers: { Authorization: resendHeaders.Authorization },
        });
        const listBody = await listResponse.json() as {
          data?: Array<{ id?: string; endpoint?: string; events?: string[]; signing_secret?: string }>;
          webhooks?: Array<{ id?: string; endpoint?: string; events?: string[]; signing_secret?: string }>;
        };
        const listedWebhooks = Array.isArray(listBody.data) ? listBody.data :
          Array.isArray(listBody.webhooks) ? listBody.webhooks : [];
        resendStatus.webhookListHttpStatus = listResponse.status;
        if (listResponse.ok) {
          let webhook = listedWebhooks.find((item) =>
            item.endpoint === "https://creditflow-staging-web.onrender.com/webhooks/resend",
          );
          let signingSecret = webhook?.signing_secret;
          if (webhook?.id && !signingSecret) {
            const detailResponse = await fetch("https://api.resend.com/webhooks/" + encodeURIComponent(webhook.id), {
              headers: { Authorization: resendHeaders.Authorization },
            });
            const detailBody = await detailResponse.json() as {
              data?: { id?: string; endpoint?: string; events?: string[]; signing_secret?: string };
              signing_secret?: string;
            };
            webhook = detailBody.data ?? webhook;
            signingSecret = detailBody.signing_secret ?? detailBody.data?.signing_secret;
            resendStatus.webhookDetailHttpStatus = detailResponse.status;
          }
          if (!webhook) {
            const createResponse = await fetch("https://api.resend.com/webhooks", {
              method: "POST",
              headers: resendHeaders,
              body: JSON.stringify({
                endpoint: "https://creditflow-staging-web.onrender.com/webhooks/resend",
                events: requiredEvents,
              }),
            });
            const createBody = await createResponse.json() as {
              data?: { id?: string; endpoint?: string; events?: string[]; signing_secret?: string };
              id?: string;
              endpoint?: string;
              events?: string[];
              signing_secret?: string;
            };
            webhook = createBody.data ?? createBody;
            signingSecret = createBody.signing_secret ?? createBody.data?.signing_secret;
            resendStatus.webhookCreateHttpStatus = createResponse.status;
            resendStatus.webhookCreated = createResponse.ok;
          }
          resendStatus.webhook = webhook ? {
            endpointMatches: webhook.endpoint === "https://creditflow-staging-web.onrender.com/webhooks/resend",
            events: webhook.events ?? [],
            missingRequiredEvents: requiredEvents.filter((event) => !(webhook?.events ?? []).includes(event)),
          } : "NOT_FOUND";

          if (signingSecret && !process.env.RESEND_WEBHOOK_SECRET) {
            // Encrypt the one-time secret for transfer into Render env vars.
            // The decryption key is derived from the temporary high-entropy
            // staging diagnostic token and is never written to logs or source.
            const diagnosticToken = process.env.PIKMORA_STAGING_DIAGNOSTICS_TOKEN ?? "";
            const encryptionKey = createHash("sha256").update(diagnosticToken).digest();
            const iv = randomBytes(12);
            const cipher = createCipheriv("aes-256-gcm", encryptionKey, iv);
            const ciphertext = Buffer.concat([
              cipher.update(signingSecret, "utf8"),
              cipher.final(),
            ]);
            resendStatus.signingSecretEnvelope = {
              iv: iv.toString("base64"),
              tag: cipher.getAuthTag().toString("base64"),
              ciphertext: ciphertext.toString("base64"),
            };
          } else {
            resendStatus.signingSecretEnvelope = process.env.RESEND_WEBHOOK_SECRET ? "ALREADY_CONFIGURED" :
              signingSecret ? "NOT_NEEDED" : "UNAVAILABLE";
          }
        } else {
          resendStatus.webhook = "LIST_FAILED";
        }
      } catch (error) {
        resendStatus.webhook = "API_REQUEST_FAILED";
        resendStatus.webhookErrorName = error instanceof Error ? error.name : typeof error;
      }

      const sender = process.env.CREDITFLOW_EMAIL_FROM?.trim() ?? "";
      const senderAddress = sender.match(/<([^<>]+)>/)?.[1]?.trim() ?? sender;
      const senderDomain = senderAddress.includes("@") ? senderAddress.split("@").pop()?.toLowerCase() : null;
      if (senderDomain) {
        try {
          const domainsResponse = await fetch("https://api.resend.com/domains", {
            headers: { Authorization: resendHeaders.Authorization },
          });
          const domainsBody = await domainsResponse.json() as {
            data?: Array<{ id?: string; name?: string; status?: string }>;
            domains?: Array<{ id?: string; name?: string; status?: string }>;
          };
          const domainRows = Array.isArray(domainsBody.data) ? domainsBody.data :
            Array.isArray(domainsBody.domains) ? domainsBody.domains : [];
          const matchedDomain = domainRows.find((item) => item.name?.toLowerCase() === senderDomain);
          resendStatus.senderDomainHttpStatus = domainsResponse.status;
          resendStatus.senderDomain = matchedDomain
            ? { domain: senderDomain, status: matchedDomain.status ?? "UNKNOWN" }
            : "NOT_REGISTERED";
        } catch (error) {
          resendStatus.senderDomain = "API_REQUEST_FAILED";
          resendStatus.senderDomainErrorName = error instanceof Error ? error.name : typeof error;
        }
      }
    }

    const now = new Date();
    const analytics = await loadNativeStoreCreditAnalytics({
      db, admin, shop,
      start: new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000),
      endExclusive: now,
    });

    const countBy = (rows: Array<{ status: string }>) => rows.reduce<Record<string, number>>((counts, row) => {
      counts[row.status] = (counts[row.status] ?? 0) + 1;
      return counts;
    }, {});
    const rulesSummary = rulesAfterQaChange.map((rule) => ({
      name: rule.name,
      enabled: rule.enabled,
      priority: rule.priority,
      trigger: rule.trigger,
      rewardType: rule.rewardType,
      rewardBase: rule.rewardBase,
      percentage: rule.percentage?.toString() ?? null,
      fixedAmount: rule.fixedAmount?.toString() ?? null,
      minimumOrderValue: rule.minimumOrderValue?.toString() ?? null,
      maximumReward: rule.maximumReward?.toString() ?? null,
      productMode: rule.productMode,
      collectionMode: rule.collectionMode,
      requirePrepaid: rule.requirePrepaid,
      expiryDays: rule.expiryDays,
      notifyCustomer: rule.notifyCustomer,
      conditionGroupCount: Array.isArray((rule.conditions as { groups?: unknown[] } | null)?.groups)
        ? ((rule.conditions as { groups: unknown[] }).groups.length) : 0,
    }));
    const reversalSummary = reversals.map((reversal) => {
      const message = (reversal.errorMessage ?? "").toLowerCase();
      const reasonCategory =
        message.includes("snapshot") ? "MISSING_RULE_SNAPSHOT" :
        message.includes("currency") ? "CURRENCY_MISMATCH" :
        message.includes("product id") ? "MISSING_PRODUCT_ID" :
        message.includes("subtotal") ? "MISSING_REFUND_SUBTOTAL" :
        message.includes("account") ? "ACCOUNT_REFERENCE" :
        message.includes("graphql") || message.includes("shopify") ? "SHOPIFY_API_ERROR" :
        message ? "OTHER_REVIEW_REASON" : "NO_ERROR_MESSAGE";
      return {
        status: reversal.status,
        amount: reversal.amount.toString(),
        refundedBaseAmount: reversal.refundedBaseAmount.toString(),
        currencyCode: reversal.currencyCode,
        reasonCategory,
      };
    });

    console.info("[Pikmora Perks] TEMPORARY READ-ONLY STAGING DIAGNOSTICS " + JSON.stringify({
      shop,
      merchant: merchantAfterMetadataSync ? {
        status: merchantAfterMetadataSync.status,
        metadataPresent: Boolean(
          merchantAfterMetadataSync.shopName &&
          merchantAfterMetadataSync.primaryCurrencyCode &&
          merchantAfterMetadataSync.timezone,
        ),
        metadataSynced: Boolean(merchantAfterMetadataSync.shopMetadataSyncedAt),
        metadataCurrency: syncedShopMetadata.currencyCode,
        metadataTimezonePresent: Boolean(syncedShopMetadata.timezone),
      } : null,
      sessions: sessions.map((session) => ({
        isOnline: session.isOnline,
        hasScope: Boolean(session.scope),
        scopes: (session.scope ?? "").split(",").map((scope) => scope.trim()).filter(Boolean),
        hasExpiry: Boolean(session.expires),
        expired: session.expires ? session.expires.getTime() <= Date.now() : null,
      })),
      configuredScopes: (process.env.SCOPES ?? "").split(",").map((scope) => scope.trim()).filter(Boolean),
      shopifyAdminRead: {
        httpStatus: accessResponse.status,
        scopeQueryOk: accessResponse.ok && !accessBody.errors?.length,
        graphQLErrorCodes: (accessBody.errors ?? []).map((error) => error.extensions?.code ?? "UNKNOWN"),
        graphQLErrorPaths: (accessBody.errors ?? []).map((error) => (error.path ?? []).map(String).join(".")).filter(Boolean),
        shopMetadata: accessBody.data?.shop ? {
          currencyCode: accessBody.data.shop.currencyCode,
          timezonePresent: Boolean(accessBody.data.shop.ianaTimezone),
        } : null,
        scopeStatus,
      },
      existingStoreCreditProbe: accountProbe,
      analyticsCoverage: analytics.coverage,
      rewardRules: {
        count: rulesAfterQaChange.length,
        activeCount: rulesAfterQaChange.filter((rule) => rule.enabled).length,
        pausedCount: rulesAfterQaChange.filter((rule) => !rule.enabled).length,
        qaRuleSafeguard: {
          mode: qaModeEnabled ? "CONTROLLED_TEST" : "PAUSE",
          found: Boolean(qaRuleBefore),
          wasEnabled: Boolean(qaRuleBefore?.enabled),
          changedRows: qaRuleChangeResult.count,
          enabledAfter: rulesAfterQaChange.find((rule) => rule.name === "CreditFlow QA - Fixed Credit")?.enabled ?? false,
          notifyCustomerAfter: rulesAfterQaChange.find((rule) => rule.name === "CreditFlow QA - Fixed Credit")?.notifyCustomer ?? null,
        },
        rules: rulesSummary,
      },
      financialHistory: {
        grantsRead: grants.length,
        grantsByStatus: countBy(grants),
        reversalsRead: reversals.length,
        reversalsByStatus: countBy(reversals),
        recentReversals: reversalSummary,
      },
      email: {
        mode: emailSettings?.issuedEmailMode ?? "SHOPIFY_NATIVE",
        expiryRemindersEnabled: emailSettings?.expiryReminderEnabled ?? false,
        resendApiKeyPresent: Boolean(process.env.RESEND_API_KEY),
        senderPresent: Boolean(process.env.CREDITFLOW_EMAIL_FROM),
        webhookSecretPresent: Boolean(process.env.RESEND_WEBHOOK_SECRET),
        notificationRowsRead: notificationRows.length,
        notificationsByStatus: countBy(notificationRows),
        providerCounts: notificationRows.reduce<Record<string, number>>((counts, row) => {
          const provider = row.provider ?? "UNASSIGNED";
          counts[provider] = (counts[provider] ?? 0) + 1;
          return counts;
        }, {}),
        resendApi: resendStatus,
      },
    }));
  } catch (error) {
    console.error("[Pikmora Perks] TEMPORARY READ-ONLY STAGING DIAGNOSTICS FAILED", {
      errorName: error instanceof Error ? error.name : "UnknownError",
      errorMessage: error instanceof Error ? error.message.slice(0, 400) : "Unknown error",
    });
  }
}

async function claimWebhookJobs(limit: number, workerId: string) {
  const sql = [
    'WITH picked AS (',
    '  SELECT "id"',
    '  FROM "WebhookEvent"',
    '  WHERE (',
    '    "status" = \'RECEIVED\'::"WebhookEventStatus"',
    '    AND ("nextAttemptAt" IS NULL OR "nextAttemptAt" <= NOW())',
    '  ) OR (',
    '    "status" = \'PROCESSING\'::"WebhookEventStatus"',
    '    AND ("lockedAt" IS NULL OR "lockedAt" <= NOW() - INTERVAL \'15 minutes\')',
    '  )',
    '  ORDER BY "receivedAt" ASC',
    '  LIMIT $1',
    '  FOR UPDATE SKIP LOCKED',
    ')',
    'UPDATE "WebhookEvent" AS event',
    'SET',
    '  "status" = \'PROCESSING\'::"WebhookEventStatus",',
    '  "attemptCount" = event."attemptCount" + 1,',
    '  "lockedAt" = NOW(),',
    '  "lockedBy" = $2,',
    '  "nextAttemptAt" = NULL,',
    '  "lastError" = NULL,',
    '  "updatedAt" = NOW()',
    'FROM picked',
    'WHERE event."id" = picked."id"',
    'RETURNING event."id", event."shop", event."webhookId", event."topic", event."payload", event."triggeredAt", event."receivedAt", event."attemptCount"',
  ].join("\n");

  return db.$queryRawUnsafe<WebhookJob[]>(sql, limit, workerId);
}

async function claimBillingUsageJobs(limit: number, workerId: string) {
  const sql = [
    'WITH picked AS (',
    '  SELECT "id"',
    '  FROM "BillingUsageEvent"',
    '  WHERE ("status" = \'QUEUED\'::"BillingUsageEventStatus" AND ("nextAttemptAt" IS NULL OR "nextAttemptAt" <= NOW()))',
    '     OR ("status" = \'PROCESSING\'::"BillingUsageEventStatus" AND ("lockedAt" IS NULL OR "lockedAt" <= NOW() - INTERVAL \'15 minutes\'))',
    '  ORDER BY "occurredAt" ASC',
    '  LIMIT $1',
    '  FOR UPDATE SKIP LOCKED',
    ')',
    'UPDATE "BillingUsageEvent" AS event',
    'SET "status" = \'PROCESSING\'::"BillingUsageEventStatus",',
    '    "attemptCount" = event."attemptCount" + 1,',
    '    "lockedAt" = NOW(), "lockedBy" = $2, "nextAttemptAt" = NULL, "lastError" = NULL, "updatedAt" = NOW()',
    'FROM picked WHERE event."id" = picked."id"',
    'RETURNING event."id", event."shop", event."orderGid", event."planAtOccurrence", event."idempotencyKey", event."occurredAt", event."attemptCount"',
  ].join("\n");
  return db.$queryRawUnsafe<BillingUsageJob[]>(sql, limit, workerId);
}

async function processBillingUsageJob(job: BillingUsageJob, workerId: string, counts: Counts) {
  try {
    const { admin } = await unauthenticated.admin(job.shop);
    const result = await deliverOrderUsageEvent({
      admin, shop: job.shop, orderGid: job.orderGid,
      planAtOccurrence: job.planAtOccurrence,
      idempotencyKey: job.idempotencyKey, occurredAt: job.occurredAt,
    });
    const saved = await db.billingUsageEvent.updateMany({
      where: { id: job.id, status: "PROCESSING", lockedBy: workerId },
      data: {
        status: result.status, sentAt: result.status === "SENT" ? new Date() : null,
        lockedAt: null, lockedBy: null,
        lastError: result.status === "REVIEW_REQUIRED" ? getBillingReviewMessage(result.reason) : null,
      },
    });
    if (saved.count === 0) return;
    if (result.status === "SENT") counts.billingUsageSent += 1;
    else if (result.status === "SKIPPED") counts.billingUsageSkipped += 1;
    else counts.billingUsageReviewRequired += 1;
  } catch (error) {
    const terminal = job.attemptCount >= MAX_WEBHOOK_ATTEMPTS;
    await db.billingUsageEvent.updateMany({
      where: { id: job.id, status: "PROCESSING", lockedBy: workerId },
      data: {
        status: terminal ? "REVIEW_REQUIRED" : "QUEUED",
        nextAttemptAt: terminal ? null : new Date(Date.now() + getWebhookRetryDelayMs(job.attemptCount)),
        lockedAt: null, lockedBy: null,
        lastError: terminal ? BILLING_REVIEW_MESSAGES.DELIVERY_UNCERTAIN : BILLING_REVIEW_MESSAGES.TEMPORARY_FAILURE,
      },
    });
    if (terminal) counts.billingUsageReviewRequired += 1;
    else counts.billingUsageRetryPending += 1;
    console.error("[CreditFlow] App usage event delivery failed", { billingUsageEventId: job.id, shop: job.shop, errorName: error instanceof Error ? error.name : "UnknownError" });
  }
}

async function claimPrivacyJobs(limit: number, workerId: string) {
  return db.$queryRawUnsafe<PrivacyJob[]>(
    buildPrivacyJobClaimSql(),
    limit,
    workerId,
  );
}

async function claimNotificationJobs(
  limit: number,
  workerId: string,
  excludedShops: string[],
) {
  return db.$queryRawUnsafe<NotificationJob[]>(
    buildNotificationJobClaimSql(excludedShops.length),
    limit,
    workerId,
    ...excludedShops,
  );
}

async function updateWebhookJob(
  job: WebhookJob,
  workerId: string,
  data: {
    status: "RECEIVED" | "PROCESSED" | "REVIEW_REQUIRED" | "FAILED";
    processedAt?: Date | null;
    nextAttemptAt?: Date | null;
    lastError?: string | null;
  },
) {
  return db.webhookEvent.updateMany({
    where: {
      id: job.id,
      status: "PROCESSING",
      lockedBy: workerId,
    },
    data: {
      ...data,
      lockedAt: null,
      lockedBy: null,
    },
  });
}

async function updatePrivacyJob(
  job: PrivacyJob,
  workerId: string,
  data: {
    status: "COMPLETED" | "RETRY_PENDING" | "FAILED";
    processedAt?: Date | null;
    nextAttemptAt?: Date | null;
    lastError?: string | null;
  },
) {
  return db.privacyRequest.updateMany({
    where: {
      id: job.id,
      status: "PROCESSING",
      lockedBy: workerId,
    },
    data: {
      ...data,
      lockedAt: null,
      lockedBy: null,
    },
  });
}


async function updateNotificationJob(
  job: NotificationJob,
  workerId: string,
  data: {
    status: "QUEUED" | "ACCEPTED" | "SUPPRESSED" | "SENT" | "SKIPPED" | "FAILED";
    sentAt?: Date | null;
    scheduledAt?: Date | null;
    provider?: string | null;
    providerMessageId?: string | null;
    lastError?: string | null;
  },
) {
  return db.notification.updateMany({
    where: {
      id: job.id,
      status: "PROCESSING",
      lockedBy: workerId,
    },
    data: {
      ...data,
      lockedAt: null,
      lockedBy: null,
    },
  });
}

function isConfirmedGrantStatus(status: string) {
  return ["ISSUED", "REVERSED", "PARTIALLY_REVERSED"].includes(status);
}

async function scheduleWebhookFailure(
  job: WebhookJob,
  workerId: string,
  orderGid: string,
  message: string,
  counts: Counts,
) {
  // Any reserved grant means Shopify may already have accepted the mutation.
  // Even a known rejection is surfaced for operator review; never re-issue it
  // from an automatic webhook retry.
  const grant = await db.creditGrant.findFirst({
    where: { shop: job.shop, orderGid },
    orderBy: { createdAt: "desc" },
    select: { id: true, ruleId: true, status: true },
  });

  if (grant) {
    if (grant.ruleId) {
      await db.automationExecution.updateMany({
        where: {
          executionKey: buildAutomationExecutionKey(job.shop, orderGid, grant.ruleId),
          status: { in: ["PROCESSING", "RETRY_PENDING"] },
        },
        data: isConfirmedGrantStatus(grant.status)
          ? {
              status: "ISSUED",
              reason: "REWARD_ISSUED",
              creditGrantId: grant.id,
              completedAt: new Date(),
              errorMessage: null,
            }
          : {
              status: "REVIEW_REQUIRED",
              reason: "WEBHOOK_REQUIRES_RECONCILIATION",
              creditGrantId: grant.id,
              errorMessage: message.slice(0, 1000),
              completedAt: new Date(),
            },
      });
    }
    if (isConfirmedGrantStatus(grant.status)) {
      await updateWebhookJob(job, workerId, {
        status: "PROCESSED",
        processedAt: new Date(),
        lastError: null,
      });
      counts.webhooksProcessed += 1;
    } else {
      await updateWebhookJob(job, workerId, {
        status: "REVIEW_REQUIRED",
        lastError: message.slice(0, 2000),
      });
      counts.webhooksReviewRequired += 1;
    }
    return;
  }

  const attemptsExhausted = job.attemptCount >= MAX_WEBHOOK_ATTEMPTS;
  await db.automationExecution.updateMany({
    where: { shop: job.shop, orderGid, status: { in: ["PROCESSING", "RETRY_PENDING"] } },
    data: {
      status: attemptsExhausted ? "FAILED" : "RETRY_PENDING",
      reason: attemptsExhausted ? "WEBHOOK_ATTEMPTS_EXHAUSTED" : "WEBHOOK_RETRY_SCHEDULED",
      errorMessage: message.slice(0, 1000),
      completedAt: attemptsExhausted ? new Date() : null,
    },
  });

  if (attemptsExhausted) {
    await updateWebhookJob(job, workerId, {
      status: "FAILED",
      lastError: message.slice(0, 2000),
    });
    counts.webhooksFailed += 1;
    return;
  }

  await updateWebhookJob(job, workerId, {
    // RECEIVED plus nextAttemptAt is the retry queue state. Reusing the
    // existing enum avoids adding a PostgreSQL enum value during migration.
    status: "RECEIVED",
    nextAttemptAt: new Date(
      Date.now() + getWebhookRetryDelayMs(job.attemptCount),
    ),
    lastError: message.slice(0, 2000),
  });
  counts.webhooksRetryPending += 1;
}

async function processWebhookJob(
  job: WebhookJob,
  workerId: string,
  counts: Counts,
) {
  const payload = job.payload;

  if (
    !payload ||
    typeof payload !== "object" ||
    Array.isArray(payload)
  ) {
    await updateWebhookJob(job, workerId, {
      status: "FAILED",
      lastError: "The queued webhook payload is missing or invalid.",
    });
    counts.webhooksFailed += 1;
    return;
  }

  if (job.topic === "REFUNDS_CREATE") {
    try {
      const { admin } = await unauthenticated.admin(job.shop);
      const result = await processRefund({
        db,
        admin,
        shop: job.shop,
        webhookId: job.webhookId,
        refund: payload as unknown as NormalizedRefundPayload,
      });

      if (result.status === "PROCESSED") {
        await updateWebhookJob(job, workerId, {
          status: "PROCESSED", processedAt: new Date(), lastError: null,
        });
        counts.refundsProcessed += 1;
      } else if (result.status === "REVIEW_REQUIRED" || job.attemptCount >= MAX_WEBHOOK_ATTEMPTS) {
        await updateWebhookJob(job, workerId, {
          status: "REVIEW_REQUIRED", lastError: result.reason.slice(0, 2000),
        });
        counts.refundsReviewRequired += 1;
      } else {
        await updateWebhookJob(job, workerId, {
          status: "RECEIVED",
          nextAttemptAt: new Date(Date.now() + getWebhookRetryDelayMs(job.attemptCount)),
          lastError: result.reason.slice(0, 2000),
        });
        counts.refundsRetryPending += 1;
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown refund processing error";
      await updateWebhookJob(job, workerId, {
        status: "REVIEW_REQUIRED", lastError: message.slice(0, 2000),
      });
      counts.refundsReviewRequired += 1;
      console.error("[CreditFlow] Refund reconciliation failed for event", job.id, message);
    }
    return;
  }

  if (job.topic !== "ORDERS_FULFILLED") {
    await updateWebhookJob(job, workerId, {
      status: "FAILED",
      lastError: "The worker received an unsupported webhook topic.",
    });
    counts.webhooksFailed += 1;
    return;
  }

  const order = payload as unknown as ShopifyFulfilledOrder;
  const orderGid = order.admin_graphql_api_id;

  if (!orderGid) {
    await updateWebhookJob(job, workerId, {
      status: "FAILED",
      lastError: "The queued order is missing its Shopify GraphQL ID.",
    });
    counts.webhooksFailed += 1;
    return;
  }

  let adminContext: Awaited<ReturnType<typeof unauthenticated.admin>>;
  try {
    adminContext = await unauthenticated.admin(job.shop);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Shop authentication failed";
    await scheduleWebhookFailure(job, workerId, orderGid, message, counts);
    return;
  }
  const admin = adminContext.admin;

  // Reserve billable usage independently from reward processing. If the plan
  // cannot be verified, persist a review item instead of losing the order or
  // guessing that it is billable.
  if (
    order.fulfillment_status === "fulfilled" &&
    order.customer?.admin_graphql_api_id &&
    /^[A-Z]{3}$/.test(String(order.currency ?? "").toUpperCase())
  ) {
    const usageOccurredAt = job.triggeredAt ?? job.receivedAt;
    try {
      const billing = await getBillingStatus(admin, job.shop);
      const eligibility = classifyUsageAtOccurrence({
        status: billing,
        occurredAt: usageOccurredAt,
      });
      if (eligibility.kind === "QUEUE") {
        await reserveOrderUsageEvent(db, job.shop, orderGid, eligibility.plan, usageOccurredAt);
      } else if (eligibility.kind === "REVIEW_REQUIRED") {
        await reserveUnverifiedOrderUsageEvent(db, job.shop, orderGid, usageOccurredAt, eligibility.reason);
      }
    } catch (error) {
      // Billing failures must not delay Store Credit automation. Preserve a
      // durable review record so temporary outages cannot silently lose usage.
      try {
        await reserveUnverifiedOrderUsageEvent(db, job.shop, orderGid, usageOccurredAt);
      } catch (reservationError) {
        console.warn("[CreditFlow] Order usage review reservation failed", {
          shop: job.shop,
          errorName: reservationError instanceof Error ? reservationError.name : "UnknownError",
        });
      }
      console.warn("[CreditFlow] Order usage eligibility could not be verified", {
        shop: job.shop,
        errorName: error instanceof Error ? error.name : "UnknownError",
      });
    }
  }
  const existingGrant = await db.creditGrant.findFirst({
    where: { shop: job.shop, orderGid },
    orderBy: { createdAt: "desc" },
    select: { id: true, ruleId: true, status: true },
  });

  if (existingGrant) {
    if (!isConfirmedGrantStatus(existingGrant.status) && existingGrant.ruleId) {
      await db.automationExecution.updateMany({
        where: {
          executionKey: buildAutomationExecutionKey(job.shop, orderGid, existingGrant.ruleId),
          status: { in: ["PROCESSING", "RETRY_PENDING"] },
        },
        data: {
          status: "REVIEW_REQUIRED",
          reason: "EXISTING_GRANT_REQUIRES_RECONCILIATION",
          creditGrantId: existingGrant.id,
          errorMessage: "A previous grant has no confirmed final outcome. Reconcile it before issuing another credit.",
          completedAt: new Date(),
        },
      });
    }

    if (isConfirmedGrantStatus(existingGrant.status)) {
      await updateWebhookJob(job, workerId, {
        status: "PROCESSED",
        processedAt: new Date(),
        lastError: null,
      });
      counts.webhooksProcessed += 1;
    } else {
      await updateWebhookJob(job, workerId, {
        status: "REVIEW_REQUIRED",
        lastError:
          "A previous grant has no confirmed final outcome. Reconcile it before issuing another credit.",
      });
      counts.webhooksReviewRequired += 1;
    }
    return;
  }

  try {
    // The shop value originates from Shopify's authenticated webhook,
    // not from a caller-controlled worker parameter.
    const result = await processFulfilledOrder({
      db,
      admin,
      shop: job.shop,
      order,
      evaluatedAt: job.triggeredAt ?? job.receivedAt,
    });

    if (
      result.status === "REVIEW_REQUIRED" ||
      (
        result.status === "SKIPPED" &&
        result.reason === "REWARD_ALREADY_PROCESSING"
      )
    ) {
      await updateWebhookJob(job, workerId, {
        status: "REVIEW_REQUIRED",
        lastError: result.status === "REVIEW_REQUIRED"
          ? result.reason
          : "Another worker has reserved this reward. Confirm its outcome before closing this event.",
      });
      counts.webhooksReviewRequired += 1;
    } else {
      await updateWebhookJob(job, workerId, {
        status: "PROCESSED",
        processedAt: new Date(),
        lastError: null,
      });
      counts.webhooksProcessed += 1;
    }
  } catch (error) {
    const message = error instanceof Error
      ? error.message
      : "Unknown fulfillment processing error";

    await scheduleWebhookFailure(
      job,
      workerId,
      orderGid,
      message,
      counts,
    );

    console.error(
      "[CreditFlow] Fulfillment worker failed for event",
      job.id,
      message,
    );
  }
}

async function processNotificationJob(
  job: NotificationJob,
  workerId: string,
  counts: Counts,
) {
  try {
    const { admin } = await unauthenticated.admin(job.shop);
    const result = await processCreditEmailNotification({
      db,
      admin,
      notification: job,
    });

    if (result.status === "SKIPPED") {
      await updateNotificationJob(job, workerId, {
        status: "SKIPPED",
        provider: null,
        providerMessageId: null,
        lastError: null,
      });
      counts.notificationsSkipped += 1;
      return;
    }

    if (result.status === "SUPPRESSED") {
      await updateNotificationJob(job, workerId, {
        status: "SUPPRESSED",
        provider: null,
        providerMessageId: null,
        lastError: "Recipient is on this shop's privacy-preserving suppression list.",
      });
      counts.notificationsSkipped += 1;
      return;
    }

    await updateNotificationJob(job, workerId, {
      status: "ACCEPTED",
      sentAt: new Date(),
      provider: "resend",
      providerMessageId: result.providerMessageId ?? null,
      lastError: null,
    });
    counts.notificationsProcessed += 1;
  } catch (error) {
    const message = safeEmailError(error);

    if (!isRetryableEmailFailure(error) || shouldFailNotification(job.attemptCount)) {
      await updateNotificationJob(job, workerId, {
        status: "FAILED",
        lastError: message,
      });
      counts.notificationsFailed += 1;
    } else {
      await updateNotificationJob(job, workerId, {
        status: "QUEUED",
        scheduledAt: getNotificationRetryAt(job.attemptCount),
        lastError: message,
      });
      counts.notificationsRetryPending += 1;
    }

    console.error("[CreditFlow] Customer email delivery failed", {
      notificationId: job.id,
      shop: job.shop,
      type: job.type,
      attempt: job.attemptCount,
      errorName: error instanceof Error ? error.name : "UnknownError",
    });
  }
}

async function processPrivacyJob(
  job: PrivacyJob,
  workerId: string,
  counts: Counts,
) {
  try {
    if (job.type === "CUSTOMERS_DATA_REQUEST") {
      await processCustomerDataRequest({
        id: job.id,
        shop: job.shop,
        workerId,
        payload: job.payload,
      });
    } else if (job.type === "CUSTOMERS_REDACT") {
      if (!job.payload) {
        throw new Error("Customer redaction payload is missing.");
      }

      await processCustomerRedaction({
        shop: job.shop,
        webhookId: job.webhookId,
        payload: job.payload,
      });
    } else if (job.type === "SHOP_REDACT") {
      await processShopRedaction(job.shop);
    } else {
      throw new Error("Unsupported privacy request type.");
    }

    // Customer redaction updates its queue row in the same transaction;
    // shop redaction deletes its row with the rest of the shop data.
    await updatePrivacyJob(job, workerId, {
      status: "COMPLETED",
      processedAt: new Date(),
      lastError: null,
    });
    counts.privacyProcessed += 1;
  } catch (error) {
    const message = error instanceof Error
      ? error.message
      : "Unknown privacy request processing error";

    if (job.attemptCount >= MAX_WEBHOOK_ATTEMPTS) {
      await updatePrivacyJob(job, workerId, {
        status: "FAILED",
        lastError: message.slice(0, 2000),
      });
      counts.privacyFailed += 1;
    } else {
      await updatePrivacyJob(job, workerId, {
        status: "RETRY_PENDING",
        nextAttemptAt: new Date(
          Date.now() + getWebhookRetryDelayMs(job.attemptCount),
        ),
        lastError: message.slice(0, 2000),
      });
      counts.privacyRetryPending += 1;
    }

    console.error(
      "[CreditFlow] Privacy worker failed for request",
      job.id,
      message,
    );
  }
}

export const action = async ({ request }: ActionFunctionArgs) => {
  if (request.method !== "POST") {
    return new Response("Method not allowed.", { status: 405 });
  }

  const secret = process.env.CREDITFLOW_WORKER_SECRET;
  if (!secret || secret.length < 32) {
    console.error(
      "[CreditFlow] CREDITFLOW_WORKER_SECRET is missing or too short.",
    );
    return Response.json(
      { error: "Worker endpoint is not configured." },
      { status: 503 },
    );
  }

  if (!isAuthorized(request, secret)) {
    return Response.json({ error: "Unauthorized." }, { status: 401 });
  }

  // Temporary, opt-in, read-only staging verification. Remove this block and
  // its environment toggle as soon as one sanitized result has been captured.
  await runTemporaryStagingDiagnostics();

  const requestedLimit = Number(
    new URL(request.url).searchParams.get("limit") ?? "5",
  );
  const limit = Number.isInteger(requestedLimit)
    ? Math.min(MAX_BATCH_SIZE, Math.max(1, requestedLimit))
    : 5;
  const queueLimits = allocateWorkerQueueLimits(limit);

  const workerId = randomUUID();
  await db.workerRun.create({ data: { id: workerId } });

  try {
    // First inspect privacy redactions across the full queue, not only the
    // current worker batch. Shop deletion blocks all work; customer deletion
    // conservatively pauses customer email delivery for that shop.
    const [pendingShopRedactions, pendingCustomerRedactions] = await Promise.all([
      db.privacyRequest.findMany({
        where: {
          type: "SHOP_REDACT",
          status: { in: ["RECEIVED", "PROCESSING", "RETRY_PENDING", "FAILED", "REVIEW_REQUIRED"] },
        },
        select: { shop: true },
        distinct: ["shop"],
      }),
      db.privacyRequest.findMany({
        where: {
          type: "CUSTOMERS_REDACT",
          status: { in: ["RECEIVED", "PROCESSING", "RETRY_PENDING", "FAILED", "REVIEW_REQUIRED"] },
        },
        select: { shop: true },
        distinct: ["shop"],
      }),
    ]);

    const [webhookJobs, privacyJobs, billingUsageJobs] = await Promise.all([
      claimWebhookJobs(queueLimits.webhooks, workerId),
      claimPrivacyJobs(queueLimits.privacy, workerId),
      claimBillingUsageJobs(queueLimits.billingUsage, workerId),
    ]);

    // Include privacy jobs claimed in this cycle, closing the race where a
    // redaction arrived after the initial pending-request scan.
    const shopsBeingRedacted = new Set([
      ...pendingShopRedactions.map((item) => item.shop),
      ...privacyJobs.filter((job) => job.type === "SHOP_REDACT").map((job) => job.shop),
    ]);
    const shopsWithCustomerRedactions = new Set([
      ...pendingCustomerRedactions.map((item) => item.shop),
      ...privacyJobs.filter((job) => job.type === "CUSTOMERS_REDACT").map((job) => job.shop),
    ]);
    const shopsWithPrivacyWork = [
      ...new Set([...shopsBeingRedacted, ...shopsWithCustomerRedactions]),
    ];

    try {
      await queueExpiringCreditNotifications(
        db,
        new Date(),
        shopsWithPrivacyWork,
      );
    } catch (scanError) {
      console.error("[CreditFlow] Expiry email scheduling failed", {
        errorName: scanError instanceof Error ? scanError.name : "UnknownError",
      });
    }

    // Claim email jobs only after this cycle's privacy work is known.
    const notificationJobs = await claimNotificationJobs(
      queueLimits.notifications,
      workerId,
      shopsWithPrivacyWork,
    );

    const counts: Counts = {
    billingUsageSent: 0,
    billingUsageSkipped: 0,
    billingUsageRetryPending: 0,
    billingUsageReviewRequired: 0,
    webhooksProcessed: 0,
    webhooksRetryPending: 0,
    webhooksReviewRequired: 0,
    webhooksFailed: 0,
    refundsProcessed: 0,
    refundsRetryPending: 0,
    refundsReviewRequired: 0,
    privacyProcessed: 0,
    privacyRetryPending: 0,
    privacyFailed: 0,
    notificationsProcessed: 0,
    notificationsSkipped: 0,
    notificationsRetryPending: 0,
    notificationsFailed: 0,
  };

  const shopRedactionJobs = privacyJobs.filter(
    (job) => job.type === "SHOP_REDACT",
  );
  const otherPrivacyJobs = privacyJobs.filter(
    (job) => job.type !== "SHOP_REDACT",
  );

  for (const job of shopRedactionJobs) {
    await processPrivacyJob(job, workerId, counts);
  }

  for (const job of otherPrivacyJobs) {
    if (!shopsBeingRedacted.has(job.shop)) {
      await processPrivacyJob(job, workerId, counts);
    }
  }

  for (const job of webhookJobs) {
    if (!shopsBeingRedacted.has(job.shop)) {
      await processWebhookJob(job, workerId, counts);
    }
  }

  for (const job of notificationJobs) {
    if (!shopsWithPrivacyWork.includes(job.shop)) {
      await processNotificationJob(job, workerId, counts);
    }
  }

  for (const job of billingUsageJobs) {
    if (!shopsBeingRedacted.has(job.shop)) {
      await processBillingUsageJob(job, workerId, counts);
    } else {
      await db.billingUsageEvent.updateMany({
        where: { id: job.id, status: "PROCESSING", lockedBy: workerId },
        data: { status: "SKIPPED", lockedAt: null, lockedBy: null, lastError: "Shop redaction is pending; usage reporting was suppressed." },
      });
      counts.billingUsageSkipped += 1;
    }
  }

    await db.workerRun.update({
      where: { id: workerId },
      data: {
        status: "COMPLETED",
        completedAt: new Date(),
      },
    });

    // Keep platform-level heartbeat records for 14 days only.
    try {
      await db.workerRun.deleteMany({
        where: {
          startedAt: { lt: new Date(Date.now() - 14 * 24 * 60 * 60 * 1000) },
        },
      });
    } catch (cleanupError) {
      console.warn(
        "[CreditFlow] Worker heartbeat retention cleanup skipped",
        cleanupError instanceof Error ? cleanupError.name : "UnknownError",
      );
    }

    return Response.json({
      success: true,
      workerId,
      claimed: webhookJobs.length + privacyJobs.length + notificationJobs.length + billingUsageJobs.length,
      ...counts,
    });
  } catch (error) {
    try {
      await db.workerRun.updateMany({
        where: { id: workerId, status: "RUNNING" },
        data: {
          status: "FAILED",
          completedAt: new Date(),
        },
      });
    } catch {
      // The heartbeat itself may be unavailable during a database outage.
    }

    console.error("[CreditFlow] Worker invocation failed", {
      workerId,
      errorName: error instanceof Error ? error.name : "UnknownError",
    });

    return Response.json(
      { success: false, error: "Worker execution failed." },
      { status: 500 },
    );
  }
};

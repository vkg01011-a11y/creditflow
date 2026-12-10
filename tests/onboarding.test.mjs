import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import {
  getOnboardingReadiness,
  getScopeStatuses,
  getStoreCreditProbeStatuses,
  mergeCompletedSteps,
  normalizeCompletedSteps,
  REQUIRED_ONBOARDING_SCOPES,
} from "../app/domain/onboarding.mjs";
import { saveOnboardingProgress, verifyOnboardingAccess } from "../app/services/onboarding.server.mjs";

const shop = "onboarding-test.myshopify.com";
const allScopes = [...REQUIRED_ONBOARDING_SCOPES];

function response(body, ok = true) {
  return { ok, json: async () => body };
}

function createAdmin(responses) {
  const calls = [];
  return {
    calls,
    async graphql(query, options) {
      calls.push({ query, options });
      const next = responses.shift();
      if (next instanceof Error) throw next;
      return next;
    },
  };
}

function createDatabase(accountGid = null) {
  const lookups = [];
  return {
    lookups,
    creditGrant: {
      async findFirst(args) {
        lookups.push(args);
        return accountGid ? { shopifyAccountGid: accountGid } : null;
      },
    },
  };
}

function installation(scopes = allScopes) {
  return response({
    data: {
      shop: { id: "gid://shopify/Shop/1", name: "Setup test", currencyCode: "USD", ianaTimezone: "America/New_York" },
      currentAppInstallation: { accessScopes: scopes.map((handle) => ({ handle })) },
    },
  });
}

test("new and returning merchants get an accurate, non-blocking setup checklist", () => {
  const fresh = getOnboardingReadiness({
    connectionVerified: true,
    scopesVerified: true,
    configuredScopes: allScopes,
    grantedScopes: allScopes,
    emailMode: "SHOPIFY_NATIVE",
    emailProviderConfigured: false,
    rewardRuleCount: 0,
    activeRewardCount: 0,
    completedSteps: [],
    completedAt: null,
  });
  assert.equal(fresh.canComplete, false);
  assert.equal(fresh.progressCount, 2);
  assert.equal(fresh.automationStatus, "NOT_CREATED");

  const returning = getOnboardingReadiness({
    connectionVerified: true,
    scopesVerified: true,
    configuredScopes: allScopes,
    grantedScopes: allScopes,
    emailMode: "SHOPIFY_NATIVE",
    emailProviderConfigured: false,
    rewardRuleCount: 2,
    activeRewardCount: 1,
    completedSteps: ["permissions", "notifications", "automation", "review"],
    completedAt: new Date("2026-11-01T00:00:00.000Z"),
  });
  assert.equal(returning.completed, true);
  assert.equal(returning.progressCount, 4);
  assert.deepEqual(returning.previousCompletedSteps, ["permissions", "notifications", "automation", "review"]);
});

test("partial progress is retained and shop completion data stays opaque to business state", () => {
  const partial = getOnboardingReadiness({
    connectionVerified: true,
    scopesVerified: true,
    configuredScopes: allScopes,
    grantedScopes: allScopes,
    emailMode: "CREDITFLOW_CUSTOM",
    emailProviderConfigured: false,
    rewardRuleCount: 0,
    activeRewardCount: 0,
    completedSteps: ["permissions", "unknown", "permissions"],
    completedAt: null,
  });
  assert.deepEqual(normalizeCompletedSteps(["permissions", "unknown", "permissions"]), ["permissions"]);
  assert.deepEqual(mergeCompletedSteps(["permissions"], partial), ["permissions"]);
  assert.equal(partial.notificationsReady, false);
  assert.equal(partial.automationReady, false);
});

test("declared scopes never count as granted until Shopify's scope response is verified", () => {
  const statuses = getScopeStatuses({
    configuredScopes: allScopes,
    grantedScopes: allScopes,
    scopesVerified: false,
  });
  assert.ok(statuses.every((scope) => scope.status === "UNVERIFIED"));
  assert.deepEqual(getStoreCreditProbeStatuses({
    grantedScopes: [],
    scopesVerified: false,
    accountId: null,
    accountProbe: null,
    transactionProbe: null,
  }), { accountStatus: "UNVERIFIED", transactionStatus: "UNVERIFIED" });

  const missing = getScopeStatuses({
    configuredScopes: allScopes,
    grantedScopes: allScopes.filter((scope) => scope !== "read_all_orders"),
    scopesVerified: true,
  });
  assert.equal(missing.find((scope) => scope.handle === "read_all_orders").status, "MISSING");
});

test("Store Credit probe does not claim data access when no native account is discoverable", () => {
  const statuses = getStoreCreditProbeStatuses({
    grantedScopes: allScopes,
    accountId: null,
    accountProbe: null,
    transactionProbe: null,
  });
  assert.deepEqual(statuses, { accountStatus: "NOT_YET_TESTED", transactionStatus: "NOT_YET_TESTED" });

  const lookupFailure = getStoreCreditProbeStatuses({
    grantedScopes: allScopes,
    accountId: null,
    accountLookupFailed: true,
    accountProbe: null,
    transactionProbe: null,
  });
  assert.deepEqual(lookupFailure, { accountStatus: "FAILED", transactionStatus: "FAILED" });
});

test("Shopify connection and granted scopes are verified using read-only Admin API response", async () => {
  const admin = createAdmin([installation()]);
  const database = createDatabase();
  const report = await verifyOnboardingAccess(admin, shop, database);

  assert.equal(report.connectionVerified, true);
  assert.equal(report.storeConfigVerified, true);
  assert.equal(report.storeName, "Setup test");
  assert.equal(report.scopesVerified, true);
  assert.deepEqual(report.grantedScopes, allScopes);
  assert.equal(report.accountIdKnown, false);
  assert.equal(admin.calls.length, 1);
  assert.match(admin.calls[0].query, /currentAppInstallation/);
  assert.match(admin.calls[0].query, /accessScopes/);
  assert.doesNotMatch(admin.calls[0].query, /mutation/i);
  assert.equal(database.lookups[0].where.shop, shop);
});

test("Shopify API failure never produces a green connection or permission result", async () => {
  const admin = createAdmin([response({ errors: [{ message: "scope request rejected" }] })]);
  const report = await verifyOnboardingAccess(admin, shop, createDatabase());
  assert.equal(report.connectionVerified, false);
  assert.equal(report.scopesVerified, false);
  assert.deepEqual(report.grantedScopes, []);
});

test("incomplete Shopify store metadata is shown as unverified and blocks completion", async () => {
  const admin = createAdmin([response({
    data: {
      shop: { id: "gid://shopify/Shop/1", name: "Setup test", currencyCode: "USD", ianaTimezone: "Invalid/Timezone" },
      currentAppInstallation: { accessScopes: allScopes.map((handle) => ({ handle })) },
    },
  })]);
  const report = await verifyOnboardingAccess(admin, shop, createDatabase());
  assert.equal(report.connectionVerified, true);
  assert.equal(report.storeConfigVerified, false);
  const readiness = getOnboardingReadiness({
    connectionVerified: report.connectionVerified,
    storeConfigVerified: report.storeConfigVerified,
    scopesVerified: report.scopesVerified,
    configuredScopes: allScopes,
    grantedScopes: report.grantedScopes,
    emailMode: "SHOPIFY_NATIVE",
    emailProviderConfigured: false,
    rewardRuleCount: 1,
    activeRewardCount: 0,
    completedSteps: [],
    completedAt: null,
  });
  assert.equal(readiness.permissionsReady, false);
  assert.equal(readiness.canComplete, false);
});

test("missing required Store Credit scope stops before account probes", async () => {
  const scopes = allScopes.filter((scope) => scope !== "read_store_credit_accounts");
  const admin = createAdmin([installation(scopes)]);
  const database = createDatabase("gid://shopify/StoreCreditAccount/123");
  const report = await verifyOnboardingAccess(admin, shop, database);
  assert.equal(report.scopesVerified, true);
  assert.equal(report.accountIdKnown, false);
  assert.equal(admin.calls.length, 1);
  assert.deepEqual(database.lookups, []);
});

test("existing Shopify account and transaction access are probed independently without mutations", async () => {
  const admin = createAdmin([
    installation(),
    response({ data: { storeCreditAccount: { id: "gid://shopify/StoreCreditAccount/123" } } }),
    response({ data: { storeCreditAccount: { transactions: { nodes: [] } } } }),
  ]);
  const database = createDatabase("gid://shopify/StoreCreditAccount/123");
  const report = await verifyOnboardingAccess(admin, shop, database);

  assert.equal(report.accountProbe, "VERIFIED");
  assert.equal(report.transactionProbe, "VERIFIED");
  assert.equal(admin.calls.length, 3);
  assert.ok(admin.calls.every(({ query }) => !/mutation/i.test(query)));
  assert.match(admin.calls[1].query, /storeCreditAccount/);
  assert.match(admin.calls[2].query, /transactions\(first: 1\)/);
  assert.equal(admin.calls[1].options.variables.id, "gid://shopify/StoreCreditAccount/123");
});

test("failed account and transaction API responses remain warnings, never verified", async () => {
  const accountAdmin = createAdmin([
    installation(),
    response({ errors: [{ message: "account read denied" }] }),
  ]);
  const accountReport = await verifyOnboardingAccess(accountAdmin, shop, createDatabase("gid://shopify/StoreCreditAccount/123"));
  assert.equal(accountReport.accountProbe, "FAILED");
  assert.equal(accountReport.transactionProbe, null);

  const transactionAdmin = createAdmin([
    installation(),
    response({ data: { storeCreditAccount: { id: "gid://shopify/StoreCreditAccount/123" } } }),
    response({ errors: [{ message: "transactions read denied" }] }),
  ]);
  const transactionReport = await verifyOnboardingAccess(transactionAdmin, shop, createDatabase("gid://shopify/StoreCreditAccount/123"));
  assert.equal(transactionReport.accountProbe, "VERIFIED");
  assert.equal(transactionReport.transactionProbe, "FAILED");
});

test("partial onboarding saves persist across sessions and remain isolated by shop", async () => {
  const merchants = new Map([
    [shop, { shop, onboardingCompletedSteps: [], onboardingCompletedAt: null }],
    ["other.myshopify.com", { shop: "other.myshopify.com", onboardingCompletedSteps: [], onboardingCompletedAt: null }],
  ]);
  const database = {
    merchant: {
      async update({ where, data }) {
        const existing = merchants.get(where.shop);
        assert.ok(existing, "update must target an existing merchant");
        const updated = { ...existing, ...data };
        merchants.set(where.shop, updated);
        return {
          onboardingCompletedSteps: updated.onboardingCompletedSteps,
          onboardingCompletedAt: updated.onboardingCompletedAt,
        };
      },
    },
  };
  const readiness = {
    permissionsReady: true,
    notificationsReady: true,
    automationReady: false,
    canComplete: false,
  };
  const firstSession = await saveOnboardingProgress(database, shop, merchants.get(shop), readiness);
  const nextSession = await saveOnboardingProgress(database, shop, merchants.get(shop), readiness);
  assert.deepEqual(firstSession.onboardingCompletedSteps, ["permissions", "notifications"]);
  assert.deepEqual(nextSession.onboardingCompletedSteps, ["permissions", "notifications"]);
  assert.deepEqual(merchants.get("other.myshopify.com").onboardingCompletedSteps, []);
  assert.equal(nextSession.onboardingCompletedAt, null);
});

test("final onboarding review is persisted only when server readiness permits it", async () => {
  let stored;
  const database = {
    merchant: {
      async update({ where, data }) {
        stored = { where, data };
        return {
          onboardingCompletedSteps: data.onboardingCompletedSteps,
          onboardingCompletedAt: data.onboardingCompletedAt ?? null,
        };
      },
    },
  };
  const merchant = { onboardingCompletedSteps: [], onboardingCompletedAt: null };
  const blocked = { permissionsReady: false, notificationsReady: true, automationReady: true, canComplete: false };
  const notCompleted = await saveOnboardingProgress(database, shop, merchant, blocked, { complete: true });
  assert.equal(notCompleted.onboardingCompletedAt, null);
  assert.deepEqual(notCompleted.onboardingCompletedSteps, ["notifications", "automation"]);
  assert.equal("onboardingCompletedAt" in stored.data, false);

  const ready = { ...blocked, permissionsReady: true, canComplete: true };
  const completed = await saveOnboardingProgress(database, shop, merchant, ready, { complete: true });
  assert.deepEqual(completed.onboardingCompletedSteps, ["permissions", "notifications", "automation", "review"]);
  assert.ok(completed.onboardingCompletedAt instanceof Date);
  assert.equal(stored.where.shop, shop);
});

test("a paused first reward counts as configured without activating or issuing credit", () => {
  const readiness = getOnboardingReadiness({
    connectionVerified: true,
    scopesVerified: true,
    configuredScopes: allScopes,
    grantedScopes: allScopes,
    emailMode: "SHOPIFY_NATIVE",
    emailProviderConfigured: false,
    rewardRuleCount: 1,
    activeRewardCount: 0,
    completedSteps: [],
    completedAt: null,
  });
  assert.equal(readiness.automationReady, true);
  assert.equal(readiness.automationStatus, "PAUSED");
  assert.equal(readiness.canComplete, true);
  assert.deepEqual(mergeCompletedSteps([], readiness, { complete: true }), ["permissions", "notifications", "automation", "review"]);
});

test("onboarding uses keyboard, screen-reader, and responsive layout affordances", async () => {
  const [route, css] = await Promise.all([
    readFile(new URL("../app/routes/app.setup.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/styles/store-setup.css", import.meta.url), "utf8"),
  ]);
  assert.match(route, /aria-labelledby="pp-store-setup-title"/);
  assert.match(route, /role="progressbar"/);
  assert.match(route, /role="status"/);
  assert.match(route, /role="alert"/);
  assert.match(route, /<label className="pp-store-confirm">/);
  assert.match(route, /Final onboarding review/);
  assert.match(route, /getStorefrontWidgetStatus/);
  assert.match(css, /:focus-visible/);
  assert.match(css, /@media \(max-width: 880px\)/);
  assert.match(css, /@media \(max-width: 560px\)/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)/);
  assert.match(css, /width: min\(100%, 1240px\)/);
  assert.match(css, /\.pp-store-progress-ring/);
  assert.match(css, /@media \(max-width: 720px\)/);
});

test("onboarding persistence and Shopify verification never invoke reward mutations", async () => {
  const route = await readFile(new URL("../app/routes/app.setup.tsx", import.meta.url), "utf8");
  const service = await readFile(new URL("../app/services/onboarding.server.mjs", import.meta.url), "utf8");
  assert.match(route, /saveOnboardingProgress\(/);
  assert.doesNotMatch(route, /automationRule\.(create|update|updateMany)/);
  assert.doesNotMatch(route, /fulfillment-reward\.server|storeCreditAccount(Credit|Debit)/i);
  assert.doesNotMatch(service, /\bmutation\s+[A-Za-z_]/i);
});

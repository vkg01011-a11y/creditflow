import test, { after } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { encryptResendApiKey } from "../app/domain/resend-api-credential.mjs";

const cacheDirectory = path.resolve("node_modules/.cache/creditflow-tests");
await mkdir(cacheDirectory, { recursive: true });
const serviceBundle = path.join(cacheDirectory, `email-notifications-${process.pid}.mjs`);
await build({
  entryPoints: [path.resolve("app/services/email-notifications.server.ts")],
  outfile: serviceBundle,
  bundle: true,
  platform: "node",
  format: "esm",
  packages: "external",
});
const {
  formatMoney,
  getNotificationRetryAt,
  isRetryableEmailFailure,
  processCreditEmailNotification,
  sendCreditEmailPreview,
  shouldFailNotification,
} = await import(pathToFileURL(serviceBundle).href);

const testEncryptionKey = Buffer.alloc(32, 7).toString("base64");
const testMerchantApiKey = "re_fixture_scoped_key_123456789";
const testEncryptedCredential = encryptResendApiKey(
  testMerchantApiKey,
  "email-fixture.myshopify.com",
  "domain_test123",
  testEncryptionKey,
);

const environmentKeys = [
  "SHOPIFY_PARTNER_ID", "SHOPIFY_PARTNER_API_ACCESS_TOKEN", "SHOPIFY_APP_GID",
  "SHOPIFY_API_KEY", "SHOPIFY_API_SECRET", "RESEND_API_KEY", "RESEND_CREDENTIAL_ENCRYPTION_KEY", "CREDITFLOW_EMAIL_FROM",
];

function makeNotification(overrides = {}) {
  return {
    id: "notification-1",
    shop: "email-fixture.myshopify.com",
    customerGid: "gid://shopify/Customer/42",
    dedupeKey: "credit-issued:email-fixture.myshopify.com:grant-1",
    type: "CREDIT_ISSUED",
    templateKey: "CREDIT_ISSUED",
    attemptCount: 0,
    metadata: {
      issuedEmailMode: "CREDITFLOW_CUSTOM",
      amount: "25.00",
      currencyCode: "USD",
      shopifyAccountGid: "gid://shopify/StoreCreditAccount/50",
      shopifyTransactionGid: "gid://shopify/StoreCreditAccountCreditTransaction/60",
      orderName: "#1001",
    },
    ...overrides,
  };
}

function makeAdmin({ balanceAmount = "33.00", remainingAmount = "8.00", expiresAt = "2027-02-01T00:00:00.000Z" } = {}) {
  return {
    graphql: async (query) => {
      if (query.includes("CreditFlowShopId")) {
        return Response.json({ data: { shop: { id: "gid://shopify/Shop/99" } } });
      }
      if (query.includes("CreditFlowRefundEmailContext")) {
        return Response.json({ data: {
          customer: { email: "customer@example.com", firstName: "Ava" },
          shop: {
            name: "North & Co",
            ianaTimezone: "UTC",
            myshopifyDomain: "email-fixture.myshopify.com",
            primaryDomain: { url: "https://north.example.com" },
          },
        } });
      }
      return Response.json({ data: {
        customer: { email: "customer@example.com", firstName: "Ava" },
        storeCreditAccount: {
          id: "gid://shopify/StoreCreditAccount/50",
          balance: { amount: balanceAmount, currencyCode: "USD" },
          transactions: { edges: [{ node: {
            id: "gid://shopify/StoreCreditAccountCreditTransaction/60",
            expiresAt,
            remainingAmount: { amount: remainingAmount, currencyCode: "USD" },
          } }] },
        },
        shop: {
          name: "North & Co",
          ianaTimezone: "UTC",
          myshopifyDomain: "email-fixture.myshopify.com",
          primaryDomain: { url: "https://north.example.com" },
        },
      } });
    },
  };
}

function makeDb({ settings = {}, suppression = null, reversal = null } = {}) {
  const resolvedSettings = {
    resendDomainId: "domain_test123",
    resendDomainName: "mail.brand.com",
    resendDomainStatus: "verified",
    senderEmail: "rewards@mail.brand.com",
    resendSendingApiKeyId: "api_key_test123",
    resendSendingApiKeyDomainId: "domain_test123",
    resendSendingApiKeyCiphertext: testEncryptedCredential.ciphertext,
    resendSendingApiKeyIv: testEncryptedCredential.iv,
    resendSendingApiKeyAuthTag: testEncryptedCredential.authTag,
    resendSendingKeyStatus: "ACTIVE",
    ...settings,
  };
  return {
    emailNotificationSettings: { findUnique: async () => resolvedSettings },
    emailSuppression: { findFirst: async () => suppression },
    creditReversal: { findFirst: async () => reversal },
  };
}

async function withProvider({ resendResponse, resendError, resendStatus } = {}, callback) {
  const previousEnv = Object.fromEntries(environmentKeys.map((key) => [key, process.env[key]]));
  const originalFetch = globalThis.fetch;
  const requests = [];
  Object.assign(process.env, {
    SHOPIFY_PARTNER_ID: "123456",
    SHOPIFY_PARTNER_API_ACCESS_TOKEN: "test-token",
    SHOPIFY_APP_GID: "gid://shopify/App/1",
    SHOPIFY_API_KEY: "test-key",
    SHOPIFY_API_SECRET: "test-secret",
    RESEND_API_KEY: "test-pikmora-platform-key",
    RESEND_CREDENTIAL_ENCRYPTION_KEY: testEncryptionKey,
    CREDITFLOW_EMAIL_FROM: "Pikmora Perks <rewards@example.com>",
  });
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    if (url.includes("partners.shopify.com")) {
      return Response.json({ data: { activeSubscription: {
        trialEndsAt: null,
        items: [{ handle: "business_plan" }],
      } } });
    }
    if (url === "https://api.resend.com/emails") {
      requests.push({ headers: init.headers, body: JSON.parse(String(init.body)) });
      if (resendError) throw resendError;
      return Response.json(resendResponse ?? { id: "resend-email-1" }, { status: resendStatus ?? 200 });
    }
    throw new Error("Unexpected provider request: " + url);
  };

  try {
    return await callback(requests);
  } finally {
    globalThis.fetch = originalFetch;
    for (const key of environmentKeys) {
      if (previousEnv[key] === undefined) delete process.env[key];
      else process.env[key] = previousEnv[key];
    }
  }
}

test("formats large and zero/three-decimal reward amounts without floating-point loss", () => {
  const large = formatMoney("9007199254740993.37", "USD");
  assert.match(large.replaceAll(",", ""), /9007199254740993\.37/);
  assert.match(formatMoney("123456", "JPY").replaceAll(",", ""), /123456/);
  assert.match(formatMoney("123.456", "KWD"), /123\.456/);
});

test("credit-issued notification is provider-accepted with a stable key and event correlation tag", async () => {
  const notification = makeNotification();
  const settings = { issuedEmailMode: "CREDITFLOW_CUSTOM", accentColor: "#5B21B6" };
  await withProvider({}, async (requests) => {
    const result = await processCreditEmailNotification({
      db: makeDb({ settings }), admin: makeAdmin(), notification,
    });
    assert.equal(result.status, "ACCEPTED");
    assert.equal(result.providerMessageId, "resend-email-1");
    assert.equal(requests.length, 1);
    assert.equal(requests[0].headers.Authorization, "Bearer " + testMerchantApiKey);
    assert.notEqual(requests[0].headers.Authorization, "Bearer test-pikmora-platform-key");
    assert.equal(requests[0].headers["Idempotency-Key"], notification.dedupeKey);
    assert.deepEqual(requests[0].body.tags, [{ name: "pikmora_notification_id", value: notification.id }]);
    assert.match(requests[0].body.text, /added \$25\.00 to your store credit balance/);
    assert.match(requests[0].body.text, /Current store credit balance: \$33\.00/);
    assert.match(requests[0].body.text, /Valid until: February 1, 2027 at 12:00 AM \(UTC\)/);
    assert.match(requests[0].body.html, /Current store credit balance/);
    assert.match(requests[0].body.html, /February 1, 2027 at 12:00 AM \(UTC\)/);
    assert.match(requests[0].body.html, /A little extra for your next order/);
    assert.doesNotMatch(requests[0].body.html, /Shopify|Pikmora Perks/i);
    assert.doesNotMatch(requests[0].body.text, /Shopify|Pikmora Perks/i);
  });
});

test("an individually disabled credit-issued email is skipped even when the master switch is on", async () => {
  await withProvider({}, async (requests) => {
    const result = await processCreditEmailNotification({
      db: makeDb({ settings: { emailNotificationsEnabled: true, issuedEmailEnabled: false, issuedEmailMode: "CREDITFLOW_CUSTOM" } }),
      admin: makeAdmin(), notification: makeNotification(),
    });
    assert.equal(result.status, "SKIPPED");
    assert.equal(requests.length, 0);
  });
});

test("an individually disabled refund adjustment is skipped even when custom email mode is active", async () => {
  const notification = makeNotification({
    type: "CREDIT_REVERSED",
    metadata: { creditReversalId: "reversal-disabled", refundGid: "gid://shopify/Refund/125" },
  });
  const reversal = { amount: { toString: () => "2.50" }, currencyCode: "USD", shopifyTransactionGid: "gid://shopify/StoreCreditAccountDebitTransaction/79" };
  await withProvider({}, async (requests) => {
    const result = await processCreditEmailNotification({
      db: makeDb({ settings: { emailNotificationsEnabled: true, reversalEmailEnabled: false, issuedEmailMode: "CREDITFLOW_CUSTOM" }, reversal }),
      admin: makeAdmin(), notification,
    });
    assert.equal(result.status, "SKIPPED");
    assert.equal(requests.length, 0);
  });
});

test("Shopify-native and disabled issue preferences never send a second branded email", async () => {
  await withProvider({}, async (requests) => {
    for (const mode of ["SHOPIFY_NATIVE", "DISABLED"]) {
      const result = await processCreditEmailNotification({
        db: makeDb({ settings: { issuedEmailMode: mode } }),
        admin: makeAdmin(),
        notification: makeNotification({ metadata: { issuedEmailMode: mode } }),
      });
      assert.equal(result.status, "SKIPPED");
    }
    assert.equal(requests.length, 0);
  });
});

test("expiry reminders are suppressed when Shopify reports spent credit or an expiry outside the queued window", async () => {
  const settings = {
    issuedEmailMode: "CREDITFLOW_CUSTOM",
    expiryReminderEnabled: true,
    expiryReminderDays: [7, 3, 1],
  };
  const notification = makeNotification({
    type: "CREDIT_EXPIRING",
    dedupeKey: "credit-expiring:email-fixture:grant-1:7",
    metadata: {
      reminderDays: 7,
      amount: "25.00",
      currencyCode: "USD",
      shopifyAccountGid: "gid://shopify/StoreCreditAccount/50",
      shopifyTransactionGid: "gid://shopify/StoreCreditAccountCreditTransaction/60",
      expiresAt: "2027-01-05T00:00:00.000Z",
    },
  });
  const now = new Date();
  const spentAdmin = makeAdmin({ remainingAmount: "0.00", expiresAt: new Date(now.getTime() + 3 * 86400000).toISOString() });
  const extendedAdmin = makeAdmin({ remainingAmount: "5.00", expiresAt: new Date(now.getTime() + 20 * 86400000).toISOString() });
  const removedAdmin = makeAdmin({ remainingAmount: "5.00", expiresAt: null });
  await withProvider({}, async (requests) => {
    assert.equal((await processCreditEmailNotification({ db: makeDb({ settings }), admin: spentAdmin, notification })).status, "SKIPPED");
    assert.equal((await processCreditEmailNotification({ db: makeDb({ settings }), admin: extendedAdmin, notification })).status, "SKIPPED");
    assert.equal((await processCreditEmailNotification({ db: makeDb({ settings }), admin: removedAdmin, notification })).status, "SKIPPED");
    assert.equal(requests.length, 0);
  });
});

test("due expiry reminder uses Shopify's current amount, currency and expiry date", async () => {
  const settings = {
    issuedEmailMode: "CREDITFLOW_CUSTOM",
    expiryReminderEnabled: true,
    expiryReminderDays: [7, 3, 1],
  };
  const currentExpiry = new Date(Date.now() + 2 * 86400000).toISOString();
  const notification = makeNotification({
    type: "CREDIT_EXPIRING",
    dedupeKey: "credit-expiring:email-fixture:grant-1:3",
    metadata: {
      reminderDays: 3,
      amount: "25.00",
      currencyCode: "USD",
      shopifyAccountGid: "gid://shopify/StoreCreditAccount/50",
      shopifyTransactionGid: "gid://shopify/StoreCreditAccountCreditTransaction/60",
      expiresAt: "2027-01-05T00:00:00.000Z",
    },
  });
  await withProvider({}, async (requests) => {
    const result = await processCreditEmailNotification({
      db: makeDb({ settings }),
      admin: makeAdmin({ remainingAmount: "6.75", expiresAt: currentExpiry }),
      notification,
    });
    assert.equal(result.status, "ACCEPTED");
    assert.match(requests[0].body.text, /\$6\.75/);
    assert.match(requests[0].body.text, new RegExp(new Intl.DateTimeFormat(undefined, { dateStyle: "long", timeZone: "UTC" }).format(new Date(currentExpiry))));
  });
});

test("confirmed partial refund reversal email uses the persisted reversal amount and refund link", async () => {
  const notification = makeNotification({
    type: "CREDIT_REVERSED",
    dedupeKey: "credit-reversed:email-fixture:reversal-1",
    metadata: { creditReversalId: "reversal-1", refundGid: "gid://shopify/Refund/123" },
  });
  const reversal = {
    amount: { toString: () => "2.50" },
    currencyCode: "USD",
    shopifyTransactionGid: "gid://shopify/StoreCreditAccountDebitTransaction/77",
  };
  await withProvider({}, async (requests) => {
    const result = await processCreditEmailNotification({
      db: makeDb({ settings: { issuedEmailMode: "CREDITFLOW_CUSTOM" }, reversal }),
      admin: makeAdmin(),
      notification,
    });
    assert.equal(result.status, "ACCEPTED");
    assert.match(requests[0].body.text, /adjusted \$2\.50/);
    assert.match(requests[0].body.text, /refund #123/);
  });
});

test("an unconfirmed reversal and a suppressed address never reach Resend", async () => {
  const notification = makeNotification({
    type: "CREDIT_REVERSED",
    metadata: { creditReversalId: "reversal-2", refundGid: "gid://shopify/Refund/124" },
  });
  await withProvider({}, async (requests) => {
    const settings = { issuedEmailMode: "CREDITFLOW_CUSTOM" };
    const pending = await processCreditEmailNotification({
      db: makeDb({ settings, reversal: null }), admin: makeAdmin(), notification,
    });
    assert.equal(pending.status, "SKIPPED");

    const suppressed = await processCreditEmailNotification({
      db: makeDb({ settings, suppression: { id: "suppression-1" }, reversal: {
        amount: { toString: () => "1.00" }, currencyCode: "USD",
        shopifyTransactionGid: "gid://shopify/StoreCreditAccountDebitTransaction/78",
      } }),
      admin: makeAdmin(), notification,
    });
    assert.equal(suppressed.status, "SUPPRESSED");
    assert.equal(requests.length, 0);
  });
});

test("provider rejection is terminal while a network timeout is safely retryable with bounded backoff", async () => {
  const notification = makeNotification();
  await withProvider({ resendResponse: { error: { message: "invalid sender" } }, resendStatus: 400 }, async () => {
    await assert.rejects(
      processCreditEmailNotification({ db: makeDb({ settings: { issuedEmailMode: "CREDITFLOW_CUSTOM" } }), admin: makeAdmin(), notification }),
      (error) => isRetryableEmailFailure(error) === false,
    );
  });

  const timeout = Object.assign(new Error("request timed out"), { name: "AbortError" });
  await withProvider({ resendError: timeout }, async () => {
    await assert.rejects(
      processCreditEmailNotification({ db: makeDb({ settings: { issuedEmailMode: "CREDITFLOW_CUSTOM" } }), admin: makeAdmin(), notification }),
      (error) => isRetryableEmailFailure(error) === true,
    );
  });
  await withProvider({}, async (requests) => {
    const expiredWindow = makeNotification({
      attemptCount: 2,
      firstAttemptAt: new Date(Date.now() - 24 * 60 * 60 * 1000),
    });
    await assert.rejects(
      processCreditEmailNotification({
        db: makeDb({ settings: { issuedEmailMode: "CREDITFLOW_CUSTOM" } }),
        admin: makeAdmin(),
        notification: expiredWindow,
      }),
      (error) => isRetryableEmailFailure(error) === false && /idempotency window may have expired/.test(error.message),
    );
    assert.equal(requests.length, 0);
  });
  const base = 1_800_000_000_000;
  assert.equal(getNotificationRetryAt(1, base).getTime() - base, 30_000);
  assert.equal(shouldFailNotification(8), true);
  assert.equal(shouldFailNotification(7), false);
});


test("a paused master email setting suppresses queued expiry and refund emails", async () => {
  const expiry = makeNotification({
    type: "CREDIT_EXPIRING",
    dedupeKey: "credit-expiring:email-fixture:grant-paused:7",
    metadata: {
      reminderDays: 7,
      amount: "25.00",
      currencyCode: "USD",
      shopifyAccountGid: "gid://shopify/StoreCreditAccount/50",
      shopifyTransactionGid: "gid://shopify/StoreCreditAccountCreditTransaction/60",
      expiresAt: new Date(Date.now() + 2 * 86400000).toISOString(),
    },
  });
  const reversed = makeNotification({
    type: "CREDIT_REVERSED",
    metadata: { creditReversalId: "reversal-paused", refundGid: "gid://shopify/Refund/125" },
  });
  const reversal = {
    amount: { toString: () => "2.50" },
    currencyCode: "USD",
    shopifyTransactionGid: "gid://shopify/StoreCreditAccountDebitTransaction/79",
  };
  await withProvider({}, async (requests) => {
    const settings = {
      emailNotificationsEnabled: false,
      issuedEmailMode: "CREDITFLOW_CUSTOM",
      expiryReminderEnabled: true,
      expiryReminderDays: [7, 3, 1],
    };
    const expiryResult = await processCreditEmailNotification({
      db: makeDb({ settings }), admin: makeAdmin(), notification: expiry,
    });
    const refundResult = await processCreditEmailNotification({
      db: makeDb({ settings, reversal }), admin: makeAdmin(), notification: reversed,
    });
    assert.equal(expiryResult.status, "SKIPPED");
    assert.equal(refundResult.status, "SKIPPED");
    assert.equal(requests.length, 0);
  });
});

after(async () => {
  await rm(serviceBundle, { force: true });
});


test("a verified merchant sending domain is used as the From address", async () => {
  await withProvider({}, async (requests) => {
    const settings = {
      issuedEmailMode: "CREDITFLOW_CUSTOM",
      resendDomainName: "mail.brand.com",
      resendDomainStatus: "verified",
      senderEmail: "rewards@mail.brand.com",
    };
    const result = await processCreditEmailNotification({
      db: makeDb({ settings }), admin: makeAdmin(), notification: makeNotification(),
    });
    assert.equal(result.status, "ACCEPTED");
    assert.equal(requests[0].body.from, "North & Co <rewards@mail.brand.com>");
  });
});

test("an unverified merchant sending domain cannot send custom emails", async () => {
  await withProvider({}, async (requests) => {
    const settings = {
      issuedEmailMode: "CREDITFLOW_CUSTOM",
      resendDomainName: "mail.brand.com",
      resendDomainStatus: "pending",
      senderEmail: "rewards@mail.brand.com",
    };
    await assert.rejects(
      processCreditEmailNotification({
        db: makeDb({ settings }), admin: makeAdmin(), notification: makeNotification(),
      }),
      /Connect and verify your own sending domain/,
    );
    assert.equal(requests.length, 0);
  });
});


test("test previews ignore an unverified Reply-To address", async () => {
  await withProvider({}, async (requests) => {
    await sendCreditEmailPreview({
      shop: "email-fixture.myshopify.com",
      shopName: "North & Co",
      currencyCode: "USD",
      settings: {
        resendDomainId: "domain_test123",
        resendDomainName: "mail.brand.com",
        resendDomainStatus: "verified",
        senderEmail: "rewards@mail.brand.com",
        resendSendingApiKeyId: "api_key_test123",
        resendSendingApiKeyDomainId: "domain_test123",
        resendSendingApiKeyCiphertext: testEncryptedCredential.ciphertext,
        resendSendingApiKeyIv: testEncryptedCredential.iv,
        resendSendingApiKeyAuthTag: testEncryptedCredential.authTag,
        resendSendingKeyStatus: "ACTIVE",
        replyToEmail: "unverified-random@example.net",
      },
      recipient: "owner@example.com",
      type: "issued",
      submissionId: "preview-123",
    });
    assert.equal(requests.length, 1);
    assert.equal(requests[0].headers.Authorization, "Bearer " + testMerchantApiKey);
    assert.equal(requests[0].body.from, "North & Co <rewards@mail.brand.com>");
    assert.equal("reply_to" in requests[0].body, false);
  });
});

test("test previews include Reply-To only after inbox ownership has been verified", async () => {
  await withProvider({}, async (requests) => {
    await sendCreditEmailPreview({
      shop: "email-fixture.myshopify.com",
      shopName: "North & Co",
      currencyCode: "USD",
      settings: {
        resendDomainId: "domain_test123",
        resendDomainName: "mail.brand.com",
        resendDomainStatus: "verified",
        senderEmail: "rewards@mail.brand.com",
        resendSendingApiKeyId: "api_key_test123",
        resendSendingApiKeyDomainId: "domain_test123",
        resendSendingApiKeyCiphertext: testEncryptedCredential.ciphertext,
        resendSendingApiKeyIv: testEncryptedCredential.iv,
        resendSendingApiKeyAuthTag: testEncryptedCredential.authTag,
        resendSendingKeyStatus: "ACTIVE",
        replyToEmail: "support@example.net",
        replyToEmailVerifiedAt: new Date("2026-12-22T10:00:00.000Z"),
      },
      recipient: "owner@example.com",
      type: "issued",
      submissionId: "preview-verified-123",
    });
    assert.equal(requests.length, 1);
    assert.equal(requests[0].headers.Authorization, "Bearer " + testMerchantApiKey);
    assert.equal(requests[0].body.reply_to, "support@example.net");
  });
});

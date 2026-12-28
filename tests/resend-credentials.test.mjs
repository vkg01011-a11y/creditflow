import test, { after } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

const cacheDirectory = path.resolve("node_modules/.cache/creditflow-tests");
await mkdir(cacheDirectory, { recursive: true });
const bundlePath = path.join(cacheDirectory, "resend-credentials-" + process.pid + ".mjs");
await build({
  entryPoints: [path.resolve("app/services/resend-credentials.server.ts")],
  outfile: bundlePath,
  bundle: true,
  platform: "node",
  format: "esm",
  packages: "external",
});
const {
  ensureMerchantResendSendingKey,
  getMerchantResendSendingApiKey,
  hasMerchantResendSendingKey,
  provisionPendingMerchantResendSendingKeys,
} = await import(pathToFileURL(bundlePath).href);
const { decryptResendApiKey } = await import("../app/domain/resend-api-credential.mjs");

test("verified merchant domain is provisioned once with a domain-scoped key stored encrypted at rest", async () => {
  const env = {
    RESEND_DOMAIN_MANAGEMENT_API_KEY: process.env.RESEND_DOMAIN_MANAGEMENT_API_KEY,
    RESEND_CREDENTIAL_ENCRYPTION_KEY: process.env.RESEND_CREDENTIAL_ENCRYPTION_KEY,
  };
  const secret = Buffer.alloc(32, 23).toString("base64");
  process.env.RESEND_DOMAIN_MANAGEMENT_API_KEY = "test-management-full-access-key";
  process.env.RESEND_CREDENTIAL_ENCRYPTION_KEY = secret;
  const originalFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (input, init = {}) => {
    requests.push({ url: String(input), method: init.method, headers: init.headers, body: init.body ? JSON.parse(String(init.body)) : null });
    if (String(input) === "https://api.resend.com/api-keys" && init.method === "POST") {
      return Response.json({ id: "api_key_merchant_a", token: "re_merchant_a_scoped_token_123456789" }, { status: 201 });
    }
    throw new Error("Unexpected Resend request.");
  };

  const shop = "merchant-a.myshopify.com";
  const domainId = "domain_merchant_a";
  let row = {
    shop,
    resendDomainId: domainId,
    resendDomainStatus: "verified",
    resendSendingKeyStatus: null,
    resendSendingApiKeyId: null,
    resendSendingApiKeyDomainId: null,
    resendSendingApiKeyCiphertext: null,
    resendSendingApiKeyIv: null,
    resendSendingApiKeyAuthTag: null,
    resendSendingKeyProvisioningAt: null,
    resendSendingKeyProvisioningToken: null,
    resendSendingKeyProvisionedAt: null,
  };
  const db = {
    emailNotificationSettings: {
      findUnique: async () => ({ ...row }),
      updateMany: async ({ where, data }) => {
        if (where.shop !== shop || where.resendDomainId !== domainId) return { count: 0 };
        if (where.resendSendingKeyProvisioningToken && row.resendSendingKeyProvisioningToken !== where.resendSendingKeyProvisioningToken) return { count: 0 };
        if (where.OR) {
          const eligible = row.resendSendingKeyStatus === null ||
            row.resendSendingKeyStatus === "FAILED" ||
            (row.resendSendingKeyStatus === "PROVISIONING" && row.resendSendingKeyProvisioningAt < where.OR[2].resendSendingKeyProvisioningAt.lt) ||
            (row.resendSendingKeyStatus === "ACTIVE" && row.resendSendingApiKeyDomainId !== domainId) ||
            (row.resendSendingKeyStatus === "ACTIVE" && row.resendSendingApiKeyCiphertext === null);
          if (!eligible) return { count: 0 };
        }
        row = { ...row, ...data };
        return { count: 1 };
      },
    },
  };

  try {
    const first = await ensureMerchantResendSendingKey(db, shop, domainId);
    assert.deepEqual(first, { ready: true, keyId: "api_key_merchant_a" });
    assert.equal(requests.length, 1);
    assert.equal(requests[0].method, "POST");
    assert.equal(requests[0].body.permission, "sending_access");
    assert.equal(requests[0].body.domain_id, domainId);
    assert.equal(row.resendSendingKeyStatus, "ACTIVE");
    assert.equal(row.resendSendingApiKeyDomainId, domainId);
    assert.notEqual(row.resendSendingApiKeyCiphertext, "re_merchant_a_scoped_token_123456789");
    assert.equal(hasMerchantResendSendingKey(shop, row), true);
    assert.equal(getMerchantResendSendingApiKey(shop, row), "re_merchant_a_scoped_token_123456789");
    assert.equal(decryptResendApiKey({
      ciphertext: row.resendSendingApiKeyCiphertext,
      iv: row.resendSendingApiKeyIv,
      authTag: row.resendSendingApiKeyAuthTag,
    }, shop, domainId, secret), "re_merchant_a_scoped_token_123456789");

    const second = await ensureMerchantResendSendingKey(db, shop, domainId);
    assert.deepEqual(second, first);
    assert.equal(requests.length, 1, "an already-active merchant key must not be recreated");
  } finally {
    globalThis.fetch = originalFetch;
    if (env.RESEND_DOMAIN_MANAGEMENT_API_KEY === undefined) delete process.env.RESEND_DOMAIN_MANAGEMENT_API_KEY;
    else process.env.RESEND_DOMAIN_MANAGEMENT_API_KEY = env.RESEND_DOMAIN_MANAGEMENT_API_KEY;
    if (env.RESEND_CREDENTIAL_ENCRYPTION_KEY === undefined) delete process.env.RESEND_CREDENTIAL_ENCRYPTION_KEY;
    else process.env.RESEND_CREDENTIAL_ENCRYPTION_KEY = env.RESEND_CREDENTIAL_ENCRYPTION_KEY;
  }
});


test("concurrent requests for one merchant/domain create only one Resend sending key", async () => {
  const previousManagementKey = process.env.RESEND_DOMAIN_MANAGEMENT_API_KEY;
  const previousEncryptionKey = process.env.RESEND_CREDENTIAL_ENCRYPTION_KEY;
  const originalFetch = globalThis.fetch;
  process.env.RESEND_DOMAIN_MANAGEMENT_API_KEY = "test-management-full-access-key";
  process.env.RESEND_CREDENTIAL_ENCRYPTION_KEY = Buffer.alloc(32, 53).toString("base64");

  const shop = "merchant-concurrent.myshopify.com";
  const domainId = "domain_merchant_concurrent";
  const requests = [];
  let notifyProviderStarted;
  const providerStarted = new Promise((resolve) => { notifyProviderStarted = resolve; });
  let releaseProvider;
  const providerGate = new Promise((resolve) => { releaseProvider = resolve; });

  let row = {
    shop,
    resendDomainId: domainId,
    resendDomainStatus: "verified",
    resendSendingKeyStatus: null,
    resendSendingApiKeyId: null,
    resendSendingApiKeyDomainId: null,
    resendSendingApiKeyCiphertext: null,
    resendSendingApiKeyIv: null,
    resendSendingApiKeyAuthTag: null,
    resendSendingKeyProvisioningAt: null,
    resendSendingKeyProvisioningToken: null,
    resendSendingKeyProvisionedAt: null,
  };

  globalThis.fetch = async (input, init = {}) => {
    requests.push({
      url: String(input),
      method: init.method,
      body: init.body ? JSON.parse(String(init.body)) : null,
    });
    notifyProviderStarted();
    await providerGate;
    return Response.json({
      id: "api_key_concurrent",
      token: "re_concurrent_scoped_sending_token_123456789",
    }, { status: 201 });
  };

  const db = {
    emailNotificationSettings: {
      findUnique: async () => ({ ...row }),
      updateMany: async ({ where, data }) => {
        if (where.shop !== shop || where.resendDomainId !== domainId) return { count: 0 };
        if (
          where.resendSendingKeyProvisioningToken &&
          row.resendSendingKeyProvisioningToken !== where.resendSendingKeyProvisioningToken
        ) return { count: 0 };

        if (where.OR) {
          const eligible = row.resendSendingKeyStatus === null ||
            (row.resendSendingKeyStatus === "FAILED" && row.resendSendingKeyProvisioningAt === null) ||
            (row.resendSendingKeyStatus === "PROVISIONING" && row.resendSendingKeyProvisioningAt === null) ||
            (row.resendSendingKeyStatus === "ACTIVE" &&
              (row.resendSendingApiKeyDomainId !== domainId ||
                row.resendSendingApiKeyCiphertext === null ||
                row.resendSendingApiKeyIv === null ||
                row.resendSendingApiKeyAuthTag === null));
          if (!eligible) return { count: 0 };
        }

        row = { ...row, ...data };
        return { count: 1 };
      },
    },
  };

  try {
    const firstProvisioning = ensureMerchantResendSendingKey(db, shop, domainId);
    await providerStarted;

    await assert.rejects(
      ensureMerchantResendSendingKey(db, shop, domainId),
      /already preparing this store's email sending credential/,
    );
    assert.equal(requests.length, 1, "the second caller must not create another provider key");

    releaseProvider();
    const result = await firstProvisioning;
    assert.deepEqual(result, { ready: true, keyId: "api_key_concurrent" });
    assert.equal(row.resendSendingKeyStatus, "ACTIVE");
    assert.equal(row.resendSendingApiKeyDomainId, domainId);
    assert.notEqual(row.resendSendingApiKeyCiphertext, "re_concurrent_scoped_sending_token_123456789");
    assert.equal(requests[0].body.permission, "sending_access");
    assert.equal(requests[0].body.domain_id, domainId);
    assert.equal(requests.length, 1);
  } finally {
    releaseProvider();
    globalThis.fetch = originalFetch;
    if (previousManagementKey === undefined) delete process.env.RESEND_DOMAIN_MANAGEMENT_API_KEY;
    else process.env.RESEND_DOMAIN_MANAGEMENT_API_KEY = previousManagementKey;
    if (previousEncryptionKey === undefined) delete process.env.RESEND_CREDENTIAL_ENCRYPTION_KEY;
    else process.env.RESEND_CREDENTIAL_ENCRYPTION_KEY = previousEncryptionKey;
  }
});

after(async () => {
  await rm(bundlePath, { force: true });
});


test("worker provisions missing keys for verified merchants and excludes privacy-affected shops", async () => {
  const previousManagementKey = process.env.RESEND_DOMAIN_MANAGEMENT_API_KEY;
  const previousEncryptionKey = process.env.RESEND_CREDENTIAL_ENCRYPTION_KEY;
  const originalFetch = globalThis.fetch;
  const secret = Buffer.alloc(32, 41).toString("base64");
  process.env.RESEND_DOMAIN_MANAGEMENT_API_KEY = "test-management-full-access-key";
  process.env.RESEND_CREDENTIAL_ENCRYPTION_KEY = secret;

  const rows = new Map([
    ["merchant-a.myshopify.com", {
      shop: "merchant-a.myshopify.com",
      resendDomainId: "domain_merchant_a",
      resendDomainStatus: "verified",
      resendSendingKeyStatus: null,
      resendSendingApiKeyId: null,
      resendSendingApiKeyDomainId: null,
      resendSendingApiKeyCiphertext: null,
      resendSendingApiKeyIv: null,
      resendSendingApiKeyAuthTag: null,
      resendSendingKeyProvisioningAt: null,
      resendSendingKeyProvisioningToken: null,
    }],
    ["merchant-b.myshopify.com", {
      shop: "merchant-b.myshopify.com",
      resendDomainId: "domain_merchant_b",
      resendDomainStatus: "verified",
      resendSendingKeyStatus: null,
      resendSendingApiKeyId: null,
      resendSendingApiKeyDomainId: null,
      resendSendingApiKeyCiphertext: null,
      resendSendingApiKeyIv: null,
      resendSendingApiKeyAuthTag: null,
      resendSendingKeyProvisioningAt: null,
      resendSendingKeyProvisioningToken: null,
    }],
  ]);
  const requests = [];
  globalThis.fetch = async (input, init = {}) => {
    const body = init.body ? JSON.parse(String(init.body)) : {};
    requests.push({ url: String(input), body });
    if (String(input) === "https://api.resend.com/api-keys" && init.method === "POST") {
      return Response.json({
        id: "api_key_" + body.domain_id,
        token: "re_" + body.domain_id + "_scoped_sending_token_123456",
      }, { status: 201 });
    }
    throw new Error("Unexpected Resend request.");
  };

  const db = {
    emailNotificationSettings: {
      findMany: async ({ where, take }) => {
        const excluded = where.shop?.notIn ?? [];
        return [...rows.values()]
          .filter((row) => row.resendDomainStatus === "verified" && !excluded.includes(row.shop))
          .slice(0, take)
          .map((row) => ({ shop: row.shop, resendDomainId: row.resendDomainId }));
      },
      findUnique: async ({ where }) => {
        const row = rows.get(where.shop);
        return row ? { ...row } : null;
      },
      updateMany: async ({ where, data }) => {
        const row = rows.get(where.shop);
        if (!row || row.resendDomainId !== where.resendDomainId) return { count: 0 };
        if (where.resendSendingKeyProvisioningToken &&
            row.resendSendingKeyProvisioningToken !== where.resendSendingKeyProvisioningToken) {
          return { count: 0 };
        }
        if (where.OR && row.resendSendingKeyStatus !== null) return { count: 0 };
        rows.set(where.shop, { ...row, ...data });
        return { count: 1 };
      },
    },
  };

  try {
    const result = await provisionPendingMerchantResendSendingKeys(
      db,
      ["merchant-b.myshopify.com"],
      5,
    );
    assert.deepEqual(result, {
      scanned: 1,
      provisioned: 1,
      failed: 0,
      blocked: null,
    });
    assert.equal(requests.length, 1);
    assert.equal(requests[0].body.domain_id, "domain_merchant_a");
    assert.equal(rows.get("merchant-a.myshopify.com").resendSendingKeyStatus, "ACTIVE");
    assert.equal(rows.get("merchant-a.myshopify.com").resendSendingApiKeyDomainId, "domain_merchant_a");
    assert.notEqual(
      rows.get("merchant-a.myshopify.com").resendSendingApiKeyCiphertext,
      "re_domain_merchant_a_scoped_sending_token_123456",
    );
    assert.equal(rows.get("merchant-b.myshopify.com").resendSendingKeyStatus, null);
  } finally {
    globalThis.fetch = originalFetch;
    if (previousManagementKey === undefined) delete process.env.RESEND_DOMAIN_MANAGEMENT_API_KEY;
    else process.env.RESEND_DOMAIN_MANAGEMENT_API_KEY = previousManagementKey;
    if (previousEncryptionKey === undefined) delete process.env.RESEND_CREDENTIAL_ENCRYPTION_KEY;
    else process.env.RESEND_CREDENTIAL_ENCRYPTION_KEY = previousEncryptionKey;
  }
});

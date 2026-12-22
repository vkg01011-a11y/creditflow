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

after(async () => {
  await rm(bundlePath, { force: true });
});

import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

const cacheDirectory = path.resolve("node_modules/.cache/creditflow-tests");
await mkdir(cacheDirectory, { recursive: true });
const bundlePath = path.join(cacheDirectory, "email-domains-" + process.pid + ".mjs");
await build({
  entryPoints: [path.resolve("app/services/email-domains.server.ts")],
  outfile: bundlePath,
  bundle: true,
  platform: "node",
  format: "esm",
  packages: "external",
});
const {
  buildSenderEmail,
  createResendSendingDomain,
  getResendSendingDomain,
  normalizeSenderLocalPart,
  normalizeSendingDomain,
  verifyResendSendingDomain,
  createResendSendingApiKey,
  getResendDomainQuotaSummary,
  revokeResendSendingApiKey,
} = await import(pathToFileURL(bundlePath).href);

async function withProvider(callback) {
  const previousKey = process.env.RESEND_DOMAIN_MANAGEMENT_API_KEY;
  const previousPlan = process.env.RESEND_DOMAIN_PLAN;
  const previousLimit = process.env.RESEND_DOMAIN_LIMIT;
  const originalFetch = globalThis.fetch;
  const requests = [];
  process.env.RESEND_DOMAIN_MANAGEMENT_API_KEY = "test-resend-domain-key";
  globalThis.fetch = async (input, init = {}) => {
    requests.push({ url: String(input), method: init.method, headers: init.headers, body: init.body ? JSON.parse(String(init.body)) : null });
    const url = String(input);
    if (url.endsWith("/usage") && init.method === "GET") {
      return Response.json({
        object: "usage",
        domains: { used: 3, limit: 10 },
      });
    }
    if (url.endsWith("/domains") && init.method === "POST") {
      return Response.json({ id: "domain_test123", name: "mail.example.com", status: "pending", records: [
        { record: "DKIM", type: "TXT", name: "resend._domainkey.mail.example.com", value: "key-material", status: "not_started" },
        { record: "SPF", type: "MX", name: "mail.example.com", value: "feedback-smtp.us-east-1.amazonses.com", priority: 10 },
      ] });
    }
    if (url.endsWith("/domains/domain_test123/verify")) return Response.json({ id: "domain_test123" });
    if (url.endsWith("/domains/domain_test123")) {
      return Response.json({ id: "domain_test123", name: "mail.example.com", status: "verified", records: [] });
    }
    if (url.endsWith("/api-keys") && init.method === "POST") {
      return Response.json({ id: "api_key_test123", token: "re_fixture_scoped_key_123456789" }, { status: 201 });
    }
    if (url.endsWith("/api-keys/api_key_test123") && init.method === "DELETE") {
      return Response.json({ id: "api_key_test123", deleted: true });
    }
    throw new Error("Unexpected provider request: " + url);
  };
  try {
    await callback(requests);
  } finally {
    globalThis.fetch = originalFetch;
    if (previousKey === undefined) delete process.env.RESEND_DOMAIN_MANAGEMENT_API_KEY;
    else process.env.RESEND_DOMAIN_MANAGEMENT_API_KEY = previousKey;
    if (previousPlan === undefined) delete process.env.RESEND_DOMAIN_PLAN;
    else process.env.RESEND_DOMAIN_PLAN = previousPlan;
    if (previousLimit === undefined) delete process.env.RESEND_DOMAIN_LIMIT;
    else process.env.RESEND_DOMAIN_LIMIT = previousLimit;
  }
}

test("normalizes public sending domains and sender local parts", () => {
  assert.equal(normalizeSendingDomain(" Mail.Brand.COM "), "mail.brand.com");
  assert.equal(normalizeSenderLocalPart("Rewards"), "rewards");
  assert.equal(buildSenderEmail("rewards", "mail.brand.com"), "rewards@mail.brand.com");
  assert.throws(() => normalizeSendingDomain("https://mail.brand.com"));
  assert.throws(() => normalizeSendingDomain("user@mail.brand.com"));
  assert.throws(() => normalizeSendingDomain("bad..brand.com"));
  assert.throws(() => normalizeSenderLocalPart("bad name"));
  assert.throws(() => normalizeSenderLocalPart(".rewards"));
});

test("creates a Resend domain with tracking disabled and returns DNS instructions", async () => {
  await withProvider(async (requests) => {
    const domain = await createResendSendingDomain("mail.example.com");
    assert.equal(domain.id, "domain_test123");
    assert.equal(domain.status, "pending");
    assert.equal(domain.records.length, 2);
    assert.equal(requests[0].url, "https://api.resend.com/domains");
    assert.equal(requests[0].headers.Authorization, "Bearer test-resend-domain-key");
    assert.equal(requests[0].body.name, "mail.example.com");
    assert.equal(requests[0].body.open_tracking, false);
    assert.equal(requests[0].body.click_tracking, false);
  });
});

test("verifies and refreshes provider domain status", async () => {
  await withProvider(async (requests) => {
    await verifyResendSendingDomain("domain_test123");
    const domain = await getResendSendingDomain("domain_test123");
    assert.equal(domain.status, "verified");
    assert.equal(requests[0].url, "https://api.resend.com/domains/domain_test123/verify");
    assert.equal(requests[1].url, "https://api.resend.com/domains/domain_test123");
  });
});

test("uses Resend's account Usage API for the actual domain limit", async () => {
  const previousLimit = process.env.RESEND_DOMAIN_LIMIT;
  delete process.env.RESEND_DOMAIN_LIMIT;
  try {
    await withProvider(async (requests) => {
      const quota = await getResendDomainQuotaSummary();
      assert.deepEqual(quota, {
        used: 3,
        providerLimit: 10,
        limit: 10,
        internalLimit: null,
        remaining: 7,
        isAtLimit: false,
        usagePercent: 30,
      });
      assert.equal(requests.length, 1);
      assert.equal(requests[0].url, "https://api.resend.com/usage");
    });
  } finally {
    if (previousLimit === undefined) delete process.env.RESEND_DOMAIN_LIMIT;
    else process.env.RESEND_DOMAIN_LIMIT = previousLimit;
  }
});

test("applies an optional internal safety cap without exceeding Resend's limit", async () => {
  const previousLimit = process.env.RESEND_DOMAIN_LIMIT;
  process.env.RESEND_DOMAIN_LIMIT = "2";
  try {
    await withProvider(async () => {
      const quota = await getResendDomainQuotaSummary();
      assert.equal(quota.used, 3);
      assert.equal(quota.providerLimit, 10);
      assert.equal(quota.limit, 2);
      assert.equal(quota.internalLimit, 2);
      assert.equal(quota.remaining, 0);
      assert.equal(quota.isAtLimit, true);
      assert.equal(quota.usagePercent, 100);
    });
  } finally {
    if (previousLimit === undefined) delete process.env.RESEND_DOMAIN_LIMIT;
    else process.env.RESEND_DOMAIN_LIMIT = previousLimit;
  }
});

test("honours a Resend account response with no fixed domain limit", async () => {
  const originalFetch = globalThis.fetch;
  const previousKey = process.env.RESEND_DOMAIN_MANAGEMENT_API_KEY;
  delete process.env.RESEND_DOMAIN_LIMIT;
  process.env.RESEND_DOMAIN_MANAGEMENT_API_KEY = "test-resend-domain-key";
  globalThis.fetch = async () => Response.json({ object: "usage", domains: { used: 1200, limit: null } });
  try {
    const quota = await getResendDomainQuotaSummary();
    assert.equal(quota.used, 1200);
    assert.equal(quota.providerLimit, null);
    assert.equal(quota.limit, null);
    assert.equal(quota.remaining, null);
    assert.equal(quota.isAtLimit, false);
  } finally {
    globalThis.fetch = originalFetch;
    if (previousKey === undefined) delete process.env.RESEND_DOMAIN_MANAGEMENT_API_KEY;
    else process.env.RESEND_DOMAIN_MANAGEMENT_API_KEY = previousKey;
  }
});

test.after(async () => {
  await rm(bundlePath, { force: true });
});

test("creates and revokes a merchant-scoped Sending Access key", async () => {
  await withProvider(async (requests) => {
    const created = await createResendSendingApiKey("domain_test123", "merchant-a.myshopify.com");
    assert.equal(created.id, "api_key_test123");
    assert.equal(created.token, "re_fixture_scoped_key_123456789");
    assert.equal(requests[0].url, "https://api.resend.com/api-keys");
    assert.equal(requests[0].headers.Authorization, "Bearer test-resend-domain-key");
    assert.equal(requests[0].body.permission, "sending_access");
    assert.equal(requests[0].body.domain_id, "domain_test123");
    assert.match(requests[0].body.name, /^Pikmora merchant [a-f0-9]{16}$/);
    await revokeResendSendingApiKey(created.id);
    assert.equal(requests[1].method, "DELETE");
    assert.equal(requests[1].url, "https://api.resend.com/api-keys/api_key_test123");
  });
});

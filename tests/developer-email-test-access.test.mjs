import test from "node:test";
import assert from "node:assert/strict";
import { isDeveloperEmailTestAccess } from "../app/domain/developer-email-test-access.mjs";

const valid = {
  shop: "creditflow-dev-vivek.myshopify.com",
  observedShopDomain: "creditflow-dev-vivek.myshopify.com",
  partnerDevelopment: true,
  allowedShops: ["creditflow-dev-vivek.myshopify.com"],
  appUrl: "https://creditflow-staging-web.onrender.com",
};

test("grants test access to the explicitly allowlisted Shopify Partner Development store on staging", () => {
  assert.equal(isDeveloperEmailTestAccess(valid), true);
});

test("does not grant access to a different or non-allowlisted store", () => {
  assert.equal(isDeveloperEmailTestAccess({
    ...valid,
    shop: "another-store.myshopify.com",
    observedShopDomain: "another-store.myshopify.com",
  }), false);
});

test("does not grant access to a non-development store even when its domain is allowlisted", () => {
  assert.equal(isDeveloperEmailTestAccess({...valid, partnerDevelopment: false}), false);
});

test("does not grant access if Shopify reports a different authenticated shop domain", () => {
  assert.equal(isDeveloperEmailTestAccess({
    ...valid,
    observedShopDomain: "another-store.myshopify.com",
  }), false);
});

test("does not grant access outside the staging Render hostname", () => {
  assert.equal(isDeveloperEmailTestAccess({
    ...valid,
    appUrl: "https://app.pikmora.com",
  }), false);
});

test("does not grant access when the staging allowlist is absent", () => {
  assert.equal(isDeveloperEmailTestAccess({...valid, allowedShops: []}), false);
});

import test from "node:test";
import assert from "node:assert/strict";

import {
  decryptResendApiKey,
  encryptResendApiKey,
  validateResendCredentialEncryptionKey,
} from "../app/domain/resend-api-credential.mjs";

const secret = Buffer.alloc(32, 19).toString("base64");
const token = "re_test_scoped_token_123456789";
const shop = "merchant-a.myshopify.com";
const domainId = "domain_merchant_a";

test("AES-256-GCM encrypts and decrypts a merchant sending key", () => {
  const encrypted = encryptResendApiKey(token, shop, domainId, secret);
  assert.notEqual(encrypted.ciphertext, token);
  assert.notEqual(encrypted.ciphertext, Buffer.from(token).toString("base64"));
  assert.equal(encrypted.iv.length, 24);
  assert.equal(encrypted.authTag.length, 32);
  assert.equal(decryptResendApiKey(encrypted, shop, domainId, secret), token);
});

test("a credential cannot be decrypted for a different merchant or domain", () => {
  const encrypted = encryptResendApiKey(token, shop, domainId, secret);
  assert.throws(() => decryptResendApiKey(encrypted, "merchant-b.myshopify.com", domainId, secret), /could not decrypt/);
  assert.throws(() => decryptResendApiKey(encrypted, shop, "domain_merchant_b", secret), /could not decrypt/);
});

test("tampering with ciphertext or authentication tag fails closed", () => {
  const encrypted = encryptResendApiKey(token, shop, domainId, secret);
  assert.throws(() => decryptResendApiKey({ ...encrypted, authTag: "0".repeat(32) }, shop, domainId, secret), /could not decrypt/);
  assert.throws(() => decryptResendApiKey({ ...encrypted, ciphertext: encrypted.ciphertext.slice(0, -4) + "AAAA" }, shop, domainId, secret), /could not decrypt/);
});

test("encryption key material must decode to exactly 32 bytes", () => {
  assert.equal(validateResendCredentialEncryptionKey(secret), true);
  assert.throws(() => validateResendCredentialEncryptionKey("too-short"), /32 bytes/);
  assert.throws(() => encryptResendApiKey("invalid", shop, domainId, secret), /valid sending credential/);
});

import test from "node:test";
import assert from "node:assert/strict";
import {
  hashReplyToVerificationCode,
  normalizeReplyToEmail,
  verifyReplyToVerificationCode,
} from "../app/domain/reply-to-verification.mjs";

test("normalizes valid reply-to addresses and rejects malformed or injected values", () => {
  assert.equal(normalizeReplyToEmail(" Support@Example.com "), "support@example.com");
  for (const value of [
    "not-an-email",
    "someone@",
    "a..b@example.com",
    "x@y",
    "a@b.com\r\nBcc:evil@example.com",
    "person@example.com,evil@example.com",
    "a\\b@example.com",
    "a@-example.com",
  ]) {
    assert.throws(() => normalizeReplyToEmail(value));
  }
});

test("reply-to verification codes are shop- and address-bound and use a timing-safe comparison", () => {
  const secret = "test-secret-long-enough-for-hmac";
  const hash = hashReplyToVerificationCode("shop.myshopify.com", "support@example.com", "123456", secret);
  assert.equal(verifyReplyToVerificationCode("shop.myshopify.com", "support@example.com", "123456", secret, hash), true);
  assert.equal(verifyReplyToVerificationCode("other.myshopify.com", "support@example.com", "123456", secret, hash), false);
  assert.equal(verifyReplyToVerificationCode("shop.myshopify.com", "other@example.com", "123456", secret, hash), false);
  assert.equal(verifyReplyToVerificationCode("shop.myshopify.com", "support@example.com", "000000", secret, hash), false);
  assert.equal(verifyReplyToVerificationCode("shop.myshopify.com", "support@example.com", "abcdef", secret, hash), false);
  assert.throws(() => hashReplyToVerificationCode("shop.myshopify.com", "support@example.com", "123456", "short"));
});

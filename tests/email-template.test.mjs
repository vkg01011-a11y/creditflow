import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  LEGACY_DEFAULT_ISSUED_MESSAGE,
  PLATFORM_DEFAULT_ISSUED_MESSAGE,
  PLATFORM_DEFAULT_REVERSAL_MESSAGE,
  renderCreditEmail,
} from "../app/domain/email-template.mjs";

const settings = {
  issuedSubject: "You earned {{ credit_amount }} at {{ shop_name }}",
  issuedHeadline: "A reward for you, {{ customer_first_name }}",
  issuedMessage: "Your credit is {{ credit_amount }}.",
  issuedCtaLabel: "Browse the collection",
  accentColor: "#123456",
  logoUrl: "https://cdn.example.com/logo.png",
};

test("renders issued-credit subject, personalized headline and safe CTA", () => {
  const result = renderCreditEmail({
    type: "issued",
    settings,
    data: {
      shopName: "North & Co",
      customerFirstName: "Ava",
      creditAmount: "₹250.00",
      shopUrl: "https://north.example.com",
    },
  });

  assert.equal(result.subject, "You earned ₹250.00 at North & Co");
  assert.match(result.html, /A reward for you, Ava/);
  assert.match(result.text, /North & Co/);
  assert.equal(result.subject.includes("&amp;"), false);
  assert.match(result.html, /https:\/\/north\.example\.com/);
  assert.match(result.html, /#123456/);
  assert.match(result.html, /Browse the collection/);
});


test("issued email highlights the reward, current balance, expiry and redemption action without platform branding", () => {
  const result = renderCreditEmail({
    type: "issued",
    settings: {},
    data: {
      shopName: "North Store",
      customerFirstName: "Ava",
      creditAmount: "₹500.00",
      storeCreditBalance: "₹1,250.00",
      expiryDate: "January 17, 2027 at 06:26 PM (IST)",
      rewardReason: "order #1001",
      shopUrl: "https://north.example.com",
    },
  });

  assert.match(result.subject, /₹500\.00/);
  assert.match(result.html, /Reward added/);
  assert.match(result.html, /₹500\.00/);
  assert.match(result.html, /Current store credit balance/);
  assert.match(result.html, /₹1,250\.00/);
  assert.match(result.html, /January 17, 2027 at 06:26 PM \(IST\)/);
  assert.match(result.html, /Shop with your credit/);
  assert.match(result.text, /Reward added: ₹500\.00/);
  assert.match(result.text, /Current store credit balance: ₹1,250\.00/);
  assert.match(result.text, /Valid until: January 17, 2027 at 06:26 PM \(IST\)/);
  assert.match(result.text, /Enjoy it on your next order/i);
  assert.doesNotMatch(result.html, /Shopify|Pikmora Perks/i);
  assert.doesNotMatch(result.text, /Shopify|Pikmora Perks/i);
});

test("issued email clearly labels rewards without an expiry date", () => {
  const result = renderCreditEmail({
    type: "issued",
    settings: {},
    data: {
      shopName: "North Store",
      creditAmount: "₹50.00",
      storeCreditBalance: "₹100.00",
      shopUrl: "https://north.example.com",
    },
  });

  assert.match(result.html, /No expiry date/);
  assert.match(result.text, /Valid until: No expiry date/);
});

test("escapes merchant text and untrusted customer values", () => {
  const result = renderCreditEmail({
    type: "issued",
    settings: {
      issuedHeadline: "<script>alert(1)</script>",
      issuedMessage: "Welcome {{ customer_first_name }}",
      issuedSubject: "Your reward",
    },
    data: {
      shopName: "<img src=x>",
      customerFirstName: "<b>Ava</b>",
      shopUrl: "javascript:alert(1)",
    },
  });

  assert.equal(result.html.includes("<script>"), false);
  assert.equal(result.html.includes("<b>Ava</b>"), false);
  assert.equal(result.html.includes("javascript:"), false);
  assert.match(result.html, /&lt;script&gt;/);
});

test("renders expiry reminder values", () => {
  const result = renderCreditEmail({
    type: "expiring",
    settings: {
      expirySubject: "{{ remaining_amount }} expires soon",
      expiryHeadline: "Don't lose your credit",
      expiryMessage: "Use {{ remaining_amount }} by {{ expiry_date }}.",
      expiryCtaLabel: "Spend credit",
    },
    data: {
      shopName: "North Store",
      remainingAmount: "₹100",
      expiryDate: "28 November 2026",
      shopUrl: "https://north.example.com",
    },
  });

  assert.equal(result.subject, "₹100 expires soon");
  assert.match(result.text, /Use ₹100 by 28 November 2026/);
  assert.match(result.html, /Spend credit/);
});

test("renders an accurate partial reward reversal with escaped merchant content and a text alternative", () => {
  const result = renderCreditEmail({
    type: "reversed",
    settings: {
      reversalSubject: "Refund {{ refund_reference }} adjusted",
      reversalHeadline: "Your reward changed",
      reversalMessage: "We adjusted {{ reversed_amount }}. Your remaining store credit is still available.",
      reversalCtaLabel: "Shop again",
      accentColor: "#ffffff",
    },
    data: {
      shopName: "North & Co",
      customerFirstName: "Ava",
      reversedAmount: "$2.50",
      refundReference: "#1042",
      shopUrl: "https://north.example.com",
    },
  });

  assert.equal(result.subject, "Refund #1042 adjusted");
  assert.match(result.text, /adjusted \$2\.50/);
  assert.match(result.text, /remaining store credit is still available/);
  assert.match(result.html, /Your remaining store credit is still available/);
  assert.doesNotMatch(result.html, /Shopify|Pikmora Perks/i);
  assert.doesNotMatch(result.text, /Shopify|Pikmora Perks/i);
  assert.match(result.html, /color:#24133f/);
  assert.match(result.html, /Shop again/);
});

test("adds the fulfilled order as the reward reason while upgrading the legacy default template", () => {
  const result = renderCreditEmail({
    type: "issued",
    settings: { issuedMessage: LEGACY_DEFAULT_ISSUED_MESSAGE },
    data: {
      shopName: "North Store",
      creditAmount: "$25.00",
      rewardReason: "order #CF-1042",
      shopUrl: "https://north.example.com",
    },
  });

  assert.match(result.text, /reward for order #CF-1042/);
  assert.match(result.html, /reward for order #CF-1042/);
});

test("upgrades previously saved platform-branded defaults to concise white-label copy", () => {
  const result = renderCreditEmail({
    type: "issued",
    settings: {
      issuedSubject: "Your {{ credit_amount }} store credit is ready to use",
      issuedHeadline: "You've got store credit!",
      issuedMessage: PLATFORM_DEFAULT_ISSUED_MESSAGE,
      issuedCtaLabel: "Shop & use my credit",
    },
    data: {
      shopName: "North Store",
      creditAmount: "$25.00",
      storeCreditBalance: "$45.00",
      expiryDate: "January 17, 2027 at 06:26 PM (IST)",
      rewardReason: "order #CF-1042",
      shopUrl: "https://north.example.com",
    },
  });

  assert.match(result.text, /\$25\.00/);
  assert.equal(result.subject, "Your $25.00 reward is ready");
  assert.match(result.html, /A little extra for your next order/);
  assert.match(result.html, /Shop with your credit/);
  assert.match(result.text, /Current store credit balance/);
  assert.doesNotMatch(result.html, /Shopify|Pikmora Perks/i);
  assert.doesNotMatch(result.text, /Shopify|Pikmora Perks/i);
});

test("upgrades previously saved platform-branded reversal copy", () => {
  const result = renderCreditEmail({
    type: "reversed",
    settings: { reversalMessage: PLATFORM_DEFAULT_REVERSAL_MESSAGE },
    data: {
      shopName: "North Store",
      reversedAmount: "$2.50",
      refundReference: "#1042",
      shopUrl: "https://north.example.com",
    },
  });

  assert.match(result.text, /adjusted \$2\.50 from your store credit/);
  assert.doesNotMatch(result.html, /Shopify|Pikmora Perks/i);
  assert.doesNotMatch(result.text, /Shopify|Pikmora Perks/i);
});


test("Custom email is recommended and default store email is not described as recommended", () => {
  const route = readFileSync(new URL("../app/routes/app.notifications.tsx", import.meta.url), "utf8");
  assert.ok(route.includes('<span>How should reward emails be sent?</span>'));
  assert.ok(route.includes('<option value="CREDITFLOW_CUSTOM" disabled={!data.customEmailEntitled}>Custom email (Recommended)</option>'));
  assert.ok(route.includes('<option value="SHOPIFY_NATIVE">Default store email</option>'));
  assert.ok(route.includes("Authenticate your domain below before custom delivery starts."));
  assert.ok(!route.includes("Shopify notifications (recommended)"));
  assert.ok(!route.includes("Shopify + custom branded email"));
});

test("custom email preview uses store-owned branding and platform-neutral balance wording", () => {
  const route = readFileSync(new URL("../app/routes/app.notifications.tsx", import.meta.url), "utf8");
  const start = route.indexOf('{custom?(');
  const end = route.indexOf('):(\n              <div className="re-native-preview"');
  assert.ok(start >= 0 && end > start);
  const customPreview = route.slice(start, end);
  assert.ok(customPreview.includes("Current store credit balance"));
  assert.ok(customPreview.includes("PREVIEW_VALUES.shop_name"));
  assert.ok(customPreview.includes("You received this email because a reward was added to your account."));
  assert.ok(!customPreview.includes("Store credit is managed securely by Shopify."));
  assert.ok(!customPreview.includes("Pikmora Perks"));
  assert.ok(customPreview.includes("Live amounts, balances and expiry dates are added when the email is sent."));
});

test("rejects unsupported email type and unsafe logo urls", () => {
  assert.throws(
    () => renderCreditEmail({ type: "refund", settings, data: {} }),
    /Unsupported credit email type/,
  );

  const result = renderCreditEmail({
    type: "issued",
    settings: { logoUrl: "http://insecure.example/logo.png" },
    data: { shopName: "Store", shopUrl: "https://store.example" },
  });
  assert.equal(result.html.includes("<img"), false);
});

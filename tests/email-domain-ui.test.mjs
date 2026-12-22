import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const route = readFileSync(new URL("../app/routes/app.notifications.tsx", import.meta.url), "utf8");
const styles = readFileSync(new URL("../app/styles/reward-emails.css", import.meta.url), "utf8");
const domainAction = readFileSync(new URL("../app/routes/api.email-domain.ts", import.meta.url), "utf8");
const previewAction = readFileSync(new URL("../app/routes/api.email-preview.ts", import.meta.url), "utf8");
const emailService = readFileSync(new URL("../app/services/email-notifications.server.ts", import.meta.url), "utf8");

test("Custom email is the recommended option and default email is not recommended", () => {
  assert.match(route, /<option value="CREDITFLOW_CUSTOM"[^>]*>Custom email \(Recommended\)<\/option>/);
  assert.match(route, /<option value="SHOPIFY_NATIVE">Default store email<\/option>/);
  assert.doesNotMatch(route, /Shopify notifications \(recommended\)/i);
});

test("Domain authentication is shown directly after the delivery choice", () => {
  const mode = route.indexOf("re-mode-section");
  const domain = route.indexOf('aria-label="Domain authentication"');
  const preferences = route.indexOf("Automated email preferences");
  assert.ok(mode >= 0 && domain > mode && preferences > domain);
  assert.match(route, /Authenticate your domain/);
  assert.match(route, /A consistent sender helps customers recognise your rewards and builds trust/);
});

test("DNS setup names actual record types and shows provider fields in a table without step numbering", () => {
  assert.ok(route.includes("DNS records to configure"));
  assert.ok(route.includes("Add {article} {recordType} record for {recordPurpose}"));
  for (const heading of ["Type", "Host", "Value", "TTL", "Priority"]) {
    assert.ok(route.includes("<th>" + heading + "</th>"), "missing DNS table heading: " + heading);
  }
  assert.ok(route.includes("Namecheap: Mail Settings → Custom MX"));
  assert.ok(route.includes("scroll to Mail Settings and select Custom MX"));
  assert.ok(route.includes("Keep any existing MX entries required by your current mailbox service"));
  assert.doesNotMatch(route, /In Advanced DNS → Host Records, choose <b>MX Record/);
  assert.doesNotMatch(route, /Step 1/);
  assert.ok(route.includes("Connected"));
  assert.ok(route.includes("Pending"));
  assert.ok(route.includes('label="Copy"'));
  assert.ok(route.includes('label="Copy all DNS records"'));
  assert.match(route, /window\.setInterval/);
  assert.match(route, /},60000\)/);
  assert.ok(styles.includes(".re-domain-table"));
  assert.ok(styles.includes(".re-domain-record-status.is-connected"));
});
test("Automatic DNS setup is not presented as available without registrar integration", () => {
  assert.match(route, /Auto setup · Coming soon/);
  assert.match(route, /Automatic DNS changes require a secure connection to your DNS provider/);
  assert.match(route, /disabled title="Automatic DNS changes/);
});


test("customer reply inbox must be verified before it can receive replies", () => {
  assert.match(route, /Customer reply inbox/);
  assert.match(route, /Send verification code/);
  assert.match(route, /6-digit verification code/);
  assert.match(route, /Verify inbox/);
  assert.match(route, /A random or mistyped address cannot be activated without access to its inbox/);
  assert.match(domainAction, /send-reply-to-code/);
  assert.match(domainAction, /verify-reply-to-code/);
  assert.match(domainAction, /replyToVerificationExpiresAt/);
  assert.match(domainAction, /replyToVerificationAttemptCount/);
  assert.match(domainAction, /Too many incorrect attempts/);
  assert.match(emailService, /replyToEmailVerifiedAt instanceof Date/);
  assert.match(emailService, /sendReplyToVerificationEmail/);
  assert.match(route, /From display name/);
  assert.match(route, /does not control where replies are delivered/);
  assert.doesNotMatch(route, /Where should customer replies go\?/);
});

test("test-email UI explains that provider acceptance is not proof of delivery", () => {
  assert.match(route, /Send to \(your test inbox\)/);
  assert.match(route, /Provider acceptance does not guarantee final delivery/);
  assert.match(previewAction, /safeEmailError/);
  assert.match(previewAction, /providerMessage/);
  assert.match(previewAction, /restricted test sender/);
});

test("merchant email sending provisions and uses domain-scoped keys rather than the global sending key", () => {
  assert.match(domainAction, /ensureMerchantResendSendingKey\(db, shop/);
  assert.match(previewAction, /ensureMerchantResendSendingKey\(db, shop/);
  assert.match(emailService, /getMerchantResendSendingApiKey\(notification\.shop, settings\)/);
  assert.doesNotMatch(emailService, /process\.env\.RESEND_API_KEY/);
  assert.match(domainAction, /sendingKeyReady/);
});

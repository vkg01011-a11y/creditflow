import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const route = readFileSync(new URL("../app/routes/app.notifications.tsx", import.meta.url), "utf8");
const styles = readFileSync(new URL("../app/styles/reward-emails.css", import.meta.url), "utf8");

test("Custom email is the recommended option and default email is not recommended", () => {
  assert.match(route, /<option value="CREDITFLOW_CUSTOM"[^>]*>Custom email \(Recommended\)<\/option>/);
  assert.match(route, /<option value="SHOPIFY_NATIVE">Default store email<\/option>/);
  assert.doesNotMatch(route, /Shopify notifications \(recommended\)/i);
});

test("Domain authentication is shown directly after the delivery choice", () => {
  const mode = route.indexOf('className="re-mode-section"');
  const domain = route.indexOf('aria-label="Domain authentication"');
  const preferences = route.indexOf("Automated email preferences");
  assert.ok(mode >= 0 && domain > mode && preferences > domain);
  assert.match(route, /Authenticate your domain/);
  assert.match(route, /A consistent sender helps customers recognise your rewards and builds trust/);
});

test("DNS setup exposes per-record status and copy actions", () => {
  assert.match(route, /DNS connection progress/);
  assert.match(route, /Connected/);
  assert.match(route, /Pending/);
  assert.match(route, /Copy host/);
  assert.match(route, /Copy value/);
  assert.match(route, /Copy all DNS records/);
  assert.match(route, /window\.setInterval/);
  assert.match(route, /},60000\)/);
  assert.match(styles, /\.re-domain-record-status\.is-connected/);
});

test("Automatic DNS setup is not presented as available without registrar integration", () => {
  assert.match(route, /Auto setup · Coming soon/);
  assert.match(route, /Automatic DNS changes require a secure connection to your DNS provider/);
  assert.match(route, /disabled title="Automatic DNS changes/);
});

import assert from "node:assert/strict";
import test from "node:test";
import {
  buildBimiDnsRecord,
  evaluateBimiTxtRecords,
  evaluateDmarcTxtRecords,
  normalizeBimiAssetUrl,
} from "../app/domain/bimi.mjs";

test("BIMI logo URL must be public HTTPS SVG", () => {
  assert.equal(
    normalizeBimiAssetUrl("https://cdn.example.com/brand/logo.svg"),
    "https://cdn.example.com/brand/logo.svg",
  );
  assert.throws(() => normalizeBimiAssetUrl("http://cdn.example.com/logo.svg"), /HTTPS/);
  assert.throws(() => normalizeBimiAssetUrl("https://cdn.example.com/logo.png"), /SVG/);
  assert.throws(() => normalizeBimiAssetUrl("https://user:pass@cdn.example.com/logo.svg"), /HTTPS/);
});

test("BIMI certificate URL is optional, but must be a public HTTPS PEM URL when supplied", () => {
  assert.equal(
    normalizeBimiAssetUrl("https://cdn.example.com/certs/brand.pem", "certificate"),
    "https://cdn.example.com/certs/brand.pem",
  );
  assert.throws(() => normalizeBimiAssetUrl("https://cdn.example.com/certs/brand.crt", "certificate"), /\.pem/);
});

test("BIMI DNS record uses the verified sending domain and omits certificate tag when not supplied", () => {
  assert.deepEqual(
    buildBimiDnsRecord("mail.example.com", "https://cdn.example.com/logo.svg"),
    {
      host: "default._bimi.mail.example.com",
      value: "v=BIMI1; l=https://cdn.example.com/logo.svg",
    },
  );
  assert.deepEqual(
    buildBimiDnsRecord("mail.example.com", "https://cdn.example.com/logo.svg", "https://cdn.example.com/brand.pem"),
    {
      host: "default._bimi.mail.example.com",
      value: "v=BIMI1; l=https://cdn.example.com/logo.svg; a=https://cdn.example.com/brand.pem",
    },
  );
});

test("DMARC passes only when policy is enforced for all messages", () => {
  assert.equal(evaluateDmarcTxtRecords(["v=DMARC1; p=quarantine; pct=100"]).status, "pass");
  assert.equal(evaluateDmarcTxtRecords(["v=DMARC1; p=reject; pct=100; sp=quarantine"]).status, "pass");
  assert.equal(evaluateDmarcTxtRecords(["v=DMARC1; p=none; pct=100"]).status, "needs_enforcement");
  assert.equal(evaluateDmarcTxtRecords(["v=DMARC1; p=quarantine; pct=50"]).status, "needs_enforcement");
  assert.equal(evaluateDmarcTxtRecords([]).status, "missing");
});

test("BIMI DNS record must match the saved logo and certificate URLs", () => {
  const expected = {
    logoUrl: "https://cdn.example.com/logo.svg",
    certificateUrl: "https://cdn.example.com/brand.pem",
  };
  assert.equal(
    evaluateBimiTxtRecords(
      ["v=BIMI1; l=https://cdn.example.com/logo.svg; a=https://cdn.example.com/brand.pem"],
      expected,
    ).status,
    "pass",
  );
  assert.equal(
    evaluateBimiTxtRecords(
      ["v=BIMI1; l=https://cdn.example.com/other.svg; a=https://cdn.example.com/brand.pem"],
      expected,
    ).status,
    "mismatch",
  );
  assert.equal(evaluateBimiTxtRecords([], expected).status, "missing");
});

test("email-domain BIMI setup is optional and independent of reward email sending", async () => {
  const { readFile } = await import("node:fs/promises");
  const route = await readFile(new URL("../app/routes/app.notifications.tsx", import.meta.url), "utf8");
  const preview = await readFile(new URL("../app/routes/api.email-preview.ts", import.meta.url), "utf8");
  assert.match(route, /Optional: brand logo in supported inboxes/);
  assert.match(route, /Not now/);
  assert.match(route, /bimiDismissed/);
  assert.match(route, /dismissBimiSetup/);
  assert.match(route, /BIMI setup is skipped/);
  assert.match(route, /BIMI is separate from email delivery/);
  const bimiAction = await readFile(new URL("../app/routes/api.bimi.ts", import.meta.url), "utf8");
  assert.match(bimiAction, /intent === "dismiss"/);
  assert.match(bimiAction, /bimiDismissed: true/);
  assert.match(preview, /sendCreditEmailPreview/);
  assert.doesNotMatch(preview, /bimiEnabled/);
});

import test from "node:test";
import assert from "node:assert/strict";
import { formatAccessLog } from "../scripts/safe-access-log.mjs";

test("access logs keep the route pathname and omit Shopify auth query values", () => {
  const log = formatAccessLog({
    method: "GET",
    originalUrl: "/app/analytics?admin_theme=admin-next&hmac=signature&id_token=session-token&session=session-id&shop=store.myshopify.com",
    statusCode: 200,
    durationMs: 4.1256,
  });

  assert.equal(log, "GET /app/analytics 200 - - 4.126 ms");
  assert.doesNotMatch(log, /signature|session-token|session-id|store\.myshopify\.com|admin_theme/);
});

test("access logs sanitize control characters and never fall back to a malformed request URL", () => {
  const log = formatAccessLog({
    method: "GET\nFORGED",
    originalUrl: "http://[invalid",
    statusCode: "500\nforged",
    durationMs: Number.NaN,
  });

  assert.equal(log, "GET?FORGED / --- - - 0.000 ms");
});

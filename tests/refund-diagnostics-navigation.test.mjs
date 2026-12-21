import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const shell = readFileSync(new URL("../app/routes/app.tsx", import.meta.url), "utf8");
const refunds = readFileSync(new URL("../app/routes/app.reversals.tsx", import.meta.url), "utf8");

test("refund diagnostics are no longer a main navigation item", () => {
  assert.doesNotMatch(shell, /<s-link href="\/app\/refund-reconciliation-diagnostics">/);
});

test("refund diagnostics are available from the Refunds page action", () => {
  assert.match(refunds, /href="\/app\/refund-reconciliation-diagnostics"/);
  assert.match(refunds, /Refund diagnostics/);
});

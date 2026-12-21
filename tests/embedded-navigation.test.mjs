import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const refunds = readFileSync(new URL("../app/routes/app.reversals.tsx", import.meta.url), "utf8");
const notifications = readFileSync(new URL("../app/routes/app.notifications.tsx", import.meta.url), "utf8");
const emailLogs = readFileSync(new URL("../app/routes/app.email-logs.tsx", import.meta.url), "utf8");

test("refund status cards use client-side embedded navigation", () => {
  assert.match(refunds, /import \{[^}]*\bLink\b[^}]*\} from "react-router"/);
  assert.match(refunds, /<Link[\s\S]*?className="cfr-stat-link"[\s\S]*?to=/);
  assert.doesNotMatch(refunds, /<a[^>]+href="\/app\/reversals/);
});

test("reward email tabs and pagination use client-side embedded navigation", () => {
  assert.match(notifications, /import \{\s*Link,/);
  assert.match(notifications, /<Link to="\/app\/email-logs"/);
  assert.match(emailLogs, /import \{ Form, Link, useLoaderData \} from "react-router"/);
  assert.match(emailLogs, /<Link to="\/app\/notifications"/);
  assert.match(emailLogs, /<Link to=\{nextPageUrl\}/);
  assert.doesNotMatch(emailLogs, /<a[^>]+href="\/app\//);
});

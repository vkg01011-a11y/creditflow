# @shopify/shopify-app-template-react-router

## 2026.12.28
- Add an explicit concurrent provisioning regression: simultaneous requests for the same merchant/domain must create only one Resend Sending Access key.
- Keep multi-merchant Resend credentials isolated by verified domain and authenticated shop; merchant tokens remain encrypted at rest, while the platform key is limited to domain/key administration and platform support sending.
- Add optional BIMI inbox branding without making it a prerequisite for custom reward email delivery.
- Fix BIMI DNS display rows to use non-label semantics so ESLint accessibility validation passes.
- GitHub Actions run #1037 passed all validation stages on staging commit `b548c309`; Render staging deployment `dep-dcl81b8n74is73cupoig` is live. Production remains untouched.
- GitHub Actions run #1038 passed on `f419a3af`: 323 automated tests passed, 23 skipped, all PostgreSQL integrations, typecheck, lint, production build, Shopify extension checks and Docker build passed. Concurrent per-merchant Resend key provisioning is regression-tested.
- Render staging web/worker deploys are live on `f419a3af`; pre-deploy migration and readiness checks succeeded, and the 08:50 UTC worker run completed successfully with no jobs claimed.
- Read-only staging audit found three enabled reward rules (₹1 fixed, 2% under a '10%' label, ₹100 fixed); pause/review before further live order tests. Twenty-five billing usage events and seven no-merchandise-line refund webhooks remain `REVIEW_REQUIRED` and must not be blindly retried.
- Staging Partner API billing credentials and support inbox are not configured; the offline session is missing `read_store_credit_account_transactions`. npm audit reports 41 total/7 production dependency findings, and Shopify CLI flags the promotional widget bundle at 11,953 B against a 10,000 B threshold.
- Staging evidence: one verified merchant domain and active scoped key; 12 unique Resend messages have signed sent/delivered events across issue, expiry and reversal. Second live merchant isolation and email-client rendering remain open.
- The staging offline Shopify session includes `read_all_orders` but lacks `read_store_credit_account_transactions`; reauthorization and authenticated Analytics acceptance remain open.

## 2026.12.01
- Make refund reversals depend on immutable grant snapshots, persist confirmed Shopify debit references before local finalization, and quarantine expired ambiguous reservations without replaying debits.
- Debit the exact saved Shopify Store Credit account from the grant and send legacy grants without that reference to manual review.
- Add refund reliability coverage for partial/out-of-order/full refunds, duplicate/concurrent processing, refund-before-fulfillment, insufficient credit, missing basis data, ambiguous timeouts and interrupted workers.
- Complete the branded transactional email lifecycle with linked confirmed reversal notices, exact currency formatting, safe HTML/text output, stable Resend idempotency and provider correlation tags.
- Fail closed on incomplete paginated Shopify collection membership for EXCLUDE reward rules; add page-two match and unavailable-page review regressions.
- Add privacy-safe Native Store Credit Analytics diagnostics (HTTP status, GraphQL codes and field paths only) and test that raw messages, account identifiers and request IDs are not exposed.
- Add PostgreSQL integration coverage for customer export, customer redaction and shop redaction.
- Add a database retry-claim test proving notification `firstAttemptAt` is initialized once and preserved across retries; add expiry-scan pagination, interruption recovery and schedule-reset tests.
- GitHub Actions run 316 passed the complete pipeline, including clean PostgreSQL migrations/integrations, full tests, typecheck, lint, production build and Docker build. Render staging web and worker are live at `e27ace0`; scheduled worker requests return HTTP 200 while idle.
- M1 code/CI/staging and M3/M4 code/database acceptance are recorded as accepted; live M1 order-history, M2 Analytics reconciliation, M3 Shopify refund debit and M4 Resend delivery remain explicit external acceptance gates.
- Add signed, idempotent Resend event processing for acceptance/delivery/failure/bounce/suppression; tie hashed permanent suppressions to the Shopify customer key so privacy redaction can remove them.
- Add provider delivery and reversal metadata migrations, normalize legacy `SENT` rows to acceptance-only evidence, and show all provider statuses in Operations.
- Add local M3/M4 tests; GitHub Actions run 269 passed clean PostgreSQL migrations/integrations and Docker build, and Render deployed `76dd2bf` to staging after the pre-deploy migration succeeded. Staging Resend webhook secret/registration, sender verification, real inbox delivery, and live Shopify refund reconciliation remain to be verified.
- Add a resumable merchant setup checklist with persisted shop-scoped completion, Shopify-granted scope verification, and read-only Store Credit access probes.
- Add the Setup navigation entry, accessible responsive onboarding styles and shared Pikmora design tokens.
- Improve first-reward template and reward-amount guidance while preserving paused-by-default rules.

## 2026.10.21
- Update `@shopify/shopify-app-react-router` to v4, which loads Polaris web components 2.x (`polaris-2.js`) by default. New apps render with the Admin Next look. To stay on Polaris 1.x, pass `polarisUrl="https://cdn.shopify.com/shopifycloud/polaris-1.js"` to both `AppProvider` and `shopifyApp`.
- Update `@shopify/polaris-types` to v2 so the `s-*` component types match the Polaris version loaded at runtime.

## 2026.09.23
- Update `@shopify/shopify-app-react-router` to v3 and `@shopify/shopify-app-session-storage-prisma` to v11. This picks up the new `polarisUrl` option on `AppProvider` and `shopifyApp` for choosing which polaris.js build to load.
- Remove the `embedded` prop from `AppProvider` in `app/routes/app.tsx`, which v2 removed.
- Remove the `/auth/login` route, which relied on `<AppProvider embedded={false}>`. The login form on the `_index` route now submits to its own `action`, which calls `shopify.login()` and shows any shop-domain error inline.
- Require Node.js 22.12 or later (v2 dropped Node.js 20) and move the `Dockerfile` to `node:22-alpine`.

## 2026.09.03
- [#280](https://github.com/Shopify/shopify-app-template-react-router/pull/280) - Pin the React Router family to 7.18.2. 7.18.3 tightened action-origin validation to compare the full origin, which made every action return `400 Bad Request` under `shopify app dev` and, in production, behind TLS-terminating proxies that forward to the app over plain HTTP (`react-router-serve` never enables Express `trust proxy`). Fixes [#279](https://github.com/Shopify/shopify-app-template-react-router/issues/279).
- [#280](https://github.com/Shopify/shopify-app-template-react-router/pull/280) - Force `qs` to `^6.16.0` to clear [CVE-2026-82562](https://github.com/advisories/GHSA-x5fp-wj9c-mxmx) and [CVE-2026-82417](https://github.com/advisories/GHSA-4mjr-xmp4-gh2g), which reach the app transitively through `@react-router/serve` → `express@4`.

## 2026.02.09
- Add declarative product metafield definition and demonstrate metafield usage in the product creation flow
- Add declarative metaobject definition and demonstrate metaobject upsert in the product creation flow

## 2026.01.08
- [#170](https://github.com/Shopify/shopify-app-template-react-router/pull/170) - Update React Router minimum version to v7.12.0

## 2025.12.11

- [#151](https://github.com/Shopify/shopify-app-template-react-router/pull/151) Update `@shopify/shopify-app-react-router` to v1.1.0 and `@shopify/shopify-app-session-storage-prisma` to v8.0.0, add refresh token fields (`refreshToken` and `refreshTokenExpires`) to Session model in Prisma schema, and adopt the `expiringOfflineAccessTokens` flag for enhanced security through token rotation. See [expiring vs non-expiring offline tokens](https://shopify.dev/docs/apps/build/authentication-authorization/access-tokens/offline-access-tokens#expiring-vs-non-expiring-offline-tokens) for more information.

## 2025.10.10

- [#95](https://github.com/Shopify/shopify-app-template-react-router/pull/95) Swap the product link for [admin intents](https://shopify.dev/docs/apps/build/admin/admin-intents).

## 2025.10.02

- [#81](https://github.com/Shopify/shopify-app-template-react-router/pull/81) Add shopify global to eslint for ui extensions

## 2025.10.01

- [#79](https://github.com/Shopify/shopify-app-template-react-router/pull/78) Update API version to 2025-10.
- [#77](https://github.com/Shopify/shopify-app-template-react-router/pull/77) Update `@shopify/shopify-app-react-router` to V1.
- [#73](https://github.com/Shopify/shopify-app-template-react-router/pull/73/files) Rename @shopify/app-bridge-ui-types to @shopify/polaris-types

## 2025.08.30

- [#70](https://github.com/Shopify/shopify-app-template-react-router/pull/70/files) Upgrade `@shopify/app-bridge-ui-types` from 0.2.1 to 0.3.1.

## 2025.08.17

- [#58](https://github.com/Shopify/shopify-app-template-react-router/pull/58) Update Shopify & React Router dependencies.  Use Shopify React Router in graphqlrc, not shopify-api
- [#57](https://github.com/Shopify/shopify-app-template-react-router/pull/57) Update Webhook API version in `shopify.app.toml` to `2025-07`
- [#56](https://github.com/Shopify/shopify-app-template-react-router/pull/56) Remove local CLI from package.json in favor of global CLI installation
- [#53](https://github.com/Shopify/shopify-app-template-react-router/pull/53) Add the Shopify Dev MCP to the template

## 2025.08.16

- [#52](https://github.com/Shopify/shopify-app-template-react-router/pull/52) Use `ApiVersion.July25` rather than `LATEST_API_VERSION` in `.graphqlrc`.

## 2025.07.24

- [14](https://github.com/Shopify/shopify-app-template-react-router/pull/14/files) Add [App Bridge web components](https://shopify.dev/docs/api/app-home/app-bridge-web-components) to the template.

## July 2025

Forked the [shopify-app-template repo](https://github.com/Shopify/shopify-app-template-remix)

# @shopify/shopify-app-template-remix

## 2025.03.18

-[#998](https://github.com/Shopify/shopify-app-template-remix/pull/998) Update to Vite 6

## 2025.03.01

- [#982](https://github.com/Shopify/shopify-app-template-remix/pull/982) Add Shopify Dev Assistant extension to the VSCode extension recommendations

## 2025.01.31

- [#952](https://github.com/Shopify/shopify-app-template-remix/pull/952) Update to Shopify App API v2025-01

## 2025.01.23

- [#923](https://github.com/Shopify/shopify-app-template-remix/pull/923) Update `@shopify/shopify-app-session-storage-prisma` to v6.0.0

## 2025.01.8

- [#923](https://github.com/Shopify/shopify-app-template-remix/pull/923) Enable GraphQL autocomplete for Javascript

## 2024.12.19

- [#904](https://github.com/Shopify/shopify-app-template-remix/pull/904) bump `@shopify/app-bridge-react` to latest
-
## 2024.12.18

- [875](https://github.com/Shopify/shopify-app-template-remix/pull/875) Add Scopes Update Webhook
## 2024.12.05

- [#910](https://github.com/Shopify/shopify-app-template-remix/pull/910) Install `openssl` in Docker image to fix Prisma (see [#25817](https://github.com/prisma/prisma/issues/25817#issuecomment-2538544254))
- [#907](https://github.com/Shopify/shopify-app-template-remix/pull/907) Move `@remix-run/fs-routes` to `dependencies` to fix Docker image build
- [#899](https://github.com/Shopify/shopify-app-template-remix/pull/899) Disable v3_singleFetch flag
- [#898](https://github.com/Shopify/shopify-app-template-remix/pull/898) Enable the `removeRest` future flag so new apps aren't tempted to use the REST Admin API.

## 2024.12.04

- [#891](https://github.com/Shopify/shopify-app-template-remix/pull/891) Enable remix future flags.

## 2024.11.26

- [888](https://github.com/Shopify/shopify-app-template-remix/pull/888) Update restResources version to 2024-10

## 2024.11.06

- [881](https://github.com/Shopify/shopify-app-template-remix/pull/881) Update to the productCreate mutation to use the new ProductCreateInput type

## 2024.10.29

- [876](https://github.com/Shopify/shopify-app-template-remix/pull/876) Update shopify-app-remix to v3.4.0 and shopify-app-session-storage-prisma to v5.1.5

## 2024.10.02

- [863](https://github.com/Shopify/shopify-app-template-remix/pull/863) Update to Shopify App API v2024-10 and shopify-app-remix v3.3.2

## 2024.09.18

- [850](https://github.com/Shopify/shopify-app-template-remix/pull/850) Removed "~" import alias

## 2024.09.17

- [842](https://github.com/Shopify/shopify-app-template-remix/pull/842) Move webhook processing to individual routes

## 2024.08.19

Replaced deprecated `productVariantUpdate` with `productVariantsBulkUpdate`

## v2024.08.06

Allow `SHOP_REDACT` webhook to process without admin context

## v2024.07.16

Started tracking changes and releases using calver

import type {
  HeadersFunction,
  LoaderFunctionArgs,
  ShouldRevalidateFunctionArgs,
} from "react-router";

import {
  Outlet,
  useLoaderData,
  useRouteError,
} from "react-router";

import { boundary } from "@shopify/shopify-app-react-router/server";
import { AppProvider } from "@shopify/shopify-app-react-router/react";
import { authenticate } from "../shopify.server";
import { getBillingStatus, getPlanSelectionUrl } from "../services/billing.server";

const STAGING_SERVICE_ID = "srv-dc2k6dd9fdbs73fuf0d0";
const TEST_SHOP = "creditflow-dev-vivek.myshopify.com";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin, session, redirect } = await authenticate.admin(request);
  const pathname = new URL(request.url).pathname;

  // Leave Plan & usage available so merchants can select or change a plan.
  // Once configured, every other app route requires an active Shopify plan.
  if (pathname !== "/app/billing") {
    try {
      const billing = await getBillingStatus(admin, session.shop);
      if (billing.configured && !billing.active) {
        return redirect(getPlanSelectionUrl(session.shop), { target: "_top" });
      }
    } catch (error) {
      if (error instanceof Response) throw error;
      // Keep core Store Credit automation available during Partner API outages.
      console.error("[CreditFlow] Could not verify app subscription", {
        shop: session.shop,
        errorName: error instanceof Error ? error.name : "UnknownError",
      });
    }
  }

  return {
    apiKey: process.env.SHOPIFY_API_KEY || "",
    // Expose the one-off diagnostic navigation only on this staging service
    // and the designated development shop. The route also enforces this guard.
    showRefundDiagnostics:
      process.env.RENDER_SERVICE_ID === STAGING_SERVICE_ID &&
      session.shop === TEST_SHOP,
  };
};

// The shell only provides the static Shopify API key. Each page loads its own
// shop-scoped data, so keep this loader out of in-app navigation revalidation.
export const shouldRevalidate = ({
  currentUrl,
  nextUrl,
  defaultShouldRevalidate,
}: ShouldRevalidateFunctionArgs) => {
  const isAdminAppPath = (pathname: string) =>
    pathname === "/app" || pathname.startsWith("/app/");
  const staysInsideAdminApp =
    isAdminAppPath(currentUrl.pathname) &&
    isAdminAppPath(nextUrl.pathname);

  const entersOrLeavesBilling = currentUrl.pathname === "/app/billing" || nextUrl.pathname === "/app/billing";
  return staysInsideAdminApp && !entersOrLeavesBilling ? false : defaultShouldRevalidate;
};

export default function App() {
  const { apiKey, showRefundDiagnostics } = useLoaderData<typeof loader>();

  return (
    <AppProvider apiKey={apiKey}>
      <header className="pp-brand-header" aria-label="Pikmora Perks">
        <img src="/branding/pikmora-perks.png" alt="" width="40" height="40" />
        <span className="pp-brand-copy">
          <span className="pp-brand-parent">Pikmora · PP</span>
          <strong>Pikmora Perks</strong>
          <span className="pp-brand-tagline">Rewards. Retention. Repeat.</span>
        </span>
      </header>
      <s-app-nav>
        <s-link href="/app">Overview</s-link>
        <s-link href="/app/automations">Rewards</s-link>
        <s-link href="/app/notifications">Reward Emails</s-link>
        <s-link href="/app/promotional-widgets">Widgets</s-link>
        <s-link href="/app/analytics">Transactions</s-link>
        <s-link href="/app/reversals">Refunds</s-link>
        <s-link href="/app/settings">Settings</s-link>
        {showRefundDiagnostics ? (
          <s-link href="/app/refund-reconciliation-diagnostics">Refund diagnostics</s-link>
        ) : null}
      </s-app-nav>

      <Outlet />
    </AppProvider>
  );
}

export function ErrorBoundary() {
  return boundary.error(useRouteError());
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};

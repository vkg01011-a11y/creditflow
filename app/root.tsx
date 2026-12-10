import { Links, Meta, Outlet, Scripts, ScrollRestoration } from "react-router";
import type { HeadersFunction, MetaFunction } from "react-router";
import "./styles/creditflow-ui.css";
import "./styles/dashboard-refresh.css";

const STAGING_RENDER_SERVICE_ID = "srv-dc2k6dd9fdbs73fuf0d0";
const clientBuildCommit = __APP_BUILD_COMMIT__ || "unknown";

export const loader = async () => null;

export const headers: HeadersFunction = () => {
  const responseHeaders = new Headers();
  if (process.env.RENDER_SERVICE_ID === STAGING_RENDER_SERVICE_ID) {
    responseHeaders.set("Cache-Control", "no-store, max-age=0, must-revalidate");
    responseHeaders.set("Pragma", "no-cache");
  }
  return responseHeaders;
};

export const meta: MetaFunction = () => [
  { title: "Pikmora Perks | Rewards. Retention. Repeat." },
];

export default function App() {
  return (
    <html lang="en">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width,initial-scale=1" />
        <link rel="icon" type="image/png" href="/branding/pikmora-perks.png" />
        <link rel="preconnect" href="https://cdn.shopify.com/" />
        <link
          rel="stylesheet"
          href="https://cdn.shopify.com/static/fonts/inter/v4/styles.css"
        />
        <Meta />
        <Links />
      </head>
      <body>
        <span hidden aria-hidden="true" data-build-revision={clientBuildCommit} />
        <Outlet />
        <ScrollRestoration />
        <Scripts />
      </body>
    </html>
  );
}

import { Links, Meta, Outlet, Scripts, ScrollRestoration } from "react-router";
import { readClientBuildVerification } from "./services/build-info.server";
import type { HeadersFunction, MetaFunction } from "react-router";
import "./styles/creditflow-ui.css";
import "./styles/dashboard-refresh.css";

const STAGING_RENDER_SERVICE_ID = "srv-dc2k6dd9fdbs73fuf0d0";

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

function shortCommit(value: string) {
  return value && value !== "unknown" ? value.slice(0, 8) : "unknown";
}

export default function App() {
  const buildInfo = useLoaderData<typeof loader>();
  // This constant is intentionally referenced in the client component so the
  // SHA is embedded in the browser bundle, not only the server loader bundle.
  const compiledClientCommit = __APP_BUILD_COMMIT__ || "unknown";
  const clientBundleMatchesServer =
    buildInfo.frontendBundleVerified &&
    compiledClientCommit !== "unknown" &&
    compiledClientCommit === buildInfo.frontendCommit;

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
        <Outlet />
        <ScrollRestoration />
        <Scripts />
      </body>
    </html>
  );
}

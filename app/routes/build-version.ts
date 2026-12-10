import type { LoaderFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import { readClientBuildVerification } from "../services/build-info.server";

const EXPECTED_STAGING_ORIGIN = "https://creditflow-staging-web.onrender.com";
const EXPECTED_STAGING_SERVICE_ID = "srv-dc2k6dd9fdbs73fuf0d0";
const SHOPIFY_CONFIG_APPLICATION_URL = "https://creditflow-staging-web.onrender.com";
const SHOPIFY_CONFIG_CLIENT_ID = "cdf8254d863fe585eb72dbd78a68b732";

function originOf(value: string | undefined) {
  if (!value) return null;
  try {
    return new URL(value).origin;
  } catch {
    return null;
  }
}

export const loader = async ({ request }: LoaderFunctionArgs) => {
  await authenticate.admin(request);
  if (process.env.RENDER_SERVICE_ID !== EXPECTED_STAGING_SERVICE_ID) {
    return new Response("Not found", {
      status: 404,
      headers: {
        "Cache-Control": "no-store, max-age=0, must-revalidate",
        "X-Content-Type-Options": "nosniff",
      },
    });
  }

  const buildVerification = await readClientBuildVerification();
  const frontendBuildCommit = buildVerification?.commit || __APP_BUILD_COMMIT__ || "unknown";
  const frontendAssetVerified =
    buildVerification?.verified === true &&
    buildVerification.commit === frontendBuildCommit &&
    frontendBuildCommit !== "unknown";
  const serverCommit = process.env.RENDER_GIT_COMMIT || "unknown";
  const shopifyAppUrl = process.env.SHOPIFY_APP_URL || null;
  const renderExternalUrl = process.env.RENDER_EXTERNAL_URL || null;
  const renderServiceId = process.env.RENDER_SERVICE_ID || null;
  const renderBranch = process.env.RENDER_GIT_BRANCH || null;
  const requestUrl = new URL(request.url);

  return Response.json(
    {
      app: "Pikmora Perks",
      environment: renderServiceId === EXPECTED_STAGING_SERVICE_ID ? "staging" : "unknown",
      nodeEnvironment: process.env.NODE_ENV || "unknown",
      frontendBuildCommit,
      serverCommit,
      frontendMatchesServer: frontendAssetVerified && frontendBuildCommit === serverCommit,
      frontendAssetVerification: {
        verified: frontendAssetVerified,
        serviceId: buildVerification?.serviceId || null,
        clientAssetsContainingCommit: buildVerification?.clientAssetsContainingCommit || [],
        serverBundleContainsCommit: buildVerification?.serverBundleContainsCommit === true,
        verifiedAt: buildVerification?.verifiedAt || null,
      },
      render: {
        serviceId: renderServiceId,
        serviceName: process.env.RENDER_SERVICE_NAME || null,
        branch: renderBranch,
        externalUrl: renderExternalUrl,
        externalUrlMatchesStaging: originOf(renderExternalUrl || undefined) === EXPECTED_STAGING_ORIGIN,
        isExpectedStagingService: renderServiceId === EXPECTED_STAGING_SERVICE_ID,
      },
      shopify: {
        runtimeAppUrl: shopifyAppUrl,
        runtimeAppUrlMatchesStaging: originOf(shopifyAppUrl || undefined) === EXPECTED_STAGING_ORIGIN,
        sourceConfigApplicationUrl: SHOPIFY_CONFIG_APPLICATION_URL,
        sourceConfigEmbedded: true,
        runtimeApiKeyMatchesSourceConfig: process.env.SHOPIFY_API_KEY === SHOPIFY_CONFIG_CLIENT_ID,
      },
      request: {
        host: request.headers.get("host") || requestUrl.host,
        origin: requestUrl.origin,
      },
      caching: {
        diagnosticResponse: "no-store, max-age=0, must-revalidate",
        documentResponses: "no-store, max-age=0, must-revalidate",
        fingerprintedBuildAssets: "1 year, immutable (content-hashed filenames)",
        serviceWorker: "No service worker is registered by the application source.",
      },
      generatedAt: new Date().toISOString(),
    },
    {
      headers: {
        "Cache-Control": "no-store, max-age=0, must-revalidate",
        Pragma: "no-cache",
        Expires: "0",
        "X-Pikmora-Build-Commit": serverCommit,
        "X-Pikmora-Frontend-Build": frontendBuildCommit,
        "X-Content-Type-Options": "nosniff",
      },
    },
  );
};

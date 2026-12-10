import { useLoaderData } from "react-router";
import type { LoaderFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import { readClientBuildVerification } from "../services/build-info.server";

const STAGING_SERVICE_ID = "srv-dc2k6dd9fdbs73fuf0d0";

function shortCommit(value: string) {
  return value && value !== "unknown" ? value.slice(0, 8) : "unknown";
}

export async function loader({ request }: LoaderFunctionArgs) {
  await authenticate.admin(request);
  if (process.env.RENDER_SERVICE_ID !== STAGING_SERVICE_ID) throw new Response("Not found", { status: 404 });
  const verification = await readClientBuildVerification();
  const serverCommit = process.env.RENDER_GIT_COMMIT || "unknown";
  const frontendCommit = verification?.commit || __APP_BUILD_COMMIT__ || "unknown";
  const verified = verification?.verified === true && verification.commit === frontendCommit && frontendCommit !== "unknown";
  return {
    service: process.env.RENDER_SERVICE_NAME || "creditflow-staging-web",
    branch: process.env.RENDER_GIT_BRANCH || "unknown",
    serverCommit,
    frontendCommit,
    verified,
    matches: verified && frontendCommit === serverCommit,
    verificationTime: verification?.verifiedAt || null,
  };
}

export default function DeveloperDiagnostics() {
  const data = useLoaderData<typeof loader>();
  return (
    <s-page heading="Developer diagnostics">
      <main style={{ maxWidth: "900px", margin: "24px auto", padding: "0 20px" }}>
        <s-banner tone="info" heading="Staging environment only">
          Build information is visible only to authenticated Shopify staff on the staging service. It is not shown in the normal merchant interface.
        </s-banner>
        <s-section heading="Deployment">
          <s-box padding="base" border="base" borderRadius="base">
            <s-stack direction="block" gap="tight">
              <s-text type="strong">Service</s-text>
              <s-paragraph>{data.service}</s-paragraph>
              <s-text type="strong">Branch</s-text>
              <s-paragraph>{data.branch}</s-paragraph>
              <s-text type="strong">Server commit</s-text>
              <s-paragraph>{data.serverCommit} ({shortCommit(data.serverCommit)})</s-paragraph>
              <s-text type="strong">Frontend commit</s-text>
              <s-paragraph>{data.frontendCommit} ({shortCommit(data.frontendCommit)})</s-paragraph>
              <s-badge tone={data.verified ? "success" : "warning"}>{data.verified ? "Frontend bundle verified" : "Frontend bundle not verified"}</s-badge>
              <s-badge tone={data.matches ? "success" : "warning"}>{data.matches ? "Frontend and server match" : "Frontend and server differ"}</s-badge>
              {data.verificationTime ? <s-paragraph>Verified at {data.verificationTime}</s-paragraph> : null}
            </s-stack>
          </s-box>
        </s-section>
      </main>
    </s-page>
  );
}

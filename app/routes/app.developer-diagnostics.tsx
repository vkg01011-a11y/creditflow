import { useLoaderData } from "react-router";
import type { LoaderFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import { readClientBuildVerification } from "../services/build-info.server";
import { hasDeveloperEmailTestAccess } from "../services/billing.server";
import { getResendDomainQuotaSummary } from "../services/email-domains.server";

const STAGING_SERVICE_ID = "srv-dc2k6dd9fdbs73fuf0d0";

function shortCommit(value: string) {
  return value && value !== "unknown" ? value.slice(0, 8) : "unknown";
}

export async function loader({ request }: LoaderFunctionArgs) {
  const { admin, session } = await authenticate.admin(request);
  if (process.env.RENDER_SERVICE_ID !== STAGING_SERVICE_ID) throw new Response("Not found", { status: 404 });
  if (!(await hasDeveloperEmailTestAccess(admin, session.shop))) throw new Response("Not found", { status: 404 });
  const verification = await readClientBuildVerification();
  const serverCommit = process.env.RENDER_GIT_COMMIT || "unknown";
  const frontendCommit = verification?.commit || __APP_BUILD_COMMIT__ || "unknown";
  const verified = verification?.verified === true && verification.commit === frontendCommit && frontendCommit !== "unknown";
  let resendDomainQuota = null;
  let resendDomainQuotaError = null;
  try {
    resendDomainQuota = await getResendDomainQuotaSummary();
  } catch (error) {
    resendDomainQuotaError = error instanceof Error ? error.message : "Resend domain usage is unavailable.";
  }
  return {
    service: process.env.RENDER_SERVICE_NAME || "creditflow-staging-web",
    branch: process.env.RENDER_GIT_BRANCH || "unknown",
    serverCommit,
    frontendCommit,
    verified,
    matches: verified && frontendCommit === serverCommit,
    verificationTime: verification?.verifiedAt || null,
    resendDomainQuota,
    resendDomainQuotaError,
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
            <s-stack direction="block">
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
        <s-section heading="Shared Resend domain quota">
          <s-box padding="base" border="base" borderRadius="base">
            <s-stack direction="block">
              {data.resendDomainQuota ? (
                <>
                  <s-text type="strong">Resend account domains: {data.resendDomainQuota.used} / {data.resendDomainQuota.limit ?? "Unlimited"}</s-text>
                  <s-paragraph>Provider-reported domain limit: {data.resendDomainQuota.providerLimit ?? "No fixed cap"}</s-paragraph>
                  {data.resendDomainQuota.internalLimit !== null ? <s-paragraph>Pikmora internal safety cap: {data.resendDomainQuota.internalLimit}</s-paragraph> : null}
                  {data.resendDomainQuota.remaining !== null ? <s-paragraph>{data.resendDomainQuota.remaining} domain slot(s) remaining.</s-paragraph> : <s-paragraph>No fixed domain cap is currently reported.</s-paragraph>}
                  <s-badge tone={data.resendDomainQuota.isAtLimit ? "warning" : data.resendDomainQuota.usagePercent !== null && data.resendDomainQuota.usagePercent >= 80 ? "warning" : "success"}>
                    {data.resendDomainQuota.isAtLimit ? "Domain capacity reached" : data.resendDomainQuota.usagePercent !== null && data.resendDomainQuota.usagePercent >= 80 ? "Approaching domain limit" : "Capacity available"}
                  </s-badge>
                </>
              ) : (
                <>
                  <s-badge tone="warning">Usage unavailable</s-badge>
                  <s-paragraph>{data.resendDomainQuotaError || "Resend domain usage could not be retrieved."}</s-paragraph>
                </>
              )}
              <s-paragraph>
                This reads the actual domain usage and limit from Resend&apos;s account Usage API, including domains registered outside Pikmora. The optional RESEND_DOMAIN_LIMIT setting applies a lower Pikmora safety cap; it cannot raise the provider&apos;s limit.
              </s-paragraph>
            </s-stack>
          </s-box>
        </s-section>
      </main>
    </s-page>
  );
}

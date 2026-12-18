import "@shopify/ui-extensions/preact";
import { render } from "preact";
import { useEffect, useState } from "preact/hooks";

const API_URL = "https://creditflow-staging-web.onrender.com/api/promotional-widgets?surface=CUSTOMER_PROFILE";

export default function extension() {
  render(<CustomerProfilePromotionalWidget />, document.body);
}

function CustomerProfilePromotionalWidget() {
  const [widget, setWidget] = useState(null);

  useEffect(() => {
    let disposed = false;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);

    async function load() {
      try {
        const token = await shopify.sessionToken.get();
        const response = await fetch(API_URL, {
          method: "POST",
          headers: {
            Authorization: "Bearer " + token,
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          body: JSON.stringify({ placement: "CUSTOMER_PROFILE" }),
          signal: controller.signal,
        });

        if (!response.ok) throw new Error("Unable to load Store Credit information.");
        const result = await response.json();
        const nextWidget = result?.widgets?.[0] ?? null;
        if (!disposed) setWidget(nextWidget);
      } catch {
        if (!disposed) setWidget(null);
      } finally {
        clearTimeout(timeout);
      }
    }

    void load();
    return () => {
      disposed = true;
      controller.abort();
      clearTimeout(timeout);
    };
  }, []);

  if (!widget) return null;

  const headline = String(widget.profileHeadline || widget.headline || "Store Credit rewards");
  const message = String(
    widget.profileMessage ||
    widget.message ||
    "Earn Shopify Store Credit on eligible purchases. Rewards are issued after order fulfilment.",
  );

  return (
    <s-stack direction="block" gap="base">
      <s-heading>{headline}</s-heading>
      <s-text>{message}</s-text>
      {widget.supportingText ? <s-text color="subdued">{String(widget.supportingText)}</s-text> : null}
      {widget.termsAndConditions ? <s-text color="subdued">{String(widget.termsAndConditions)}</s-text> : null}
      {widget.ctaLabel && widget.ctaUrl ? (
        <s-link href={String(widget.ctaUrl)}>{String(widget.ctaLabel)}</s-link>
      ) : null}
    </s-stack>
  );
}

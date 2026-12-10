import "@shopify/ui-extensions/preact";
import { render } from "preact";
import { useEffect, useState } from "preact/hooks";

const API_URL = "https://creditflow-staging-web.onrender.com/api/promotional-widgets?surface=CUSTOMER_PROFILE";

export default function extension() {
  render(<CustomerAccountPromotionalWidget />, document.body);
}

function CustomerAccountPromotionalWidget() {
  const [widgets, setWidgets] = useState([]);
  const [unavailable, setUnavailable] = useState(false);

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

        if (!response.ok) throw new Error("Unable to load the Store Credit message.");
        const result = await response.json();

        if (!disposed) {
          setWidgets(Array.isArray(result.widgets) ? result.widgets : []);
          setUnavailable(false);
        }
      } catch {
        if (!disposed) {
          setWidgets([]);
          setUnavailable(true);
        }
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

  if (unavailable) {
    return <s-text color="subdued" type="small">Store Credit information is temporarily unavailable.</s-text>;
  }
  const widget = widgets[0];
  if (!widget) return null;

  const accountMessage = String(widget.profileMessage || "Earn Store Credit on your next eligible purchase.")
    .replace(/\s+/g, " ")
    .trim();
  const compactMessage = accountMessage.length > 88
    ? accountMessage.slice(0, 85).trimEnd() + "…"
    : accountMessage;

  return (
    <s-box
      padding="small"
      background="subdued"
      border="base"
      borderRadius="small"
      accessibilityLabel="Store Credit reward information"
    >
      <s-paragraph>
        <s-text type="strong">{compactMessage}</s-text>
      </s-paragraph>
      {widget.supportingText ? <s-text color="subdued" type="small">{String(widget.supportingText).trim()}</s-text> : null}
    </s-box>
  );
}

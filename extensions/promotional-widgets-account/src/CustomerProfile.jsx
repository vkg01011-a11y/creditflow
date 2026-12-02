
import "@shopify/ui-extensions/preact";
import { render } from "preact";
import { useEffect, useState } from "preact/hooks";

export default function extension() {
  render(<CustomerAccountPromotionalWidget />, document.body);
}

function CustomerAccountPromotionalWidget() {
  const [widgets, setWidgets] = useState([]);
  const [unavailable, setUnavailable] = useState(false);

  useEffect(() => {
    let disposed = false;
    async function load() {
      try {
        const token = await shopify.sessionToken.get();
        const response = await fetch(
          "https://creditflow-staging-web.onrender.com/api/promotional-widgets?surface=CUSTOMER_PROFILE",
          {
            method: "POST",
            headers: {
              "Authorization": "Bearer " + token,
              "Content-Type": "application/json",
              "Accept": "application/json",
            },
            body: JSON.stringify({
              placement: "CUSTOMER_PROFILE",
              widgetId: shopify.settings.value?.widget_id || "",
            }),
          },
        );
        if (!response.ok) throw new Error("Unable to load the Store Credit message.");
        const result = await response.json();
        if (!disposed) {
          setWidgets(Array.isArray(result.widgets) ? result.widgets : []);
          setUnavailable(false);
        }
      } catch (error) {
        if (!disposed) {
          setWidgets([]);
          setUnavailable(true);
        }
      }
    }
    void load();
    return () => { disposed = true; };
  }, []);

  if (unavailable) return <s-text color="subdued">Reward information is temporarily unavailable. Store Credit is confirmed after fulfilment.</s-text>;
  if (!widgets.length) return null;

  return (
    <s-stack direction="block" gap="base">
      {widgets.map((widget) => (
        <s-section key={widget.id} heading={widget.profileHeadline}>
          <s-stack direction="block" gap="small">
            {widget.description ? <s-text>{widget.description}</s-text> : null}
            <s-text>{widget.profileMessage}</s-text>
            {widget.supportingText ? <s-text>{widget.supportingText}</s-text> : null}
            {widget.termsAndConditions ? <s-text color="subdued">{widget.termsAndConditions}</s-text> : null}
            {widget.ctaLabel && widget.ctaUrl ? <s-link href={widget.ctaUrl} target="_blank">{widget.ctaLabel}</s-link> : null}
            <s-text color="subdued">There is no cart estimate on this page. Your reward depends on the active rules and becomes available after an eligible order is fulfilled.</s-text>
          </s-stack>
        </s-section>
      ))}
    </s-stack>
  );
}

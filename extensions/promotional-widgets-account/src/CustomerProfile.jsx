
import "@shopify/ui-extensions/preact";
import { render } from "preact";
import { useEffect, useState } from "preact/hooks";

export default function extension() {
  render(<CustomerAccountPromotionalWidget />, document.body);
}

function CustomerAccountPromotionalWidget() {
  const [widgets, setWidgets] = useState([]);

  useEffect(() => {
    let disposed = false;
    async function load() {
      try {
        const token = await shopify.sessionToken.get();
        const response = await fetch(
          "https://" + shopify.shop.myshopifyDomain + "/apps/pikmora-perks?surface=CUSTOMER_PROFILE",
          {
            method: "POST",
            headers: {
              "Authorization": "Bearer " + token,
              "Content-Type": "application/json",
              "Accept": "application/json",
            },
            body: JSON.stringify({ placement: "CUSTOMER_PROFILE" }),
          },
        );
        if (!response.ok) throw new Error("Unable to load the Store Credit message.");
        const result = await response.json();
        if (!disposed) setWidgets(Array.isArray(result.widgets) ? result.widgets : []);
      } catch (error) {
        if (!disposed) setWidgets([]);
      }
    }
    void load();
    return () => { disposed = true; };
  }, []);

  if (!widgets.length) return null;

  return (
    <s-stack direction="block" gap="base">
      {widgets.map((widget) => (
        <s-section key={widget.id} heading={widget.profileHeadline}>
          <s-text>{widget.profileMessage}</s-text>
        </s-section>
      ))}
    </s-stack>
  );
}

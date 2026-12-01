
import "@shopify/ui-extensions/preact";
import { render } from "preact";
import { useEffect, useState } from "preact/hooks";

export default function extension() {
  render(<CheckoutPromotionalWidgets />, document.body);
}

function CheckoutPromotionalWidgets() {
  const [payload, setPayload] = useState(null);

  useEffect(() => {
    let disposed = false;
    let requestNumber = 0;

    async function refresh() {
      const currentRequest = ++requestNumber;
      try {
        const lines = shopify.lines.value.map((line) => ({
          variantId: line.merchandise.id,
          quantity: line.quantity,
          lineTotal: String(line.cost.totalAmount.amount),
        }));
        if (!lines.length) {
          if (!disposed) setPayload(null);
          return;
        }

        const subtotal = shopify.cost.subtotalAmount.value;
        const token = await shopify.sessionToken.get();
        const response = await fetch(
          "https://" + shopify.shop.myshopifyDomain + "/apps/pikmora-perks?surface=CHECKOUT",
          {
            method: "POST",
            headers: {
              "Authorization": "Bearer " + token,
              "Content-Type": "application/json",
              "Accept": "application/json",
            },
            body: JSON.stringify({
              placement: "CHECKOUT",
              currencyCode: subtotal.currencyCode,
              orderSubtotal: String(subtotal.amount),
              lines,
            }),
          },
        );
        if (!response.ok) throw new Error("Unable to load the Store Credit estimate.");
        const result = await response.json();
        if (!disposed && currentRequest === requestNumber) setPayload(result);
      } catch (error) {
        if (!disposed && currentRequest === requestNumber) setPayload(null);
      }
    }

    void refresh();
    const unsubscribeLines = shopify.lines.subscribe(() => { void refresh(); });
    const unsubscribeSubtotal = shopify.cost.subtotalAmount.subscribe(() => { void refresh(); });
    return () => {
      disposed = true;
      unsubscribeLines();
      unsubscribeSubtotal();
    };
  }, []);

  if (!payload || !Array.isArray(payload.widgets) || !payload.widgets.length || !payload.estimatedCredit) {
    return null;
  }

  const amount = new Intl.NumberFormat(undefined, {
    style: "currency",
    currency: payload.currencyCode,
  }).format(Number(payload.estimatedCredit));

  return (
    <s-stack direction="block" gap="base">
      {payload.widgets.map((widget) => (
        <s-banner key={widget.id} heading={widget.headline} tone="info">
          <s-stack direction="block" gap="small">
            <s-text>
              {String(widget.message || "Complete this order to earn {{credit_amount}}.")
                .replace(/\{\{\s*credit_amount\s*\}\}/g, amount)}
            </s-text>
            <s-heading>{amount} Store Credit</s-heading>
            <s-text color="subdued">
              {payload.note || "Estimate only. Credit is confirmed after fulfilment."}
            </s-text>
          </s-stack>
        </s-banner>
      ))}
    </s-stack>
  );
}

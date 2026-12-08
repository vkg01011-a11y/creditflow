import "@shopify/ui-extensions/preact";
import { render } from "preact";
import { useEffect, useState } from "preact/hooks";

const API_URL = "https://creditflow-staging-web.onrender.com/api/promotional-widgets?surface=CHECKOUT";

export default function extension() {
  render(<CheckoutPromotionalWidgets />, document.body);
}

function CheckoutPromotionalWidgets() {
  const [payload, setPayload] = useState(null);
  const [unavailable, setUnavailable] = useState(false);

  useEffect(() => {
    let disposed = false;
    let requestNumber = 0;

    async function refresh() {
      const currentRequest = ++requestNumber;
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 8000);

      try {
        const lines = shopify.lines.value.map((line) => ({
          variantId: line.merchandise.id,
          quantity: line.quantity,
          lineTotal: String(line.cost.totalAmount.amount),
        }));

        if (!lines.length) {
          if (!disposed) {
            setPayload(null);
            setUnavailable(false);
          }
          return;
        }

        const subtotal = shopify.cost.subtotalAmount.value;
        const country = shopify.localization.country.value;
        if (!country?.isoCode) throw new Error("Checkout country is not available.");

        const token = await shopify.sessionToken.get();
        const response = await fetch(API_URL, {
          method: "POST",
          headers: {
            Authorization: "Bearer " + token,
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          body: JSON.stringify({
            placement: "CHECKOUT",
            currencyCode: subtotal.currencyCode,
            countryCode: country.isoCode,
            orderSubtotal: String(subtotal.amount),
            lines,
          }),
          signal: controller.signal,
        });

        if (!response.ok) throw new Error("Unable to load the Store Credit estimate.");
        const result = await response.json();

        if (!disposed && currentRequest === requestNumber) {
          setPayload(result);
          setUnavailable(false);
        }
      } catch {
        if (!disposed && currentRequest === requestNumber) {
          setPayload(null);
          setUnavailable(true);
        }
      } finally {
        clearTimeout(timeout);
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

  if (unavailable) {
    return <s-text color="subdued">Store Credit estimates are temporarily unavailable. Eligibility is confirmed after fulfilment.</s-text>;
  }

  const widget = payload?.widgets?.[0];
  if (!widget || !widget.estimatedCredit || !widget.currencyCode) return null;

  const amount = new Intl.NumberFormat(undefined, {
    style: "currency",
    currency: widget.currencyCode,
  }).format(Number(widget.estimatedCredit));
  const message = String(widget.message || "Complete this purchase to earn Store Credit.")
    .replace(/\{\{\s*credit_amount\s*\}\}/g, amount);

  return (
    <s-banner heading={widget.headline || "You can earn Store Credit"} tone={widget.bannerTone || "info"}>
      <s-stack direction="block" gap="small">
        <s-heading>{amount} Store Credit</s-heading>
        {message ? <s-text>{message}</s-text> : null}
        {widget.supportingText ? <s-text>{widget.supportingText}</s-text> : null}
      </s-stack>
    </s-banner>
  );
}

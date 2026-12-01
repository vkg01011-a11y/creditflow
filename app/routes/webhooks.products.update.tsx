import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";

export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, topic, webhookId } = await authenticate.webhook(request);

  // This route is intentionally not subscribed in shopify.app.toml. Keep
  // metadata-only logging in case the route is invoked during future wiring;
  // product payloads can contain merchant data and must not be logged.
  console.info("[CreditFlow] Unregistered product webhook received", {
    shop,
    topic,
    webhookId,
  });

  return new Response(null, { status: 200 });
};

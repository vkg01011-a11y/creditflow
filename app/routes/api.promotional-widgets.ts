import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { authenticate, unauthenticated } from "../shopify.server";
import { getPromotionalWidgetPayload } from "../services/promotional-widgets.server";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type, Accept",
  "Access-Control-Max-Age": "86400",
};

function emptyPayload() {
  return { widgets: [], estimatedCredit: null, currencyCode: null, rewardRate: null, ruleName: null, note: null };
}

function jsonResponse(data: unknown, status = 200) {
  return Response.json(data, {
    status,
    headers: {
      ...CORS,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

function customerGid(value: unknown): string | null {
  const raw = String(value ?? "").trim();
  if (/^gid:\/\/shopify\/Customer\/[0-9]+$/.test(raw)) return raw;
  if (/^[0-9]+$/.test(raw)) return `gid://shopify/Customer/${raw}`;
  return null;
}

function shopFromDestination(destination: unknown) {
  const rawDestination = String(destination ?? "").trim();
  let url: URL;
  try {
    // Shopify's session-token dest claim is commonly a bare host.
    url = new URL(rawDestination.includes("://") ? rawDestination : `https://${rawDestination}`);
  } catch {
    throw new Response("Invalid Shopify session destination.", { status: 401 });
  }
  if (url.protocol !== "https:" || !/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/i.test(url.hostname)) {
    throw new Response("Invalid Shopify session destination.", { status: 401 });
  }
  return url.hostname.toLowerCase();
}

async function readLimitedJson(request: Request, maximumBytes: number): Promise<Record<string, unknown> | null> {
  const contentType = request.headers.get("content-type") ?? "";
  if (!/^application\/json(?:\s*;|$)/i.test(contentType)) return null;
  const contentLength = Number(request.headers.get("content-length") ?? 0);
  if (Number.isFinite(contentLength) && contentLength > maximumBytes) throw new RangeError("Request body is too large.");
  if (!request.body) return null;

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let readResult: ReadableStreamReadResult<Uint8Array>;
  do {
    readResult = await reader.read();
    if (!readResult.done) {
      total += readResult.value.byteLength;
    }
    if (total > maximumBytes) {
      await reader.cancel();
      throw new RangeError("Request body is too large.");
    }
    if (!readResult.done) chunks.push(readResult.value);
  } while (!readResult.done);
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  return parsed as Record<string, unknown>;
}

export async function loader({ request }: LoaderFunctionArgs) {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  const url = new URL(request.url);
  if (String(url.searchParams.get("surface") || "THEME").toUpperCase() !== "THEME") {
    return jsonResponse(emptyPayload(), 405);
  }
  const { admin, session } = await authenticate.public.appProxy(request);
  if (!admin || !session?.shop) return jsonResponse(emptyPayload(), 401);
  const placement = String(url.searchParams.get("placement") || "").toUpperCase();
  if (placement !== "PRODUCT" && placement !== "CART") return jsonResponse(emptyPayload(), 400);
  const encoded = url.searchParams.get("lines") || "[]";
  if (encoded.length > 12000) return jsonResponse(emptyPayload(), 413);
  let lines: unknown;
  try { lines = JSON.parse(encoded); }
  catch { return jsonResponse(emptyPayload(), 400); }
  try {
    const result = await getPromotionalWidgetPayload({
      shop: session.shop,
      admin,
      placement,
      input: {
        placement,
        currencyCode: url.searchParams.get("currencyCode"),
        countryCode: url.searchParams.get("countryCode"),
        orderSubtotal: url.searchParams.get("orderSubtotal"),
        widgetId: url.searchParams.get("widgetId"),
        lines,
      },
      customerGid: customerGid(url.searchParams.get("logged_in_customer_id")),
    });
    return jsonResponse(result);
  } catch (error) {
    console.error("[Pikmora Perks] Storefront promotional estimate failed.", {
      shop: session.shop,
      placement,
      errorName: error instanceof Error ? error.name : "UnknownError",
    });
    return jsonResponse(emptyPayload());
  }
}

export async function action({ request }: ActionFunctionArgs) {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (request.method !== "POST") return jsonResponse(emptyPayload(), 405);
  const url = new URL(request.url);
  const surface = String(url.searchParams.get("surface") || "").toUpperCase();
  if (surface === "CUSTOMER_PROFILE") {
    const { sessionToken, cors } = await authenticate.public.customerAccount(request);
    const shop = shopFromDestination(sessionToken.dest);
    const { admin } = await unauthenticated.admin(shop);

    let input: Record<string, unknown> | null;
    try { input = await readLimitedJson(request, 12000); }
    catch (error) {
      const response = jsonResponse(emptyPayload(), error instanceof RangeError ? 413 : 400);
      return cors(response);
    }
    if (!input) input = {};

    try {
      const result = await getPromotionalWidgetPayload({
        shop,
        admin,
        placement: "CUSTOMER_PROFILE",
        input: {
          placement: "CUSTOMER_PROFILE",
          widgetId: input.widgetId,
        },
        customerGid: customerGid(sessionToken.sub),
      });
      return cors(jsonResponse(result));
    } catch (error) {
      console.error("[Pikmora Perks] Customer-account promotional widget failed.", {
        shop,
        errorName: error instanceof Error ? error.name : "UnknownError",
      });
      return cors(jsonResponse(emptyPayload()));
    }
  }
  if (surface !== "CHECKOUT") return jsonResponse(emptyPayload(), 404);

  if (surface === "CHECKOUT") {
    const { sessionToken, cors } = await authenticate.public.checkout(request);
    const shop = shopFromDestination(sessionToken.dest);
    const { admin } = await unauthenticated.admin(shop);
    let input: Record<string, unknown> | null;
    try { input = await readLimitedJson(request, 30000); }
    catch (error) {
      const response = jsonResponse(emptyPayload(), error instanceof RangeError ? 413 : 400);
      return cors(response);
    }
    if (!input) return cors(jsonResponse(emptyPayload(), 400));
    try {
      const result = await getPromotionalWidgetPayload({
        shop,
        admin,
        placement: "CHECKOUT",
        input,
        customerGid: customerGid(sessionToken.sub),
      });
      return cors(jsonResponse(result));
    } catch (error) {
      console.error("[Pikmora Perks] Checkout promotional estimate failed.", {
        shop,
        errorName: error instanceof Error ? error.name : "UnknownError",
      });
      return cors(jsonResponse(emptyPayload()));
    }
  }

}

import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";
import { toShopifySearchQuery } from "../domain/shopify-product-search.mjs";

type CollectionOption = { id: string; title: string; handle: string };
type CollectionPayload = {
  errors?: Array<{ message?: string }>;
  data?: {
    nodes?: Array<CollectionOption | null>;
    collections?: {
      nodes?: CollectionOption[];
      pageInfo?: { hasNextPage?: boolean; endCursor?: string | null };
    } | null;
  } | null;
};

const PAGE_SIZE = 50;
const MAX_SEARCH_LENGTH = 120;
const MAX_CURSOR_LENGTH = 2048;
const MAX_SELECTED_IDS = 50;

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin } = await authenticate.admin(request);
  const url = new URL(request.url);
  const rawQuery = url.searchParams.get("q") ?? "";
  const rawCursor = url.searchParams.get("after");
  const selectedParam = url.searchParams.get("selected");
  const selectedIds = selectedParam ? selectedParam.split(",").filter(Boolean) : [];

  if (rawQuery.length > MAX_SEARCH_LENGTH) {
    return Response.json({ error: "Collection search is too long." }, { status: 400, headers: { "Cache-Control": "private, no-store" } });
  }
  if (rawCursor && rawCursor.length > MAX_CURSOR_LENGTH) {
    return Response.json({ error: "Collection pagination cursor is invalid." }, { status: 400, headers: { "Cache-Control": "private, no-store" } });
  }
  if (selectedIds.length > MAX_SELECTED_IDS || selectedIds.some((id) => !/^\d+$/.test(id))) {
    return Response.json({ error: "The selected collection list is invalid." }, { status: 400, headers: { "Cache-Control": "private, no-store" } });
  }

  try {
    const search = toShopifySearchQuery(rawQuery);
    const [response, ...selectedResponses] = await Promise.all([
      admin.graphql(`#graphql
        query PikmoraCollections($first: Int!, $after: String, $query: String) {
          collections(first: $first, after: $after, query: $query) {
            nodes { id title handle }
            pageInfo { hasNextPage endCursor }
          }
        }
      `, { variables: { first: PAGE_SIZE, after: rawCursor || null, query: search } }),
      ...(selectedParam === null ? [] : [
        admin.graphql(`#graphql
          query PikmoraSelectedCollections($ids: [ID!]!) {
            nodes(ids: $ids) { ... on Collection { id title handle } }
          }
        `, { variables: { ids: selectedIds.map((id) => `gid://shopify/Collection/${id}`) } }),
      ]),
    ]);

    const payload = await response.json() as CollectionPayload;
    const connection = payload.data?.collections;
    if (!response.ok || payload.errors?.length || !connection) {
      throw new Error(payload.errors?.map((item) => item.message).filter(Boolean).join("; ") || `Shopify returned HTTP ${response.status}.`);
    }

    const selectedCollections: CollectionOption[] = [];
    for (const selectedResponse of selectedResponses) {
      const selectedPayload = await selectedResponse.json() as CollectionPayload;
      if (!selectedResponse.ok || selectedPayload.errors?.length) {
        throw new Error(selectedPayload.errors?.map((item) => item.message).filter(Boolean).join("; ") || `Shopify returned HTTP ${selectedResponse.status}.`);
      }
      selectedCollections.push(...(selectedPayload.data?.nodes ?? []).filter((item): item is CollectionOption => Boolean(item)));
    }

    return Response.json({
      collections: connection.nodes ?? [],
      ...(selectedParam !== null ? { selectedCollections } : {}),
      pageInfo: { hasNextPage: Boolean(connection.pageInfo?.hasNextPage), endCursor: connection.pageInfo?.endCursor ?? null },
      after: rawCursor || null,
    }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    console.error("[Pikmora Perks] Collection catalogue request failed", {
      errorName: error instanceof Error ? error.name : "UnknownError",
    });
    return Response.json({ error: "Shopify could not load collections. Check read_products access and try again." }, {
      status: 502,
      headers: { "Cache-Control": "private, no-store" },
    });
  }
};

export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);

import test from "node:test";
import assert from "node:assert/strict";
import { Prisma } from "@prisma/client";
import { build } from "esbuild";
import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

const cacheDirectory = path.resolve("node_modules/.cache/creditflow-tests");
await mkdir(cacheDirectory, { recursive: true });

const fulfillmentBundle = path.join(cacheDirectory, `fulfillment-${process.pid}.mjs`);
const automationRouteBundle = path.join(cacheDirectory, `automations-route-${process.pid}.mjs`);
const simulatorRouteBundle = path.join(cacheDirectory, `simulator-route-${process.pid}.mjs`);

const testDependencyPlugin = {
  name: "creditflow-acceptance-test-dependencies",
  setup(buildApi) {
    buildApi.onResolve({ filter: /shopify\.server$/ }, () => ({
      path: "shopify.server",
      namespace: "creditflow-test",
    }));
    buildApi.onResolve({ filter: /db\.server$/ }, () => ({
      path: "db.server",
      namespace: "creditflow-test",
    }));
    buildApi.onLoad({ filter: /.*/, namespace: "creditflow-test" }, ({ path: modulePath }) => ({
      contents: modulePath === "shopify.server"
        ? "export const authenticate = { admin: async (request) => globalThis.__creditFlowTestAuth(request) };"
        : "export default globalThis.__creditFlowTestDb;",
      loader: "js",
    }));
  },
};

await Promise.all([
  build({
    entryPoints: [path.resolve("app/services/fulfillment-reward.server.ts")],
    outfile: fulfillmentBundle,
    bundle: true,
    platform: "node",
    format: "esm",
    packages: "external",
  }),
  build({
    entryPoints: [path.resolve("app/routes/api.automations.ts")],
    outfile: automationRouteBundle,
    bundle: true,
    platform: "node",
    format: "esm",
    packages: "external",
    plugins: [testDependencyPlugin],
  }),
  build({
    entryPoints: [path.resolve("app/routes/api.automation-simulator.ts")],
    outfile: simulatorRouteBundle,
    bundle: true,
    platform: "node",
    format: "esm",
    packages: "external",
    plugins: [testDependencyPlugin],
  }),
]);

const { processFulfilledOrder } = await import(pathToFileURL(fulfillmentBundle).href);

const shop = "acceptance-fixture.myshopify.com";
const order = {
  id: 900,
  name: "#900",
  admin_graphql_api_id: "gid://shopify/Order/900",
  fulfillment_status: "fulfilled",
  created_at: "2026-11-30T12:00:00.000Z",
  customer: { admin_graphql_api_id: "gid://shopify/Customer/42" },
  currency: "USD",
  financial_status: "paid",
  current_subtotal_price: "60.00",
  line_items: [
    { product_id: 101, quantity: 1, price: "10.00", total_discount: "0.00" },
    { product_id: 202, quantity: 1, price: "50.00", total_discount: "0.00" },
  ],
};

function makeRule(overrides = {}) {
  return {
    id: "rule-1",
    shop,
    name: "Acceptance fixture",
    enabled: true,
    archivedAt: null,
    trigger: "ORDER_FULFILLED",
    priority: 1,
    rewardType: "PERCENTAGE",
    rewardBase: "ELIGIBLE_ITEMS",
    percentage: "10.00",
    fixedAmount: null,
    minimumOrderValue: null,
    maximumReward: null,
    productMode: "ALL",
    productIds: "[]",
    collectionMode: "ALL",
    collectionIds: "[]",
    startsOn: null,
    endsOn: null,
    scheduleTimeZone: "UTC",
    conditions: { version: 1, logic: "AND", rules: [] },
    requirePrepaid: false,
    expiryDays: null,
    notifyCustomer: false,
    createdAt: new Date("2026-11-01T00:00:00.000Z"),
    ...overrides,
  };
}

function response(body, { ok = true, status = 200 } = {}) {
  return { ok, status, json: async () => body };
}

function makeFulfillmentHarness({
  rules = [makeRule()],
  memberships = { "101": ["70"], "202": [] },
  membershipPages = null,
  collectionFailure = false,
  collectionNextPageUnavailable = false,
  customerHistory,
  emailSettings = null,
} = {}) {
  const calls = {
    graphql: [],
    mutations: [],
    grants: [],
    notifications: [],
    executionUpdates: [],
  };
  const grantsByEventKey = new Map();
  const grantsById = new Map();

  const db = {
    automationRule: { findMany: async () => rules },
    automationExecution: {
      updateMany: async () => ({ count: 0 }),
      upsert: async () => ({}),
      update: async (input) => { calls.executionUpdates.push(input.data); return {}; },
    },
    emailNotificationSettings: { findUnique: async () => emailSettings },
    creditGrant: {
      create: async ({ data }) => {
        if (grantsByEventKey.has(data.eventKey)) {
          throw new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
            code: "P2002",
            clientVersion: "test",
          });
        }
        const grant = {
          id: calls.grants.length === 0 ? "grant-fixture" : `grant-fixture-${calls.grants.length + 1}`,
          status: data.status,
          amount: data.amount,
        };
        grantsByEventKey.set(data.eventKey, grant);
        grantsById.set(grant.id, grant);
        calls.grants.push(data);
        return { id: grant.id };
      },
      findUnique: async ({ where }) => grantsByEventKey.get(where.eventKey) ?? null,
      update: async ({ where, data }) => {
        const grant = grantsById.get(where.id);
        if (grant) Object.assign(grant, data);
        return grant ?? {};
      },
    },
    $transaction: async (callback) => callback({
      creditGrant: {
        update: async ({ where, data }) => {
          const grant = grantsById.get(where.id);
          if (grant) Object.assign(grant, data);
          return grant ?? {};
        },
      },
      creditLedgerEntry: { create: async () => ({}) },
      notification: { create: async ({ data }) => { calls.notifications.push(data); return data; } },
      automationExecution: { update: async () => ({}) },
    }),
  };

  const admin = {
    graphql: async (query, options = {}) => {
      calls.graphql.push({ query, variables: options.variables ?? {} });

      if (query.includes("CreditFlowShopId")) {
        return response({ data: { shop: { id: "gid://shopify/Shop/acceptance-fixture" } } });
      }

      if (query.includes("PikmoraProductCollectionsAfter")) {
        if (collectionNextPageUnavailable) {
          return response({
            data: {
              product: {
                id: options.variables.id,
                collections: null,
              },
            },
          });
        }
        const productId = options.variables.id.split("/").at(-1);
        const pages = membershipPages?.[productId] ?? [memberships[productId] ?? []];
        const pageIndex = Number(String(options.variables.after).split(":").at(-1));
        const pageIds = pages[pageIndex] ?? [];
        const hasNextPage = pageIndex < pages.length - 1;
        return response({
          data: {
            product: {
              id: options.variables.id,
              collections: {
                nodes: pageIds.map((id) => ({ id: `gid://shopify/Collection/${id}` })),
                pageInfo: {
                  hasNextPage,
                  endCursor: hasNextPage ? `page:${productId}:${pageIndex + 1}` : null,
                },
              },
            },
          },
        });
      }

      if (query.includes("PikmoraProductCollections(")) {
        if (collectionFailure) {
          return response({ errors: [{ message: "Fixture collection lookup denied" }] });
        }
        return response({
          data: {
            nodes: options.variables.ids.map((gid) => {
              const productId = gid.split("/").at(-1);
              const pages = membershipPages?.[productId] ?? [memberships[productId] ?? []];
              const hasNextPage = pages.length > 1;
              return {
                id: gid,
                collections: {
                  nodes: (pages[0] ?? []).map((id) => ({
                    id: `gid://shopify/Collection/${id}`,
                  })),
                  pageInfo: {
                    hasNextPage,
                    endCursor: hasNextPage ? `page:${productId}:1` : null,
                  },
                },
              };
            }),
          },
        });
      }

      if (query.includes("PikmoraPreviousCustomerOrderData")) {
        return response(customerHistory ?? {
          data: {
            currentAppInstallation: {
              accessScopes: [
                { handle: "read_orders" },
                { handle: "read_all_orders" },
              ],
            },
            customer: { id: "gid://shopify/Customer/42", tags: [], numberOfOrders: 4 },
            ordersCount: { count: 3, precision: "EXACT" },
            orders: { nodes: [{ createdAt: "2026-08-31T12:00:00.000Z" }] },
          },
        });
      }

      if (query.includes("mutation CreditFlowStoreCreditCredit")) {
        calls.mutations.push(options.variables);
        return response({
          data: {
            storeCreditAccountCredit: {
              storeCreditAccountTransaction: {
                id: "gid://shopify/StoreCreditAccountTransaction/test-fixture",
                account: { id: "gid://shopify/StoreCreditAccount/test-fixture" },
              },
              userErrors: [],
            },
          },
        });
      }

      throw new Error(`Unexpected Shopify operation in acceptance fixture: ${query}`);
    },
  };

  return { db, admin, calls };
}

test("service-boundary fixture: collection INCLUDE and EXCLUDE use Shopify-returned product membership", async () => {
  const include = makeFulfillmentHarness({ rules: [makeRule({
    collectionMode: "INCLUDE",
    collectionIds: '["70"]',
  })] });
  const includeResult = await processFulfilledOrder({
    ...include,
    shop,
    order,
    evaluatedAt: new Date("2026-11-30T12:00:00.000Z"),
  });

  assert.equal(includeResult.status, "ISSUED");
  assert.equal(include.calls.mutations[0].creditInput.creditAmount.amount, "1.00");
  assert.deepEqual(include.calls.graphql[0].variables.ids, [
    "gid://shopify/Product/101",
    "gid://shopify/Product/202",
  ]);

  const exclude = makeFulfillmentHarness({ rules: [makeRule({
    collectionMode: "EXCLUDE",
    collectionIds: '["70"]',
  })] });
  const excludeResult = await processFulfilledOrder({
    ...exclude,
    shop,
    order,
    evaluatedAt: new Date("2026-11-30T12:00:00.000Z"),
  });

  assert.equal(excludeResult.status, "ISSUED");
  assert.equal(exclude.calls.mutations[0].creditInput.creditAmount.amount, "5.00");
});

test("service-boundary fixture: EXCLUDE checks later collection pages before qualifying a product", async () => {
  const firstPage = Array.from({ length: 50 }, (_value, index) => String(index + 1));
  const harness = makeFulfillmentHarness({
    rules: [makeRule({
      collectionMode: "EXCLUDE",
      collectionIds: '["70"]',
    })],
    membershipPages: {
      "101": [firstPage, ["70"]],
      "202": [[]],
    },
  });

  const result = await processFulfilledOrder({
    ...harness,
    shop,
    order,
    evaluatedAt: new Date("2026-11-30T12:00:00.000Z"),
  });

  assert.equal(result.status, "ISSUED");
  assert.equal(harness.calls.mutations[0].creditInput.creditAmount.amount, "5.00");
  assert.equal(harness.calls.graphql.filter((call) => call.query.includes("PikmoraProductCollectionsAfter")).length, 1);
});

test("service-boundary fixture: an unavailable later collection page becomes review work, never an EXCLUDE match", async () => {
  const firstPage = Array.from({ length: 50 }, (_value, index) => String(index + 1));
  const harness = makeFulfillmentHarness({
    rules: [makeRule({
      collectionMode: "EXCLUDE",
      collectionIds: '["70"]',
    })],
    membershipPages: {
      "101": [firstPage, []],
      "202": [[]],
    },
    collectionNextPageUnavailable: true,
  });

  const result = await processFulfilledOrder({
    ...harness,
    shop,
    order,
    evaluatedAt: new Date("2026-11-30T12:00:00.000Z"),
  });

  assert.equal(result.status, "REVIEW_REQUIRED");
  assert.equal(result.reason, "COLLECTION_MEMBERSHIP_UNAVAILABLE");
  assert.equal(harness.calls.mutations.length, 0);
  assert.equal(harness.calls.grants.length, 0);
});

test("service-boundary fixture: custom issuance queues branded email and suppresses Shopify native issue notice", async () => {
  const envKeys = [
    "SHOPIFY_PARTNER_ID", "SHOPIFY_PARTNER_API_ACCESS_TOKEN", "SHOPIFY_APP_GID",
    "SHOPIFY_API_KEY", "SHOPIFY_API_SECRET",
  ];
  const previousEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
  const previousFetch = globalThis.fetch;
  Object.assign(process.env, {
    SHOPIFY_PARTNER_ID: "123456",
    SHOPIFY_PARTNER_API_ACCESS_TOKEN: "test-token",
    SHOPIFY_APP_GID: "gid://shopify/App/1",
    SHOPIFY_API_KEY: "test-key",
    SHOPIFY_API_SECRET: "test-secret",
  });
  globalThis.fetch = async () => Response.json({ data: { activeSubscription: {
    trialEndsAt: null,
    items: [{ handle: "business_plan" }],
  } } });
  try {
    const harness = makeFulfillmentHarness({
      rules: [makeRule({ rewardBase: "ORDER_SUBTOTAL", notifyCustomer: true })],
      emailSettings: { issuedEmailMode: "CREDITFLOW_CUSTOM" },
    });
    const result = await processFulfilledOrder({
      ...harness,
      shop,
      order,
      evaluatedAt: new Date("2026-11-30T12:00:00.000Z"),
    });
    assert.equal(result.status, "ISSUED");
    assert.equal(harness.calls.notifications.length, 1);
    assert.equal(harness.calls.notifications[0].type, "CREDIT_ISSUED");
    assert.equal(harness.calls.notifications[0].metadata.issuedEmailMode, "CREDITFLOW_CUSTOM");
    assert.equal(harness.calls.mutations[0].creditInput.notify, false);

    const duplicate = await processFulfilledOrder({
      ...harness,
      shop,
      order,
      evaluatedAt: new Date("2026-11-30T12:00:00.000Z"),
    });
    assert.deepEqual(duplicate, {
      status: "SKIPPED",
      reason: "REWARD_ALREADY_ISSUED",
      ruleId: "rule-1",
    });
    assert.equal(harness.calls.mutations.length, 1);
    assert.equal(harness.calls.notifications.length, 1);
  } finally {
    globalThis.fetch = previousFetch;
    for (const key of envKeys) {
      if (previousEnv[key] === undefined) delete process.env[key];
      else process.env[key] = previousEnv[key];
    }
  }
});


test("service-boundary fixture: Shopify-native mode sends the Shopify notice without queuing a custom email", async () => {
  const harness = makeFulfillmentHarness({
    rules: [makeRule({ rewardBase: "ORDER_SUBTOTAL", notifyCustomer: true })],
    emailSettings: { issuedEmailMode: "SHOPIFY_NATIVE" },
  });
  const result = await processFulfilledOrder({
    ...harness,
    shop,
    order,
    evaluatedAt: new Date("2026-11-30T12:00:00.000Z"),
  });

  assert.equal(result.status, "ISSUED");
  assert.equal(harness.calls.mutations.length, 1);
  assert.equal(harness.calls.mutations[0].creditInput.notify, true);
  assert.equal(harness.calls.notifications.length, 0);
});

test("service-boundary fixture: inclusive schedule dates use the saved Shopify timezone at both UTC boundaries", async () => {
  const rule = makeRule({
    rewardBase: "ORDER_SUBTOTAL",
    startsOn: "2026-11-30",
    endsOn: "2026-11-30",
    scheduleTimeZone: "America/New_York",
  });

  const beforeStart = makeFulfillmentHarness({ rules: [rule] });
  const beforeStartResult = await processFulfilledOrder({
    ...beforeStart,
    shop,
    order,
    evaluatedAt: new Date("2026-11-30T04:59:59.999Z"),
  });
  assert.equal(beforeStartResult.status, "SKIPPED");
  assert.equal(beforeStart.calls.mutations.length, 0);

  const startBoundary = makeFulfillmentHarness({ rules: [rule] });
  const startResult = await processFulfilledOrder({
    ...startBoundary,
    shop,
    order,
    evaluatedAt: new Date("2026-11-30T05:00:00.000Z"),
  });
  assert.equal(startResult.status, "ISSUED");

  const endBoundary = makeFulfillmentHarness({ rules: [rule] });
  const endResult = await processFulfilledOrder({
    ...endBoundary,
    shop,
    order,
    evaluatedAt: new Date("2026-12-01T04:59:59.999Z"),
  });
  assert.equal(endResult.status, "ISSUED");

  const afterEnd = makeFulfillmentHarness({ rules: [rule] });
  const afterEndResult = await processFulfilledOrder({
    ...afterEnd,
    shop,
    order,
    evaluatedAt: new Date("2026-12-01T05:00:00.000Z"),
  });
  assert.equal(afterEndResult.status, "SKIPPED");
  assert.equal(afterEnd.calls.mutations.length, 0);
});

test("service-boundary fixture: exact customer history beyond 60 days passes prior-order and win-back conditions", async () => {
  const harness = makeFulfillmentHarness({ rules: [makeRule({
    rewardBase: "ORDER_SUBTOTAL",
    conditions: {
      version: 2,
      logic: "AND",
      groups: [{ logic: "AND", rules: [
        { field: "CUSTOMER_PREVIOUS_ORDER_COUNT", operator: "GREATER_THAN_OR_EQUAL", value: "2" },
        { field: "DAYS_SINCE_PREVIOUS_ORDER", operator: "GREATER_THAN_OR_EQUAL", value: "60" },
      ] }],
    },
  })] });
  const result = await processFulfilledOrder({
    ...harness,
    shop,
    order,
    evaluatedAt: new Date("2026-11-30T12:00:00.000Z"),
  });

  assert.equal(result.status, "ISSUED");
  assert.match(harness.calls.graphql[0].query, /ordersCount\(query: \$orderSearch, limit: null\)/);
  assert.match(harness.calls.graphql[0].variables.orderSearch, /created_at:<'2026-11-30T12:00:00.000Z'/);
  assert.equal(harness.calls.mutations.length, 1);
});

test("service-boundary fixture: an exact 60-day count without read_all_orders cannot qualify as lifetime first-purchase history", async () => {
  const harness = makeFulfillmentHarness({
    rules: [makeRule({
      rewardBase: "ORDER_SUBTOTAL",
      conditions: {
        version: 2,
        logic: "AND",
        groups: [{ logic: "AND", rules: [
          { field: "CUSTOMER_PREVIOUS_ORDER_COUNT", operator: "EQUALS", value: "0" },
        ] }],
      },
    })],
    customerHistory: {
      data: {
        currentAppInstallation: {
          accessScopes: [{ handle: "read_orders" }],
        },
        customer: { id: "gid://shopify/Customer/42", tags: [], numberOfOrders: 5 },
        // Shopify can report an exact count inside the default 60-day
        // accessible window; without read_all_orders this is not lifetime history.
        ordersCount: { count: 0, precision: "EXACT" },
        orders: { nodes: [] },
      },
    },
  });
  const result = await processFulfilledOrder({
    ...harness,
    shop,
    order,
    evaluatedAt: new Date("2026-11-30T12:00:00.000Z"),
  });

  assert.equal(result.status, "SKIPPED");
  assert.equal(harness.calls.mutations.length, 0);
  assert.equal(harness.calls.grants.length, 0);
  assert.equal(
    harness.calls.graphql.some((call) => call.query.includes("PikmoraPreviousCustomerOrderData")),
    true,
  );
  assert.equal(
    harness.calls.executionUpdates.some((update) => update.reason === "ALL_TIME_ORDER_HISTORY_UNAVAILABLE"),
    true,
  );
});

test("service-boundary fixture: unavailable Shopify history fails conditions closed without a reward", async () => {
  const harness = makeFulfillmentHarness({
    rules: [makeRule({
      rewardBase: "ORDER_SUBTOTAL",
      conditions: {
        version: 2,
        logic: "AND",
        groups: [{ logic: "AND", rules: [
          { field: "CUSTOMER_PREVIOUS_ORDER_COUNT", operator: "GREATER_THAN_OR_EQUAL", value: "1" },
        ] }],
      },
    })],
    customerHistory: {
      data: { customer: { id: "gid://shopify/Customer/42", tags: [], numberOfOrders: 4 } },
      errors: [{ message: "Fixture order-history access denied" }],
    },
  });
  const result = await processFulfilledOrder({
    ...harness,
    shop,
    order,
    evaluatedAt: new Date("2026-11-30T12:00:00.000Z"),
  });

  assert.equal(result.status, "SKIPPED");
  assert.equal(harness.calls.mutations.length, 0);
  assert.equal(harness.calls.grants.length, 0);
});

test("service-boundary fixture: a failed condition never reaches Shopify Store Credit credit", async () => {
  const harness = makeFulfillmentHarness({ rules: [makeRule({
    rewardBase: "ORDER_SUBTOTAL",
    conditions: {
      version: 1,
      logic: "AND",
      rules: [{ field: "PAYMENT_STATUS", operator: "EQUALS", value: "COD" }],
    },
  })] });
  const result = await processFulfilledOrder({
    ...harness,
    shop,
    order,
    evaluatedAt: new Date("2026-11-30T12:00:00.000Z"),
  });

  assert.equal(result.status, "SKIPPED");
  assert.equal(harness.calls.mutations.length, 0);
  assert.equal(harness.calls.grants.length, 0);
});

test("service-boundary fixture: collection lookup failure is REVIEW_REQUIRED and issues no reward", async () => {
  const harness = makeFulfillmentHarness({
    rules: [makeRule({ collectionMode: "INCLUDE", collectionIds: '["70"]' })],
    collectionFailure: true,
  });
  const result = await processFulfilledOrder({
    ...harness,
    shop,
    order,
    evaluatedAt: new Date("2026-11-30T12:00:00.000Z"),
  });

  assert.deepEqual(result, {
    status: "REVIEW_REQUIRED",
    reason: "COLLECTION_MEMBERSHIP_UNAVAILABLE",
    ruleId: "rule-1",
  });
  assert.equal(harness.calls.executionUpdates.at(-1).status, "REVIEW_REQUIRED");
  assert.equal(harness.calls.mutations.length, 0);
  assert.equal(harness.calls.grants.length, 0);
});

test("automation API handler ignores enabled=true when creating a new rule", async () => {
  let createdRule;
  const db = {
    merchant: { findUnique: async () => ({ timezone: "America/New_York" }) },
    automationRule: {
      create: async ({ data }) => {
        createdRule = data;
        return { id: "new-rule", archivedAt: null, createdAt: new Date(), ...data };
      },
    },
  };
  globalThis.__creditFlowTestDb = db;
  globalThis.__creditFlowTestAuth = async () => ({
    session: { shop },
    admin: { graphql: async () => { throw new Error("No collection lookup expected"); } },
  });

  const { action } = await import(pathToFileURL(automationRouteBundle).href);
  const request = new Request("https://app.example.test/api/automations", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      operation: "create",
      name: "Paused by default",
      rewardType: "FIXED",
      fixedAmount: "1.00",
      enabled: true,
    }),
  });
  const result = await action({ request });
  const body = await result.json();

  assert.equal(result.status, 201);
  assert.equal(createdRule.enabled, false);
  assert.equal(body.rule.enabled, false);
});

test("automation API supports the complete reward rule lifecycle without Shopify writes", async () => {
  const db = globalThis.__creditFlowTestDb;
  const rules = new Map();
  let nextId = 0;
  const shopName = shop;

  const matches = (rule, where) => {
    if (!rule || rule.shop !== where.shop || rule.id !== where.id) return false;
    if (where.archivedAt === null && rule.archivedAt !== null) return false;
    if (where.archivedAt && typeof where.archivedAt === "object" &&
        "not" in where.archivedAt && rule.archivedAt === where.archivedAt.not) return false;
    return true;
  };

  db.merchant = { findUnique: async () => ({ timezone: "America/New_York" }) };
  db.automationRule = {
    create: async ({ data }) => {
      const rule = {
        id: `lifecycle-rule-${++nextId}`,
        createdAt: new Date("2026-12-01T00:00:00.000Z"),
        archivedAt: null,
        ...data,
      };
      rules.set(rule.id, rule);
      return rule;
    },
    findFirst: async ({ where }) => {
      const rule = rules.get(where.id);
      return matches(rule, where) ? rule : null;
    },
    updateMany: async ({ where, data }) => {
      const rule = rules.get(where.id);
      if (!matches(rule, where)) return { count: 0 };
      Object.assign(rule, data);
      return { count: 1 };
    },
  };
  db.$transaction = async (callback) => callback({
    $queryRaw: async (_strings, id, requestedShop) => {
      const rule = rules.get(id);
      return rule && rule.shop === requestedShop
        ? [{ id: rule.id, enabled: rule.enabled }]
        : [];
    },
    $executeRaw: async () => 1,
    automationRule: {
      findMany: async ({ where }) => Array.from(rules.values())
        .filter((rule) => rule.shop === where.shop && rule.archivedAt === null)
        .map((rule) => ({ id: rule.id })),
      updateMany: async ({ where, data }) => {
        const rule = rules.get(where.id);
        if (!rule || rule.shop !== where.shop || (where.archivedAt === null && rule.archivedAt !== null)) {
          return { count: 0 };
        }
        Object.assign(rule, data);
        return { count: 1 };
      },
      findFirst: async ({ where }) => {
        const rule = rules.get(where.id);
        return rule && rule.shop === where.shop ? rule : null;
      },
      delete: async ({ where }) => {
        rules.delete(where.id);
        return {};
      },
    },
    creditGrant: { count: async () => 3 },
  });
  globalThis.__creditFlowTestDb = db;
  globalThis.__creditFlowTestAuth = async () => ({
    session: { shop: shopName },
    admin: { graphql: async () => { throw new Error("No Shopify catalogue lookup expected"); } },
  });

  const { action } = await import(pathToFileURL(automationRouteBundle).href);
  const requestAction = async (payload) => {
    const response = await action({
      request: new Request("https://app.example.test/api/automations", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      }),
    });
    return { status: response.status, body: await response.json() };
  };

  const basePayload = {
    name: "Lifecycle cashback",
    description: "Fixture for reward lifecycle coverage.",
    trigger: "ORDER_FULFILLED",
    rewardType: "PERCENTAGE",
    rewardBase: "ORDER_SUBTOTAL",
    percentage: "2.50",
    productMode: "ALL",
    productIds: [],
    collectionMode: "ALL",
    collectionIds: [],
    conditions: { version: 2, logic: "AND", groups: [{ logic: "AND", rules: [] }] },
    requirePrepaid: false,
    expiryDays: "90",
    notifyCustomer: true,
    priority: 100,
  };

  const created = await requestAction({ ...basePayload, operation: "create", enabled: true });
  assert.equal(created.status, 201);
  const createdId = created.body.rule.id;
  assert.equal(created.body.rule.enabled, false, "Create always saves paused");

  const edited = await requestAction({
    ...basePayload,
    operation: "update",
    ruleId: createdId,
    name: "Lifecycle cashback edited",
    percentage: "3.00",
  });
  assert.equal(edited.status, 200);
  assert.equal(edited.body.rule.name, "Lifecycle cashback edited");
  assert.equal(edited.body.rule.percentage, "3.00");
  assert.equal(edited.body.rule.enabled, false, "Edit preserves the activation state");

  const duplicated = await requestAction({ operation: "duplicate", ruleId: createdId });
  assert.equal(duplicated.status, 200);
  assert.equal(duplicated.body.rule.name, "Lifecycle cashback edited (Copy)");
  assert.equal(duplicated.body.rule.enabled, false, "Duplicate always saves paused");
  const duplicateId = duplicated.body.rule.id;

  const reordered = await requestAction({
    operation: "reorder",
    ruleIds: [duplicateId, createdId],
  });
  assert.equal(reordered.status, 200);
  assert.equal(reordered.body.reorderedCount, 2);
  assert.equal(rules.get(duplicateId).priority, 1);
  assert.equal(rules.get(createdId).priority, 2);

  const staleReorder = await requestAction({
    operation: "reorder",
    ruleIds: [createdId],
  });
  assert.equal(staleReorder.status, 409, "A partial list cannot silently change the global order");
  assert.equal(rules.get(duplicateId).priority, 1);
  assert.equal(rules.get(createdId).priority, 2);

  const activated = await requestAction({ operation: "toggle", ruleId: createdId, enabled: true });
  assert.equal(activated.status, 200);
  assert.equal(activated.body.enabled, true);

  const blockedDelete = await requestAction({ operation: "delete", ruleId: createdId });
  assert.equal(blockedDelete.status, 409, "Active rules cannot be permanently deleted");

  const paused = await requestAction({ operation: "toggle", ruleId: createdId, enabled: false });
  assert.equal(paused.status, 200);
  assert.equal(paused.body.enabled, false);

  const archived = await requestAction({ operation: "archive", ruleId: createdId });
  assert.equal(archived.status, 200);
  assert.ok(rules.get(createdId).archivedAt instanceof Date);
  assert.equal(rules.get(createdId).enabled, false);

  const restored = await requestAction({ operation: "restore", ruleId: createdId });
  assert.equal(restored.status, 200);
  assert.equal(rules.get(createdId).archivedAt, null);
  assert.equal(rules.get(createdId).enabled, false, "Restore returns the reward paused");

  const deleted = await requestAction({ operation: "delete", ruleId: createdId });
  assert.equal(deleted.status, 200);
  assert.equal(deleted.body.preservedGrantCount, 3);
  assert.equal(rules.has(createdId), false, "Delete removes only the rule definition");

  assert.equal(rules.has(duplicateId), true, "The copied reward remains intact");
  assert.equal(rules.get(duplicateId).enabled, false);
});
test("simulator API evaluates a saved rule without touching reward or Shopify mutation services", async () => {
  const ruleLookups = [];
  const db = {
    automationRule: {
      findFirst: async (query) => {
        ruleLookups.push(query);
        return makeRule({
          id: "simulator-rule",
          enabled: false,
          rewardBase: "ORDER_SUBTOTAL",
          conditions: {
            version: 1,
            logic: "AND",
            rules: [{ field: "PAYMENT_STATUS", operator: "EQUALS", value: "COD" }],
          },
        });
      },
    },
  };
  let shopifyMutationCalls = 0;
  globalThis.__creditFlowTestDb = db;
  globalThis.__creditFlowTestAuth = async () => ({
    session: { shop },
    admin: { graphql: async () => { shopifyMutationCalls += 1; throw new Error("Simulator must not call Shopify"); } },
  });

  const { action } = await import(pathToFileURL(simulatorRouteBundle).href);
  const request = new Request("https://app.example.test/api/automation-simulator", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      ruleId: "simulator-rule",
      sample: {
        currencyCode: "USD",
        orderSubtotal: "100.00",
        paymentStatus: "PREPAID",
        evaluationDate: "2026-11-30",
        lineItems: [{ productId: "101", quantity: 1, price: "100.00", totalDiscount: "0.00" }],
      },
    }),
  });
  const response = await action({ request });
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(body.simulation.previewOnly, true);
  assert.equal(body.simulation.eligible, false);
  assert.equal(ruleLookups.length, 1);
  assert.equal(ruleLookups[0].where.shop, shop);
  assert.equal(shopifyMutationCalls, 0);
});

test("service-boundary fixture: a paid COD gateway is excluded from prepaid-only rewards", async () => {
  const cod = makeFulfillmentHarness({
    rules: [makeRule({ rewardBase: "ORDER_SUBTOTAL", requirePrepaid: true })],
  });
  const codResult = await processFulfilledOrder({
    ...cod,
    shop,
    order: { ...order, payment_gateway_names: ["Cash on Delivery"] },
    evaluatedAt: new Date("2026-11-30T12:00:00.000Z"),
  });

  assert.equal(codResult.status, "SKIPPED");
  assert.equal(cod.calls.mutations.length, 0);
  assert.equal(cod.calls.grants.length, 0);
  assert.ok(cod.calls.executionUpdates.some(
    (update) => update.reason === "PREPAID_PAYMENT_REQUIRED",
  ));

  const prepaid = makeFulfillmentHarness({
    rules: [makeRule({ rewardBase: "ORDER_SUBTOTAL", requirePrepaid: true })],
  });
  const prepaidResult = await processFulfilledOrder({
    ...prepaid,
    shop,
    order: { ...order, payment_gateway_names: ["Shopify Payments"] },
    evaluatedAt: new Date("2026-11-30T12:00:00.000Z"),
  });

  assert.equal(prepaidResult.status, "ISSUED");
  assert.equal(prepaidResult.amount, "6.00");
  assert.equal(prepaid.calls.mutations.length, 1);
  assert.equal(prepaid.calls.grants.length, 1);
});

test.after(async () => {
  await Promise.all([
    rm(fulfillmentBundle, { force: true }),
    rm(automationRouteBundle, { force: true }),
    rm(simulatorRouteBundle, { force: true }),
  ]);
});

import test, { after } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

const cacheDirectory = path.resolve("node_modules/.cache/creditflow-tests");
await mkdir(cacheDirectory, { recursive: true });
const serviceBundle = path.join(cacheDirectory, `refund-service-${process.pid}.mjs`);
await build({
  entryPoints: [path.resolve("app/services/refund-reversal.server.ts")],
  outfile: serviceBundle,
  bundle: true,
  platform: "node",
  format: "esm",
  packages: "external",
});
const { processRefund } = await import(pathToFileURL(serviceBundle).href);

const shop = "refund-fixture.myshopify.com";
const orderGid = "gid://shopify/Order/800";

function decimal(value) {
  const normalized = String(value ?? "0");
  return {
    toString: () => normalized,
    lte: (other) => Number(normalized) <= Number(other),
  };
}

function makeGrant(overrides = {}) {
  return {
    id: "grant-1",
    shop,
    orderGid,
    customerGid: "gid://shopify/Customer/42",
    shopifyAccountGid: "gid://shopify/StoreCreditAccount/51",
    status: "ISSUED",
    amount: "10.00",
    currencyCode: "USD",
    rewardBaseAmount: "100.00",
    reversedAmount: "0.00",
    ruleSnapshot: {
      version: 2,
      rewardBase: "ELIGIBLE_ITEMS",
      productMode: "INCLUDE",
      productIds: '["101"]',
      notifyCustomer: true,
    },
    rule: { rewardBase: "ORDER_SUBTOTAL", productMode: "ALL", productIds: "[]" },
    ...overrides,
  };
}

function makeMutex() {
  let tail = Promise.resolve();
  return async () => {
    const previous = tail;
    let release;
    tail = new Promise((resolve) => { release = resolve; });
    await previous;
    return release;
  };
}

function cloneState(state) {
  return structuredClone({
    grant: state.grant,
    reversals: state.reversals,
    ledger: state.ledger,
    notifications: state.notifications,
    nextReversalId: state.nextReversalId,
  });
}

function restoreState(state, snapshot) {
  state.grant = snapshot.grant;
  state.reversals = snapshot.reversals;
  state.ledger = snapshot.ledger;
  state.notifications = snapshot.notifications;
  state.nextReversalId = snapshot.nextReversalId;
}

function statusMatches(value, expected) {
  if (expected == null) return true;
  if (typeof expected === "string") return value === expected;
  if (Array.isArray(expected.in)) return expected.in.includes(value);
  return true;
}

function createHarness({ grant = makeGrant(), fulfillmentProcessed = false, adminBehavior, emailMode = "SHOPIFY_NATIVE" } = {}) {
  const state = {
    grant: structuredClone(grant),
    reversals: [],
    ledger: [],
    notifications: [],
    nextReversalId: 1,
    lockTransactions: 0,
    failFinalCommit: false,
    fulfillmentProcessed,
    emailMode,
  };
  const locks = new Map();
  const calls = { graphql: 0, variables: [] };

  const findGrant = (where) => {
    const row = state.grant;
    if (!row || (where.id && row.id !== where.id) || (where.shop && row.shop !== where.shop) ||
        (where.orderGid && row.orderGid !== where.orderGid)) return null;
    return {
      ...row,
      amount: decimal(row.amount),
      rewardBaseAmount: row.rewardBaseAmount == null ? null : decimal(row.rewardBaseAmount),
      reversedAmount: row.reversedAmount == null ? null : decimal(row.reversedAmount),
    };
  };

  const creditGrant = {
    findMany: async ({ where }) => state.grant && state.grant.shop === where.shop && state.grant.orderGid === where.orderGid
      ? [{ id: state.grant.id, status: state.grant.status }]
      : [],
    findFirst: async ({ where }) => findGrant(where),
    update: async ({ where, data }) => {
      if (!state.grant || state.grant.id !== where.id) throw new Error("Grant not found");
      Object.assign(state.grant, data);
      return state.grant;
    },
  };

  const creditReversal = {
    findUnique: async ({ where }) => state.reversals.find((row) =>
      row.shop === where.shop_refundGid_creditGrantId.shop &&
      row.refundGid === where.shop_refundGid_creditGrantId.refundGid &&
      row.creditGrantId === where.shop_refundGid_creditGrantId.creditGrantId,
    ) ?? null,
    findFirst: async ({ where }) => state.reversals.find((row) =>
      (!where.creditGrantId || row.creditGrantId === where.creditGrantId) &&
      statusMatches(row.status, where.status),
    ) ?? null,
    findMany: async ({ where }) => state.reversals
      .filter((row) => row.creditGrantId === where.creditGrantId && statusMatches(row.status, where.status))
      .map(({ refundedBaseAmount, amount }) => ({ refundedBaseAmount: decimal(refundedBaseAmount), amount: decimal(amount) })),
    create: async ({ data }) => {
      if (state.reversals.some((row) => row.shop === data.shop && row.refundGid === data.refundGid && row.creditGrantId === data.creditGrantId)) {
        throw Object.assign(new Error("Unique constraint failed"), { code: "P2002" });
      }
      const now = new Date();
      const row = { id: `reversal-${state.nextReversalId++}`, ...data, createdAt: now, updatedAt: now };
      state.reversals.push(row);
      return row;
    },
    update: async ({ where, data }) => {
      const row = state.reversals.find((item) => item.id === where.id);
      if (!row) throw new Error("Reversal not found");
      Object.assign(row, data, { updatedAt: new Date() });
      return row;
    },
    updateMany: async ({ where, data }) => {
      const row = state.reversals.find((item) => item.id === where.id && statusMatches(item.status, where.status));
      if (!row) return { count: 0 };
      Object.assign(row, data, { updatedAt: new Date() });
      return { count: 1 };
    },
  };

  const creditLedgerEntry = {
    create: async ({ data }) => {
      if (state.ledger.some((row) => row.eventKey === data.eventKey)) {
        throw Object.assign(new Error("Unique ledger key"), { code: "P2002" });
      }
      state.ledger.push(data);
      return data;
    },
  };

  const emailNotificationSettings = {
    findUnique: async () => ({
      emailNotificationsEnabled: true,
      issuedEmailMode: state.emailMode,
      reversalEmailEnabled: true,
    }),
  };
  const notification = {
    create: async ({ data }) => {
      const created = { id: `notification-${state.notifications.length + 1}`, ...data };
      state.notifications.push(created);
      return created;
    },
  };

  const makeTx = () => ({
    creditGrant,
    creditReversal,
    creditLedgerEntry,
    emailNotificationSettings,
    notification,
    $queryRawUnsafe: async () => [],
  });

  const db = {
    creditGrant,
    creditReversal,
    creditLedgerEntry,
    emailNotificationSettings,
    notification,
    webhookEvent: {
      findFirst: async () => state.fulfillmentProcessed ? { id: "fulfilled-event" } : null,
    },
  };

  // Release the mock row lock at transaction completion, matching PostgreSQL.
  db.$transaction = async (callback) => {
    let releaseLock;
    const tx = makeTx();
    let snapshot = null;
    tx.$queryRawUnsafe = async (_sql, grantId) => {
      const mutexKey = String(grantId);
      if (!locks.has(mutexKey)) locks.set(mutexKey, makeMutex());
      releaseLock = await locks.get(mutexKey)();
      state.lockTransactions += 1;
      snapshot = cloneState(state);
      return [];
    };

    if (state.failFinalCommit && state.lockTransactions > 0) {
      state.failFinalCommit = false;
      throw new Error("Fixture database commit failure");
    }
    try {
      return await callback(tx);
    } catch (error) {
      if (snapshot) restoreState(state, snapshot);
      throw error;
    } finally {
      releaseLock?.();
    }
  };

  const admin = {
    graphql: async (query, options = {}) => {
      calls.graphql += 1;
      calls.variables.push(options.variables);
      if (adminBehavior) return adminBehavior(calls.graphql, options, query);
      await new Promise((resolve) => setTimeout(resolve, 5));
      return {
        ok: true,
        status: 200,
        json: async () => ({
          data: {
            storeCreditAccountDebit: {
              storeCreditAccountTransaction: { id: `gid://shopify/StoreCreditAccountDebitTransaction/${calls.graphql}` },
              userErrors: [],
            },
          },
        }),
      };
    },
  };

  return { db, admin, state, calls };
}

function refund(id, lineItems) {
  return {
    refundGid: `gid://shopify/Refund/${id}`,
    orderGid,
    lineItems,
    detailsComplete: true,
    paymentRefundRecorded: false,
    nonMerchandiseRefundType: null,
  };
}

function line(productId, subtotal, currencyCode = "USD") {
  return { productId, subtotal, currencyCode };
}

async function process(harness, refundPayload) {
  return processRefund({
    db: harness.db,
    admin: harness.admin,
    shop,
    webhookId: `webhook-${refundPayload.refundGid.split("/").pop()}`,
    refund: refundPayload,
  });
}

test("refund service uses the grant snapshot for discounted eligible lines and caps full cumulative reversals", async () => {
  const harness = createHarness({
    grant: makeGrant({
      amount: "10.00",
      rewardBaseAmount: "100.00",
      rule: { rewardBase: "ORDER_SUBTOTAL", productMode: "ALL", productIds: "[]" },
    }),
  });

  const first = await process(harness, refund("r1", [
    line("101", "25.00"),
    line("202", "80.00"),
  ]));
  const second = await process(harness, refund("r2", [line("101", "120.00")]));
  const overRefund = await process(harness, refund("r3", [line("101", "20.00")]));

  assert.equal(first.status, "PROCESSED");
  assert.equal(second.status, "PROCESSED");
  assert.equal(overRefund.status, "PROCESSED");
  assert.deepEqual(harness.calls.variables.map((item) => item.debitInput.debitAmount.amount), ["2.50", "7.50"]);
  assert.equal(harness.state.grant.reversedAmount, "10.00");
  assert.equal(harness.state.grant.status, "REVERSED");
  assert.equal(harness.state.reversals.length, 2);
  assert.equal(harness.state.ledger.reduce((sum, row) => sum + Number(row.amount), 0), 10);
});

test("multiple partial refunds remain cumulative and refund order does not change total reversal", async () => {
  async function run(order) {
    const harness = createHarness({ grant: makeGrant({
      amount: "7.00",
      rewardBaseAmount: "70.00",
      ruleSnapshot: { version: 2, rewardBase: "ORDER_SUBTOTAL", productMode: "ALL", productIds: "[]" },
    }) });
    for (const [id, amount] of order) {
      await process(harness, refund(id, [line("101", amount)]));
    }
    return harness;
  }

  const a = await run([["a1", "20.00"], ["a2", "30.00"], ["a3", "20.00"]]);
  const b = await run([["b1", "20.00"], ["b2", "20.00"], ["b3", "30.00"]]);
  assert.equal(a.state.grant.reversedAmount, "7.00");
  assert.equal(b.state.grant.reversedAmount, "7.00");
  assert.equal(a.state.ledger.reduce((sum, row) => sum + Number(row.amount), 0), 7);
  assert.equal(b.state.ledger.reduce((sum, row) => sum + Number(row.amount), 0), 7);
});

test("concurrent and duplicate refund processing reserve and debit one refund only once", async () => {
  const harness = createHarness();
  const payload = refund("same-refund", [line("101", "25.00")]);
  const [first, duplicate] = await Promise.all([
    process(harness, payload),
    process(harness, payload),
  ]);

  assert.ok(["PROCESSED", "RETRY"].includes(first.status));
  assert.ok(["PROCESSED", "RETRY"].includes(duplicate.status));
  assert.equal(harness.calls.graphql, 1);
  assert.equal(harness.state.reversals.length, 1);
  assert.equal(harness.state.ledger.length, 1);
  const replay = await process(harness, payload);
  assert.equal(replay.status, "PROCESSED");
  assert.equal(harness.calls.graphql, 1);
});

test("refund arriving before fulfillment waits and can be recovered after the grant is issued", async () => {
  const harness = createHarness({ grant: null });
  const payload = refund("early-refund", [line("101", "25.00")]);
  const early = await process(harness, payload);
  assert.equal(early.status, "RETRY");
  assert.equal(harness.calls.graphql, 0);

  harness.state.grant = structuredClone(makeGrant());
  const recovered = await process(harness, payload);
  assert.equal(recovered.status, "PROCESSED");
  assert.equal(harness.calls.graphql, 1);
});

test("missing currency, product, subtotal, or line details become review work without a debit", async () => {
  const cases = [
    refund("missing-currency", [line("101", "25.00", null)]),
    refund("missing-product", [line(null, "25.00")]),
    refund("missing-subtotal", [line("101", null)]),
    refund("missing-lines", []),
  ];

  for (const payload of cases) {
    const harness = createHarness();
    const result = await process(harness, payload);
    assert.equal(result.status, "REVIEW_REQUIRED");
    assert.equal(harness.calls.graphql, 0);
    assert.equal(harness.state.reversals[0].status, "REVIEW_REQUIRED");
  }
});

test("payment-only refund with complete details is review-only and never debits Store Credit", async () => {
  const harness = createHarness();
  const result = await process(harness, { ...refund("payment-only", []), paymentRefundRecorded: true });
  assert.equal(result.status, "REVIEW_REQUIRED");
  assert.match(result.reason, /^PAYMENT_ONLY_REFUND_NO_LINE_ITEMS:/);
  assert.equal(harness.calls.graphql, 0);
  assert.equal(harness.state.reversals[0].amount, "0");
  assert.equal(harness.state.ledger.length, 0);
});

test("shipping-only and tax/adjustment-only refunds remain review-only", async () => {
  for (const [id, category, code] of [
    ["shipping-only", "SHIPPING_ONLY", "SHIPPING_ONLY_REFUND_NO_LINE_ITEMS"],
    ["tax-only", "TAX_OR_ADJUSTMENT_ONLY", "TAX_OR_ADJUSTMENT_ONLY_REFUND_NO_LINE_ITEMS"],
  ]) {
    const harness = createHarness();
    const result = await process(harness, { ...refund(id, []), nonMerchandiseRefundType: category });
    assert.equal(result.status, "REVIEW_REQUIRED");
    assert.match(result.reason, new RegExp("^" + code + ":"));
    assert.equal(harness.calls.graphql, 0);
    assert.equal(harness.state.ledger.length, 0);
  }
});

test("incomplete webhook payload fetches complete Shopify refund details before calculation", async () => {
  const calls = [];
  const harness = createHarness({
    adminBehavior: async (_count, options, query) => {
      calls.push({ query, variables: options.variables });
      if (query.includes("CreditFlowCompleteRefund")) {
        return { ok: true, status: 200, json: async () => ({ data: { node: {
          __typename: "Refund",
          id: "gid://shopify/Refund/api-fallback",
          refundLineItems: {
            edges: [{ node: {
              subtotalSet: { shopMoney: { amount: "25.00", currencyCode: "USD" } },
              lineItem: { product: { id: "gid://shopify/Product/101" } },
            } }],
            pageInfo: { hasNextPage: false, endCursor: null },
          },
          refundShippingLines: { edges: [], pageInfo: { hasNextPage: false, endCursor: null } },
          orderAdjustments: { edges: [], pageInfo: { hasNextPage: false, endCursor: null } },
          transactions: {
            edges: [{ node: {
              kind: "REFUND", status: "SUCCESS",
              amountSet: { shopMoney: { amount: "1449.00", currencyCode: "USD" } },
            } }],
            pageInfo: { hasNextPage: false, endCursor: null },
          },
        } } }) };
      }
      return { ok: true, status: 200, json: async () => ({ data: {
        storeCreditAccountDebit: {
          storeCreditAccountTransaction: { id: "gid://shopify/StoreCreditAccountDebitTransaction/api-fallback" },
          userErrors: [],
        },
      } }) };
    },
  });
  const result = await process(harness, { ...refund("api-fallback", []), detailsComplete: false });
  assert.equal(result.status, "PROCESSED");
  assert.equal(calls.length, 2);
  assert.match(calls[0].query, /CreditFlowCompleteRefund/);
  assert.equal(calls[0].variables.id, "gid://shopify/Refund/api-fallback");
  assert.equal(calls[1].variables.id, "gid://shopify/StoreCreditAccount/51");
  assert.equal(calls[1].variables.debitInput.debitAmount.amount, "2.50");
  assert.equal(harness.state.reversals[0].refundedBaseAmount, "25.00");
});

test("incomplete Shopify refund lookup stays in manual review without debit", async () => {
  const harness = createHarness({
    adminBehavior: async () => ({ ok: true, status: 200, json: async () => ({ data: { node: null } }) }),
  });
  const result = await process(harness, { ...refund("incomplete-lookup", []), detailsComplete: false });
  assert.equal(result.status, "REVIEW_REQUIRED");
  assert.match(result.reason, /^REFUND_DETAILS_INCOMPLETE:/);
  assert.equal(harness.calls.graphql, 1);
  assert.equal(harness.state.ledger.length, 0);
});

test("refund debits target the exact Shopify account saved with the issued grant", async () => {
  const harness = createHarness();
  const result = await process(harness, refund("account-id", [line("101", "25.00")]));

  assert.equal(result.status, "PROCESSED");
  assert.equal(harness.calls.variables[0].id, "gid://shopify/StoreCreditAccount/51");
  assert.notEqual(harness.calls.variables[0].id, "gid://shopify/Customer/42");
});

test("legacy grant without a saved Shopify account ID is reviewed without a debit", async () => {
  const harness = createHarness({ grant: makeGrant({ shopifyAccountGid: null }) });
  const result = await process(harness, refund("missing-account", [line("101", "25.00")]));

  assert.equal(result.status, "REVIEW_REQUIRED");
  assert.equal(harness.calls.graphql, 0);
  assert.equal(harness.state.reversals[0].status, "REVIEW_REQUIRED");
});

test("a legacy grant without an immutable snapshot is reviewed even when a mutable rule remains linked", async () => {
  const harness = createHarness({ grant: makeGrant({ ruleSnapshot: null }) });
  const result = await process(harness, refund("legacy", [line("101", "25.00")]));
  assert.equal(result.status, "REVIEW_REQUIRED");
  assert.match(result.reason, /immutable reward-rule snapshot/);
  assert.equal(harness.calls.graphql, 0);
});

test("ambiguous Shopify debit timeout is review-only and never blindly retried", async () => {
  const harness = createHarness({
    adminBehavior: async () => { throw new Error("request timed out after submission"); },
  });
  const payload = refund("timeout", [line("101", "25.00")]);
  const first = await process(harness, payload);
  const retry = await process(harness, payload);

  assert.equal(first.status, "REVIEW_REQUIRED");
  assert.equal(retry.status, "REVIEW_REQUIRED");
  assert.equal(harness.calls.graphql, 1);
  assert.equal(harness.state.reversals[0].status, "REVIEW_REQUIRED");
  assert.equal(harness.state.ledger.length, 0);
});

test("insufficient Shopify Store Credit is review-only and does not fabricate a reversal", async () => {
  const harness = createHarness({
    adminBehavior: async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        data: { storeCreditAccountDebit: { storeCreditAccountTransaction: null, userErrors: [{ message: "Insufficient available balance" }] } },
      }),
    }),
  });
  const result = await process(harness, refund("insufficient", [line("101", "25.00")]));
  assert.equal(result.status, "REVIEW_REQUIRED");
  assert.equal(harness.state.reversals[0].status, "REVIEW_REQUIRED");
  assert.equal(harness.state.grant.reversedAmount, "0.00");
  assert.equal(harness.state.ledger.length, 0);
});

test("confirmed Shopify transaction ID survives a failed local metadata commit", async () => {
  const harness = createHarness();
  harness.state.failFinalCommit = true;
  const result = await process(harness, refund("commit-failure", [line("101", "25.00")]));

  assert.equal(result.status, "REVIEW_REQUIRED");
  assert.equal(harness.calls.graphql, 1);
  assert.equal(harness.state.reversals[0].status, "REVIEW_REQUIRED");
  assert.equal(harness.state.reversals[0].shopifyTransactionGid, "gid://shopify/StoreCreditAccountDebitTransaction/1");
  assert.equal(harness.state.ledger.length, 0);
});

test("confirmed partial reversals queue one linked branded email per refund", async () => {
  const harness = createHarness({ emailMode: "CREDITFLOW_CUSTOM" });
  const firstPayload = refund("partial-1", [line("101", "25.00")]);
  const secondPayload = refund("partial-2", [line("101", "25.00")]);

  assert.equal((await process(harness, firstPayload)).status, "PROCESSED");
  assert.equal((await process(harness, secondPayload)).status, "PROCESSED");
  assert.equal((await process(harness, firstPayload)).status, "PROCESSED");

  assert.equal(harness.state.notifications.length, 2);
  assert.deepEqual(harness.state.notifications.map((item) => item.metadata.amount), ["2.50", "2.50"]);
  assert.equal(new Set(harness.state.notifications.map((item) => item.dedupeKey)).size, 2);
  for (const notification of harness.state.notifications) {
    const reversal = harness.state.reversals.find((item) => item.id === notification.creditReversalId);
    assert.equal(reversal.status, "REVERSED");
    assert.equal(reversal.shopifyTransactionGid != null, true);
    assert.equal(notification.type, "CREDIT_REVERSED");
    assert.equal(notification.refundGid, reversal.refundGid);
  }
});

test("reversal email queue respects the customer preference and current merchant channel", async () => {
  const cases = [
    { emailMode: "CREDITFLOW_CUSTOM", notifyCustomer: false },
    { emailMode: "SHOPIFY_NATIVE", notifyCustomer: true },
    { emailMode: "DISABLED", notifyCustomer: true },
  ];
  for (const item of cases) {
    const harness = createHarness({
      emailMode: item.emailMode,
      grant: makeGrant({
        ruleSnapshot: { version: 2, rewardBase: "ELIGIBLE_ITEMS", productMode: "INCLUDE", productIds: '["101"]', notifyCustomer: item.notifyCustomer },
      }),
    });
    await process(harness, refund("preference-" + item.emailMode + String(item.notifyCustomer), [line("101", "25.00")]));
    assert.equal(harness.state.notifications.length, 0);
  }
});

test("uncertain or review-required reversal never queues a customer email", async () => {
  const harness = createHarness({
    emailMode: "CREDITFLOW_CUSTOM",
    adminBehavior: async () => { throw new Error("request timed out after submission"); },
  });
  const result = await process(harness, refund("uncertain-email", [line("101", "25.00")]));
  assert.equal(result.status, "REVIEW_REQUIRED");
  assert.equal(harness.state.notifications.length, 0);
  assert.equal(harness.state.reversals[0].status, "REVIEW_REQUIRED");
});

after(async () => {
  await rm(serviceBundle, { force: true });
});

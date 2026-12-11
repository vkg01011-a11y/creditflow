function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function optionalText(value) {
  if (typeof value === "string" && value.trim()) return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return null;
}

function resourceGid(value, resource) {
  const text = optionalText(value);
  if (!text) return null;
  if (text.startsWith("gid://shopify/" + resource + "/")) return text;
  if (/^\d+$/.test(text)) return "gid://shopify/" + resource + "/" + text;
  return null;
}

export function normalizeFulfillmentOrder(payload) {
  if (!isRecord(payload)) {
    throw new TypeError("Fulfillment webhook payload must be an object.");
  }

  const rawCustomer = isRecord(payload.customer) ? payload.customer : null;
  const customerGid = resourceGid(
    rawCustomer?.admin_graphql_api_id ?? rawCustomer?.id,
    "Customer",
  );
  const orderGid = resourceGid(
    payload.admin_graphql_api_id ?? payload.id,
    "Order",
  );

  if (!orderGid) {
    throw new TypeError("Fulfillment webhook is missing a valid order ID.");
  }

  const rawShipping = isRecord(payload.shipping_address)
    ? payload.shipping_address
    : null;

  const lineItems = Array.isArray(payload.line_items)
    ? payload.line_items.filter(isRecord).map((line) => ({
        product_id: line.product_id ?? null,
        quantity: Number(line.quantity ?? 0),
        price: String(line.price ?? "0"),
        total_discount: String(line.total_discount ?? "0"),
      }))
    : [];

  const discountCodes = Array.isArray(payload.discount_codes)
    ? payload.discount_codes
        .map((item) => {
          if (typeof item === "string") return item;
          if (isRecord(item)) return optionalText(item.code);
          return null;
        })
        .filter(Boolean)
    : [];

  return {
    id: optionalText(payload.id),
    name: optionalText(payload.name),
    admin_graphql_api_id: orderGid,
    fulfillment_status: optionalText(payload.fulfillment_status),
    created_at: optionalText(payload.created_at),
    customer: customerGid
      ? { admin_graphql_api_id: customerGid }
      : null,
    customerGid,
    currency: optionalText(payload.currency),
    payment_gateway_names: Array.isArray(payload.payment_gateway_names)
      ? payload.payment_gateway_names
          .map(optionalText)
          .filter(Boolean)
      : [],
    financial_status: optionalText(payload.financial_status),
    current_subtotal_price: optionalText(payload.current_subtotal_price),
    subtotal_price: optionalText(payload.subtotal_price),
    tags: typeof payload.tags === "string" ? payload.tags : "",
    discount_codes: discountCodes,
    shipping_address: rawShipping
      ? {
          country_code: optionalText(rawShipping.country_code),
          country_code_v2: optionalText(rawShipping.country_code_v2),
        }
      : null,
    line_items: lineItems,
  };
}

export function normalizeCustomerPrivacyPayload(topic, payload) {
  if (!isRecord(payload)) {
    throw new TypeError("Privacy webhook payload must be an object.");
  }

  if (topic === "CUSTOMERS_DATA_REQUEST" || topic === "CUSTOMERS_REDACT") {
    const rawCustomer = isRecord(payload.customer) ? payload.customer : null;
    const customerGid = resourceGid(rawCustomer?.id, "Customer");

    if (!customerGid) {
      throw new TypeError("Privacy webhook is missing a valid customer ID.");
    }

    const orderField =
      topic === "CUSTOMERS_DATA_REQUEST"
        ? payload.orders_requested
        : payload.orders_to_redact;

    const requestedOrderIds = Array.isArray(orderField)
      ? orderField
          .map((id) => resourceGid(id, "Order"))
          .filter(Boolean)
      : [];

    return {
      customerGid,
      requestedOrderIds,
    };
  }

  if (topic === "SHOP_REDACT") {
    return {
      shopId: optionalText(payload.shop_id),
    };
  }

  throw new TypeError("Unsupported privacy webhook topic.");
}

/**
 * Persist only the minimum refund facts needed for safe reconciliation.
 * Customer details, payment gateway names and merchant notes are discarded.
 */
export function normalizeRefundPayload(payload) {
  if (!isRecord(payload)) {
    throw new TypeError("Refund webhook payload must be an object.");
  }

  const refundGid = resourceGid(
    payload.admin_graphql_api_id ?? payload.id,
    "Refund",
  );
  const orderGid = resourceGid(
    payload.order_id ??
      (isRecord(payload.order)
        ? payload.order.admin_graphql_api_id ?? payload.order.id
        : null),
    "Order",
  );

  if (!refundGid) {
    throw new TypeError("Refund webhook is missing a valid refund ID.");
  }
  if (!orderGid) {
    throw new TypeError("Refund webhook is missing a valid order ID.");
  }

  const lineItemsPresent = Array.isArray(payload.refund_line_items);
  const transactionsPresent = Array.isArray(payload.transactions);
  const shippingLinesPresent = Array.isArray(payload.refund_shipping_lines);
  const adjustmentsPresent = Array.isArray(payload.order_adjustments);
  const rawLines = lineItemsPresent ? payload.refund_line_items : [];
  const rawTransactions = transactionsPresent ? payload.transactions : [];
  const rawShippingLines = shippingLinesPresent ? payload.refund_shipping_lines : [];
  const rawAdjustments = adjustmentsPresent ? payload.order_adjustments : [];

  const lineItems = rawLines.filter(isRecord).map((line) => {
    const rawLineItem = isRecord(line.line_item) ? line.line_item : null;
    const shopMoney = isRecord(line.subtotal_set) &&
      isRecord(line.subtotal_set.shop_money)
      ? line.subtotal_set.shop_money
      : null;

    const rawSubtotal = optionalText(shopMoney?.amount ?? line.subtotal);
    const subtotal = rawSubtotal && /^\d+(?:\.\d+)?$/.test(rawSubtotal)
      ? rawSubtotal
      : null;

    const productId = optionalText(rawLineItem?.product_id);

    return {
      productId: productId && /^\d+$/.test(productId) ? productId : null,
      subtotal,
      currencyCode: optionalText(shopMoney?.currency_code)?.toUpperCase() ?? null,
    };
  });

  const paymentRefundRecorded = rawTransactions.some((transaction) => {
    if (!isRecord(transaction)) return false;
    const kind = optionalText(transaction.kind)?.toUpperCase();
    const status = optionalText(transaction.status)?.toUpperCase();
    const amount = optionalText(transaction.amount);
    return kind === "REFUND" && status === "SUCCESS" &&
      amount !== null && /^\d+(?:\.\d+)?$/.test(amount) && Number(amount) > 0;
  });

  const hasShippingRefund = rawShippingLines.some((line) => {
    if (!isRecord(line)) return false;
    const subtotal = optionalText(line.subtotal);
    const shippingMoneySet = isRecord(line.subtotal_amount_set)
      ? line.subtotal_amount_set
      : line.subtotal_set;
    const shopMoney = isRecord(shippingMoneySet) && isRecord(shippingMoneySet.shop_money)
      ? optionalText(shippingMoneySet.shop_money.amount)
      : null;
    const value = shopMoney ?? subtotal;
    return value !== null && /^\d+(?:\.\d+)?$/.test(value) && Number(value) > 0;
  });

  const hasShippingTaxRefund = rawShippingLines.some((line) => {
    if (!isRecord(line)) return false;
    const shopMoney = isRecord(line.tax_amount_set) && isRecord(line.tax_amount_set.shop_money)
      ? optionalText(line.tax_amount_set.shop_money.amount)
      : null;
    return shopMoney !== null && /^\d+(?:\.\d+)?$/.test(shopMoney) && Number(shopMoney) > 0;
  });

  const validAmount = (value) => {
    const amount = optionalText(value);
    return amount !== null && /^\d+(?:\.\d+)?$/.test(amount);
  };
  const validShopMoney = (value) =>
    isRecord(value) && isRecord(value.shop_money) &&
    validAmount(value.shop_money.amount) &&
    /^[A-Z]{3}$/.test(String(value.shop_money.currency_code ?? "").toUpperCase());

  const transactionsComplete = rawTransactions.every((transaction) =>
    isRecord(transaction) &&
    optionalText(transaction.kind) !== null &&
    optionalText(transaction.status) !== null &&
    validAmount(transaction.amount) &&
    /^[A-Z]{3}$/.test(String(transaction.currency ?? transaction.currency_code ?? "").toUpperCase())
  );
  const shippingDetailsComplete = rawShippingLines.every((line) => {
    if (!isRecord(line)) return false;
    const subtotalSet = isRecord(line.subtotal_amount_set)
      ? line.subtotal_amount_set
      : line.subtotal_set;
    return validShopMoney(subtotalSet) && validShopMoney(line.tax_amount_set);
  });
  const adjustmentDetailsComplete = rawAdjustments.every((adjustment) =>
    isRecord(adjustment) &&
    validShopMoney(adjustment.amount_set) &&
    validShopMoney(adjustment.tax_amount_set)
  );

  const detailsComplete =
    lineItemsPresent && transactionsPresent && shippingLinesPresent &&
    adjustmentsPresent &&
    rawLines.length === lineItems.length &&
    rawLines.every(isRecord) &&
    transactionsComplete &&
    shippingDetailsComplete &&
    adjustmentDetailsComplete &&
    lineItems.every((line) =>
      line.subtotal !== null && line.currencyCode !== null && line.productId !== null
    );

  return {
    refundGid,
    orderGid,
    lineItems,
    detailsComplete,
    paymentRefundRecorded,
    nonMerchandiseRefundType: hasShippingRefund
      ? "SHIPPING_ONLY"
      : rawAdjustments.length > 0 || hasShippingTaxRefund
        ? "TAX_OR_ADJUSTMENT_ONLY"
        : null,
  };
}

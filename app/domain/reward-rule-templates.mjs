function condition(field, operator, value) {
  return { field, operator, value };
}

function group(logic, rules = []) {
  return { logic, rules };
}

const shared = {
  rewardType: "PERCENTAGE",
  percentage: "2",
  fixedAmount: "100",
  rewardBase: "ORDER_SUBTOTAL",
  minimumOrderValue: "",
  maximumReward: "",
  productMode: "ALL",
  productIds: [],
  collectionMode: "ALL",
  collectionIds: [],
  startsOn: "",
  endsOn: "",
  requirePrepaid: false,
  expiryDays: "90",
  notifyCustomer: true,
  priority: "100",
};

const templates = [
  {
    id: "welcome",
    name: "Welcome cashback",
    description: "Give store credit on the first order, after it is fulfilled.",
    form: {
      ...shared,
      name: "Welcome cashback",
      description: "Reward a customer’s first Shopify order after it is fulfilled.",
      percentage: "5",
      maximumReward: "1000",
      priority: "10",
      conditions: {
        version: 2,
        logic: "AND",
        groups: [group("AND", [condition("CUSTOMER_PREVIOUS_ORDER_COUNT", "EQUALS", "0")])],
      },
    },
  },
  {
    id: "returning-customer",
    name: "Returning customer",
    description: "Reward orders from customers who have purchased before.",
    form: {
      ...shared,
      name: "Returning customer reward",
      description: "Reward returning customers after their order is fulfilled.",
      percentage: "3",
      conditions: {
        version: 2,
        logic: "AND",
        groups: [group("AND", [condition("CUSTOMER_PREVIOUS_ORDER_COUNT", "GREATER_THAN_OR_EQUAL", "1")])],
      },
    },
  },
  {
    id: "vip-customer",
    name: "VIP customer cashback",
    description: "Reward customers with at least three previous orders.",
    form: {
      ...shared,
      name: "VIP customer cashback",
      description: "Reward established customers after their order is fulfilled.",
      percentage: "5",
      maximumReward: "1000",
      priority: "20",
      conditions: {
        version: 2,
        logic: "AND",
        groups: [group("AND", [condition("CUSTOMER_PREVIOUS_ORDER_COUNT", "GREATER_THAN_OR_EQUAL", "3")])],
      },
    },
  },
  {
    id: "win-back",
    name: "Win-back reward",
    description: "Reward a customer returning after at least 60 days away.",
    form: {
      ...shared,
      name: "Welcome back reward",
      description: "Reward customers who return after a 60-day gap between orders.",
      percentage: "5",
      maximumReward: "1000",
      priority: "20",
      conditions: {
        version: 2,
        logic: "AND",
        groups: [group("AND", [condition("DAYS_SINCE_PREVIOUS_ORDER", "GREATER_THAN_OR_EQUAL", "60")])],
      },
    },
  },
  {
    id: "high-value-order",
    name: "High-value purchase",
    description: "Reward fulfilled orders with a subtotal of at least 5,000 in the shop’s currency.",
    form: {
      ...shared,
      name: "High-value purchase reward",
      description: "Reward larger orders after they are fulfilled.",
      percentage: "4",
      maximumReward: "1000",
      conditions: {
        version: 2,
        logic: "AND",
        groups: [group("AND", [condition("ORDER_SUBTOTAL", "GREATER_THAN_OR_EQUAL", "5000")])],
      },
    },
  },
  {
    id: "selected-products",
    name: "Product launch reward",
    description: "Choose products, then reward only their eligible value after fulfillment.",
    form: {
      ...shared,
      name: "Product launch reward",
      description: "Reward orders containing selected launch products.",
      percentage: "5",
      rewardBase: "ELIGIBLE_ITEMS",
      productMode: "INCLUDE",
      productIds: [],
      conditions: { version: 2, logic: "AND", groups: [group("AND")] },
    },
  },
];

export function listRewardRuleTemplates() {
  return templates.map(({ id, name, description }) => ({ id, name, description }));
}

export function getRewardRuleTemplate(id) {
  const template = templates.find((item) => item.id === id);
  return template ? structuredClone(template.form) : null;
}

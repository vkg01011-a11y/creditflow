import { useState } from "react";
import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { Form, useActionData, useLoaderData } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";
import db from "../db.server";
import "../styles/promotional-widgets.css";
import { normalizePromotionalWidgetSettings } from "../domain/promotional-widgets.mjs";

type WidgetRecord = {
  id: string;
  automationRuleId: string | null;
  name: string;
  placements: string[];
  headline: string;
  description: string | null;
  message: string;
  supportingText: string | null;
  termsAndConditions: string | null;
  ctaLabel: string | null;
  ctaUrl: string | null;
  profileHeadline: string;
  profileMessage: string;
  style: string;
  rewardDisplay: string;
  accentColor: string;
  backgroundColor: string;
  textColor: string;
  borderRadius: number;
  fontSize: number;
  icon: string;
  mobilePresentation: string;
  startsAt: string | null;
  endsAt: string | null;
  scheduleTimeZone: string;
  priority: number;
  enabled: boolean;
};

type RuleOption = {
  id: string;
  name: string;
  rewardType: string;
  percentage: unknown;
  fixedAmount: unknown;
  rewardBase: string;
};

type ActionResult = { success: boolean; message: string; id?: string };
type SetupLink = { label: string; url: string; hint: string };
type TemplatePreset = {
  id: string;
  title: string;
  placementLabel: string;
  description: string;
  art: string;
  defaults: Record<string, unknown>;
};

const LABELS: Record<string, string> = {
  PRODUCT: "Product page",
  CART: "Cart page",
  CHECKOUT: "Checkout",
  CUSTOMER_PROFILE: "Customer account",
};

const DEFAULTS = {
  name: "Store Credit promotion",
  placements: ["PRODUCT"],
  headline: "Earn Store Credit with this purchase",
  description: "A little extra thank-you for shopping with us.",
  message: "Complete this purchase and earn {{credit_amount}} in Shopify Store Credit.",
  supportingText: "Credit is confirmed and issued after your order is fulfilled.",
  termsAndConditions: "Eligibility is based on the active reward rules.",
  ctaLabel: "",
  ctaUrl: "",
  profileHeadline: "Your next order can earn Store Credit",
  profileMessage: "Shop with us to earn Store Credit on eligible orders.",
  style: "CARD",
  rewardDisplay: "AMOUNT",
  accentColor: "#287A5A",
  backgroundColor: "#F2FAF5",
  textColor: "#183B2D",
  borderRadius: 12,
  fontSize: 14,
  icon: "GIFT",
  mobilePresentation: "STACKED",
  startsAt: "",
  endsAt: "",
  scheduleTimeZone: "UTC",
  priority: 100,
  enabled: false,
  automationRuleId: "",
};

const TEMPLATES: TemplatePreset[] = [
  {
    id: "PRODUCT",
    title: "Cashback – Product promotion",
    placementLabel: "Product page",
    description: "Show the estimated Store Credit beside the product and Add to cart area.",
    art: "product",
    defaults: {
      name: "Product promotion",
      placements: ["PRODUCT"],
      headline: "Earn Store Credit on this item",
      description: "A reward for choosing us.",
      message: "Buy this item and earn {{credit_amount}} in Shopify Store Credit.",
      style: "CARD",
      accentColor: "#287A5A",
      backgroundColor: "#F2FAF5",
      textColor: "#183B2D",
      icon: "GIFT",
    },
  },
  {
    id: "CART",
    title: "Cashback – Cart promotion",
    placementLabel: "Cart page",
    description: "Remind customers how much Store Credit their current cart can earn.",
    art: "cart",
    defaults: {
      name: "Cart promotion",
      placements: ["CART"],
      headline: "Your cart earns Store Credit",
      description: "A little more value in every eligible order.",
      message: "Complete your order and earn {{credit_amount}} in Shopify Store Credit.",
      style: "BANNER",
      accentColor: "#A16A13",
      backgroundColor: "#FFF7E6",
      textColor: "#513A16",
      icon: "GIFT",
    },
  },
  {
    id: "CHECKOUT",
    title: "Checkout reward reminder",
    placementLabel: "Checkout",
    description: "Keep the reward visible while customers complete their purchase.",
    art: "checkout",
    defaults: {
      name: "Checkout reward",
      placements: ["CHECKOUT"],
      headline: "You are earning Store Credit",
      description: "Your eligible purchase comes with a reward.",
      message: "Complete checkout to earn {{credit_amount}} in Shopify Store Credit.",
      style: "COMPACT",
      accentColor: "#287A5A",
      backgroundColor: "#F2FAF5",
      textColor: "#183B2D",
      icon: "SPARKLES",
    },
  },
  {
    id: "CUSTOMER_PROFILE",
    title: "Customer account promotion",
    placementLabel: "Customer account",
    description: "Encourage signed-in customers to shop and earn Store Credit again.",
    art: "account",
    defaults: {
      name: "Customer account reminder",
      placements: ["CUSTOMER_PROFILE"],
      headline: "Your next order can earn Store Credit",
      message: "Shop with us to earn Store Credit on eligible orders.",
      profileHeadline: "Your next order can earn Store Credit",
      profileMessage: "Shop with us to earn Store Credit on eligible orders.",
      style: "INLINE",
      accentColor: "#287A5A",
      backgroundColor: "#F2FAF5",
      textColor: "#183B2D",
      icon: "GIFT",
    },
  },
];

export async function loader({ request }: LoaderFunctionArgs) {
  const { session } = await authenticate.admin(request);
  const [widgets, activeRewardRules] = await Promise.all([
    db.promotionalWidget.findMany({
      where: { shop: session.shop },
      orderBy: [{ priority: "asc" }, { createdAt: "desc" }],
    }),
    db.automationRule.findMany({
      where: { shop: session.shop, enabled: true, archivedAt: null, trigger: "ORDER_FULFILLED" },
      orderBy: [{ priority: "asc" }, { createdAt: "asc" }],
      select: { id: true, name: true, rewardType: true, percentage: true, fixedAmount: true, rewardBase: true },
    }),
  ]);

  const shopBase = "https://" + session.shop;
  const apiKey = process.env.SHOPIFY_API_KEY || "cdf8254d863fe585eb72dbd78a68b732";
  function themeBlockUrl(template: string, blockHandle: string) {
    const url = new URL(shopBase + "/admin/themes/current/editor");
    url.searchParams.set("template", template);
    url.searchParams.set("addAppBlockId", apiKey + "/" + blockHandle);
    url.searchParams.set("target", "mainSection");
    return url.toString();
  }

  return {
    widgets: widgets as WidgetRecord[],
    activeRewardRules: activeRewardRules as RuleOption[],
    setupLinks: {
      PRODUCT: {
        label: "Add product block",
        url: themeBlockUrl("product", "product-reward"),
        hint: "Opens the product template in your published theme editor.",
      },
      CART: {
        label: "Add cart block",
        url: themeBlockUrl("cart", "cart-reward"),
        hint: "Opens the cart template in your published theme editor.",
      },
      CHECKOUT: {
        label: "Open checkout editor",
        url: shopBase + "/admin/settings/checkout",
        hint: "Choose Customize, then add the CreditFlow checkout app block.",
      },
      CUSTOMER_PROFILE: {
        label: "Open customer accounts",
        url: shopBase + "/admin/settings/customer_accounts",
        hint: "Open the customer accounts editor and add the CreditFlow profile block.",
      },
    } satisfies Record<string, SetupLink>,
  };
}

export async function action({ request }: ActionFunctionArgs) {
  const { session } = await authenticate.admin(request);
  const form = await request.formData();
  const operation = String(form.get("operation") || "");

  if (operation === "delete") {
    const id = String(form.get("id") || "").trim();
    if (!id) return Response.json({ success: false, message: "Widget ID is missing." } satisfies ActionResult);
    const result = await db.promotionalWidget.deleteMany({ where: { id, shop: session.shop } });
    return Response.json({
      success: result.count > 0,
      message: result.count > 0 ? "Widget deleted." : "Widget was not found for this store.",
    } satisfies ActionResult);
  }

  if (operation === "toggle") {
    const id = String(form.get("id") || "").trim();
    if (!id) return Response.json({ success: false, message: "Widget ID is missing." } satisfies ActionResult);
    const enabled = String(form.get("enabled") || "") === "true";
    const result = await db.promotionalWidget.updateMany({
      where: { id, shop: session.shop },
      data: { enabled },
    });
    return Response.json({
      success: result.count > 0,
      message: result.count > 0
        ? (enabled ? "Widget activated." : "Widget paused.")
        : "Widget was not found for this store.",
    } satisfies ActionResult);
  }

  try {
    const enabledValues = form.getAll("enabled").map(String);
    const settings = normalizePromotionalWidgetSettings({
      name: form.get("name"),
      placements: form.getAll("placements").map(String),
      headline: form.get("headline"),
      description: form.get("description"),
      message: form.get("message"),
      supportingText: form.get("supportingText"),
      termsAndConditions: form.get("termsAndConditions"),
      ctaLabel: form.get("ctaLabel"),
      ctaUrl: form.get("ctaUrl"),
      profileHeadline: form.get("profileHeadline"),
      profileMessage: form.get("profileMessage"),
      style: form.get("style"),
      rewardDisplay: form.get("rewardDisplay"),
      accentColor: form.get("accentColor"),
      backgroundColor: form.get("backgroundColor"),
      textColor: form.get("textColor"),
      borderRadius: form.get("borderRadius"),
      fontSize: form.get("fontSize"),
      icon: form.get("icon"),
      mobilePresentation: form.get("mobilePresentation"),
      startsAt: form.get("startsAt"),
      endsAt: form.get("endsAt"),
      scheduleTimeZone: form.get("scheduleTimeZone"),
      priority: form.get("priority"),
      automationRuleId: form.get("automationRuleId"),
      enabled: enabledValues.includes("true"),
    });

    if (settings.automationRuleId) {
      const rule = await db.automationRule.findFirst({
        where: {
          id: settings.automationRuleId,
          shop: session.shop,
          enabled: true,
          archivedAt: null,
          trigger: "ORDER_FULFILLED",
        },
        select: { id: true },
      });
      if (!rule) throw new TypeError("Choose an active fulfilment reward rule from this store.");
    }

    if (operation === "create") {
      const widget = await db.promotionalWidget.create({
        data: { shop: session.shop, ...settings, enabled: false },
      });
      return Response.json({
        success: true,
        message: "Widget created and paused. Add its block to the selected page, then activate it.",
        id: widget.id,
      } satisfies ActionResult);
    }

    if (operation === "update") {
      const id = String(form.get("id") || "").trim();
      if (!id) return Response.json({ success: false, message: "Widget ID is missing." } satisfies ActionResult);
      const updated = await db.promotionalWidget.updateMany({
        where: { id, shop: session.shop },
        data: settings,
      });
      return Response.json({
        success: updated.count > 0,
        message: updated.count > 0 ? "Widget settings saved." : "Widget was not found for this store.",
      } satisfies ActionResult);
    }

    return Response.json({ success: false, message: "Unsupported widget operation." } satisfies ActionResult);
  } catch (error) {
    return Response.json({
      success: false,
      message: error instanceof TypeError || error instanceof RangeError
        ? error.message
        : "Widget settings could not be saved. Please try again.",
    } satisfies ActionResult);
  }
}

function TemplateArt({ kind }: { kind: string }) {
  return (
    <div className={"cfpw-art cfpw-art--" + kind} aria-hidden="true">
      <div className="cfpw-art-window">
        <span className="cfpw-art-line cfpw-art-line--wide" />
        <span className="cfpw-art-line" />
        <span className="cfpw-art-line" />
        <div className="cfpw-art-promo">
          <span>✦</span>
          <strong>Earn ₹500 Store Credit</strong>
        </div>
      </div>
    </div>
  );
}

function RewardRuleSelect({ rules, selected }: { rules: RuleOption[]; selected?: string | null }) {
  return (
    <label className="cfpw-field">
      <span>Reward rule</span>
      <select name="automationRuleId" defaultValue={selected || ""}>
        <option value="">Use the first matching active rule</option>
        {rules.map((rule) => {
          const reward = rule.rewardType === "PERCENTAGE"
            ? String(rule.percentage) + "%"
            : String(rule.fixedAmount) + " fixed";
          const base = rule.rewardBase === "ELIGIBLE_ITEMS" ? "eligible items" : "order subtotal";
          return <option key={rule.id} value={rule.id}>{rule.name + " · " + reward + " · " + base}</option>;
        })}
      </select>
    </label>
  );
}

function WidgetForm({
  widget,
  template,
  rules,
  operation,
  onCancel,
}: {
  widget?: WidgetRecord;
  template?: TemplatePreset;
  rules: RuleOption[];
  operation: "create" | "update";
  onCancel: () => void;
}) {
  const source: Record<string, unknown> = widget
    ? { ...DEFAULTS, ...widget }
    : { ...DEFAULTS, ...(template?.defaults || {}) };
  const initialPlacements = Array.isArray(source.placements)
    ? (source.placements as string[])
    : ["PRODUCT"];
  const profileOnly = initialPlacements.length === 1 && initialPlacements[0] === "CUSTOMER_PROFILE";

  const hiddenFields: Array<[string, unknown]> = [
    ["description", source.description],
    ["supportingText", source.supportingText],
    ["rewardDisplay", source.rewardDisplay],
    ["accentColor", source.accentColor],
    ["backgroundColor", source.backgroundColor],
    ["textColor", source.textColor],
    ["borderRadius", source.borderRadius],
    ["fontSize", source.fontSize],
    ["icon", source.icon],
    ["mobilePresentation", source.mobilePresentation],
    ["priority", source.priority],
    ["enabled", widget?.enabled ? "true" : "false"],
  ];
  if (profileOnly) hiddenFields.push(["headline", source.headline], ["message", source.message]);

  return (
    <section className="cfpw-form-panel">
      <div className="cfpw-form-heading">
        <div>
          <span className="cfpw-eyebrow">{operation === "create" ? "QUICK SETUP" : "EDIT WIDGET"}</span>
          <h3>{operation === "create" ? "Set up " + (template?.title || "your widget") : "Edit " + widget?.name}</h3>
          <p>Choose where it appears and the reward message customers will see.</p>
        </div>
        <button className="cfpw-icon-button" type="button" onClick={onCancel} aria-label="Close setup">×</button>
      </div>

      <Form method="post" className="cfpw-form">
        <input type="hidden" name="operation" value={operation} />
        {widget ? <input type="hidden" name="id" value={widget.id} /> : null}
        {hiddenFields.map(([name, value]) => (
          <input key={name} type="hidden" name={name} value={String(value ?? "")} />
        ))}

        <div className="cfpw-form-grid">
          <label className="cfpw-field">
            <span>Widget name</span>
            <input name="name" defaultValue={String(source.name || "")} maxLength={80} required />
          </label>
          <RewardRuleSelect rules={rules} selected={widget?.automationRuleId || String(source.automationRuleId || "")} />
        </div>

        <fieldset className="cfpw-placement-fieldset">
          <legend>Show this widget on</legend>
          <div className="cfpw-placement-options">
            {Object.entries(LABELS).map(([value, label]) => (
              <label className="cfpw-placement-option" key={value}>
                <input type="checkbox" name="placements" value={value} defaultChecked={initialPlacements.includes(value)} />
                <span>{label}</span>
              </label>
            ))}
          </div>
        </fieldset>

        <div className="cfpw-form-grid">
          <label className="cfpw-field">
            <span>{profileOnly ? "Account headline" : "Headline"}</span>
            {profileOnly
              ? <input name="profileHeadline" defaultValue={String(source.profileHeadline || "")} maxLength={120} required />
              : <input name="headline" defaultValue={String(source.headline || "")} maxLength={120} required />}
          </label>
          <label className="cfpw-field">
            <span>Display style</span>
            <select name="style" defaultValue={String(source.style || "CARD")}>
              <option value="CARD">Classic card</option>
              <option value="BANNER">Highlight banner</option>
              <option value="COMPACT">Compact strip</option>
              <option value="INLINE">Minimal inline</option>
            </select>
          </label>
        </div>

        <label className="cfpw-field">
          <span>{profileOnly ? "Account message" : "Reward message"}</span>
          {profileOnly
            ? <textarea name="profileMessage" rows={2} maxLength={240} defaultValue={String(source.profileMessage || "")} required />
            : <textarea name="message" rows={2} maxLength={240} defaultValue={String(source.message || "")} required />}
          {!profileOnly ? <small>Use {"{{credit_amount}}"} for the estimated Store Credit amount.</small> : null}
        </label>

        <details className="cfpw-advanced">
          <summary>Customer account text and advanced options</summary>
          {!profileOnly ? (
            <div className="cfpw-form-grid">
              <label className="cfpw-field">
                <span>Account headline</span>
                <input name="profileHeadline" defaultValue={String(source.profileHeadline || "")} maxLength={120} />
              </label>
              <label className="cfpw-field">
                <span>Account message</span>
                <input name="profileMessage" defaultValue={String(source.profileMessage || "")} maxLength={240} />
              </label>
            </div>
          ) : null}
          <div className="cfpw-form-grid">
            <label className="cfpw-field">
              <span>Start date (optional)</span>
              <input name="startsAt" type="datetime-local" defaultValue={String(source.startsAt || "")} />
            </label>
            <label className="cfpw-field">
              <span>End date (optional)</span>
              <input name="endsAt" type="datetime-local" defaultValue={String(source.endsAt || "")} />
            </label>
          </div>
          <div className="cfpw-form-grid">
            <label className="cfpw-field">
              <span>Button label (optional)</span>
              <input name="ctaLabel" maxLength={40} defaultValue={String(source.ctaLabel || "")} placeholder="Shop now" />
            </label>
            <label className="cfpw-field">
              <span>Button link (optional)</span>
              <input name="ctaUrl" maxLength={2048} defaultValue={String(source.ctaUrl || "")} placeholder="/collections/all" />
            </label>
          </div>
          <label className="cfpw-field">
            <span>Terms and eligibility note</span>
            <input name="termsAndConditions" maxLength={500} defaultValue={String(source.termsAndConditions || "")} />
          </label>
          <label className="cfpw-field">
            <span>Schedule timezone</span>
            <input name="scheduleTimeZone" maxLength={64} defaultValue={String(source.scheduleTimeZone || "UTC")} />
          </label>
        </details>

        <div className="cfpw-form-actions">
          <button className="cfpw-button cfpw-button--quiet" type="button" onClick={onCancel}>Cancel</button>
          <button className="cfpw-button cfpw-button--primary" type="submit">
            {operation === "create" ? "Create widget" : "Save changes"}
          </button>
        </div>
        {operation === "create" ? <p className="cfpw-form-footnote">New widgets are created paused. Add the block to your Shopify page, then activate it.</p> : null}
      </Form>
    </section>
  );
}

function WidgetCard({
  widget,
  setupLinks,
  onEdit,
}: {
  widget: WidgetRecord;
  setupLinks: Record<string, SetupLink>;
  onEdit: (id: string) => void;
}) {
  const profileOnly = widget.placements.length === 1 && widget.placements[0] === "CUSTOMER_PROFILE";
  const previewHeadline = profileOnly ? widget.profileHeadline : widget.headline;
  const messageSource = profileOnly ? widget.profileMessage : widget.message;
  const message = messageSource
    .replace(/\{\{\s*credit_amount\s*\}\}/g, "₹500")
    .replace(/\{\{\s*reward_rate\s*\}\}/g, "10%");
  return (
    <article className="cfpw-widget-card">
      <div className={"cfpw-widget-preview cfpw-widget-preview--" + widget.style.toLowerCase()}>
        <span className="cfpw-preview-tag">{widget.placements.map((value) => LABELS[value] || value).join(" · ")}</span>
        <strong>{previewHeadline}</strong>
        <p>{message}</p>
        <b>₹500 Store Credit</b>
      </div>
      <div className="cfpw-widget-info">
        <div className="cfpw-widget-title-row">
          <div>
            <span className="cfpw-eyebrow">PROMOTION WIDGET</span>
            <h3>{widget.name}</h3>
            <p>{widget.placements.map((value) => LABELS[value] || value).join(" · ")}</p>
          </div>
          <span className={widget.enabled ? "cfpw-status cfpw-status--active" : "cfpw-status"}>
            {widget.enabled ? "Active" : "Paused"}
          </span>
        </div>
        <div className="cfpw-widget-links">
          {widget.placements.map((placement) => {
            const link = setupLinks[placement];
            return link ? (
              <a key={placement} className="cfpw-link" href={link.url} target="_blank" rel="noreferrer">
                {link.label} <span aria-hidden="true">↗</span>
              </a>
            ) : null;
          })}
        </div>
        <div className="cfpw-widget-actions">
          <button className="cfpw-button cfpw-button--quiet" type="button" onClick={() => onEdit(widget.id)}>Edit</button>
          <Form method="post">
            <input type="hidden" name="operation" value="toggle" />
            <input type="hidden" name="id" value={widget.id} />
            <input type="hidden" name="enabled" value={widget.enabled ? "false" : "true"} />
            <button className="cfpw-button cfpw-button--secondary" type="submit">
              {widget.enabled ? "Pause" : "Activate"}
            </button>
          </Form>
          <Form method="post" onSubmit={(event) => {
            if (!window.confirm("Permanently delete this widget?")) event.preventDefault();
          }}>
            <input type="hidden" name="operation" value="delete" />
            <input type="hidden" name="id" value={widget.id} />
            <button className="cfpw-button cfpw-button--delete" type="submit">Delete</button>
          </Form>
        </div>
      </div>
    </article>
  );
}

export default function PromotionalWidgetsPage() {
  const data = useLoaderData<typeof loader>();
  const actionData = useActionData<ActionResult>();
  const [tab, setTab] = useState<"ALL" | "ACTIVE" | "PAUSED">("ALL");
  const [selectedTemplate, setSelectedTemplate] = useState<TemplatePreset | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);

  const filteredWidgets = data.widgets.filter((widget) => {
    if (tab === "ACTIVE") return widget.enabled;
    if (tab === "PAUSED") return !widget.enabled;
    return true;
  });
  const activeCount = data.widgets.filter((widget) => widget.enabled).length;
  const pausedCount = data.widgets.length - activeCount;

  return (
    <s-page heading="Promotional widgets">
      <main className="cfpw-page">
        <header className="cfpw-page-header">
          <div>
            <span className="cfpw-kicker">CREDITFLOW · STORE CREDIT PROMOTIONS</span>
            <h2>Promotion widgets</h2>
            <p>Choose a ready-made widget, select its pages, and show customers the Store Credit they can earn.</p>
          </div>
          <div className="cfpw-header-count">
            <strong>{activeCount}</strong>
            <span>active widgets</span>
          </div>
        </header>

        <div className="cfpw-simple-note">
          <strong>One simple setup.</strong> Add a CreditFlow block once to each page you use. It automatically displays all active widgets assigned to that page — no widget IDs, code snippets, or manual theme edits.
        </div>

        {actionData ? (
          <div className={actionData.success ? "cfpw-result" : "cfpw-result cfpw-result--error"} role="status">
            {actionData.message}
          </div>
        ) : null}

        {data.activeRewardRules.length === 0 ? (
          <div className="cfpw-result cfpw-result--warning" role="status">
            No active fulfilled-order reward rule was found. Product, cart, and checkout estimates stay hidden until you activate a reward rule in Automations.
          </div>
        ) : null}

        <section className="cfpw-template-section">
          <div className="cfpw-section-heading">
            <div>
              <h3>Choose a widget</h3>
              <p>Start with a template. You can edit the message and style before activating it.</p>
            </div>
          </div>
          <div className="cfpw-template-grid">
            {TEMPLATES.map((template) => (
              <article className="cfpw-template-card" key={template.id}>
                <TemplateArt kind={template.art} />
                <div className="cfpw-template-copy">
                  <h4>{template.title}</h4>
                  <span className="cfpw-placement-pill">{template.placementLabel}</span>
                  <p>{template.description}</p>
                  <button
                    className="cfpw-button cfpw-button--primary"
                    type="button"
                    onClick={() => {
                      setEditingId(null);
                      setSelectedTemplate(template);
                    }}
                  >
                    Set up
                  </button>
                </div>
              </article>
            ))}
          </div>
        </section>

        {selectedTemplate ? (
          <WidgetForm
            key={"create-" + selectedTemplate.id}
            template={selectedTemplate}
            rules={data.activeRewardRules}
            operation="create"
            onCancel={() => setSelectedTemplate(null)}
          />
        ) : null}

        <section className="cfpw-existing-section">
          <div className="cfpw-section-heading cfpw-existing-heading">
            <div>
              <h3>Your widgets</h3>
              <p>Manage what customers can see on your store.</p>
            </div>
            <div className="cfpw-tabs" role="tablist" aria-label="Filter widgets">
              <button type="button" className={tab === "ALL" ? "is-selected" : ""} onClick={() => setTab("ALL")}>All ({data.widgets.length})</button>
              <button type="button" className={tab === "ACTIVE" ? "is-selected" : ""} onClick={() => setTab("ACTIVE")}>Active ({activeCount})</button>
              <button type="button" className={tab === "PAUSED" ? "is-selected" : ""} onClick={() => setTab("PAUSED")}>Paused ({pausedCount})</button>
            </div>
          </div>

          {filteredWidgets.length ? (
            <div className="cfpw-widget-list">
              {filteredWidgets.map((widget) => (
                <div key={widget.id}>
                  <WidgetCard widget={widget} setupLinks={data.setupLinks} onEdit={setEditingId} />
                  {editingId === widget.id ? (
                    <WidgetForm
                      key={"edit-" + widget.id}
                      widget={widget}
                      rules={data.activeRewardRules}
                      operation="update"
                      onCancel={() => setEditingId(null)}
                    />
                  ) : null}
                </div>
              ))}
            </div>
          ) : (
            <div className="cfpw-empty">
              {tab === "ALL" ? "No widgets yet. Choose a template above to create your first promotion." : "No " + tab.toLowerCase() + " widgets."}
            </div>
          )}
        </section>

        <section className="cfpw-setup-help">
          <h3>Where your blocks appear</h3>
          <div className="cfpw-help-grid">
            <p><strong>Product and cart</strong><span>Open the theme editor from a widget card and place the CreditFlow block where it fits your layout. Your Online Store theme must support app blocks.</span></p>
            <p><strong>Checkout</strong><span>Open Settings → Checkout → Customize, then add the CreditFlow checkout block. Checkout-step availability is controlled by your Shopify plan.</span></p>
            <p><strong>Customer account</strong><span>Open customer account settings and add the CreditFlow profile block. This extension requires Shopify&apos;s new customer accounts.</span></p>
          </div>
          <p className="cfpw-help-foot">The reward amount is an estimate only. Shopify Native Store Credit remains the balance authority, and actual eligibility is rechecked when the order is fulfilled.</p>
        </section>
      </main>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);

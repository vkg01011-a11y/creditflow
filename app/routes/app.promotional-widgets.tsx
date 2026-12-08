import { useEffect, useState } from "react";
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
  widthPercent: number;
  verticalPadding: number;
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
  headline: "You can earn",
  description: "A little extra thank-you for shopping with us.",
  message: "Complete this purchase and earn {{credit_amount}} in Shopify Store Credit.",
  supportingText: "Credit is confirmed and issued after your order is fulfilled.",
  termsAndConditions: "Eligibility is based on the active reward rules.",
  ctaLabel: "",
  ctaUrl: "",
  profileHeadline: "Your next order can earn Store Credit",
  profileMessage: "Shop with us to earn Store Credit on eligible orders.",
  style: "INLINE",
  rewardDisplay: "AMOUNT",
  accentColor: "#287A5A",
  backgroundColor: "#F2FAF5",
  textColor: "#183B2D",
  borderRadius: 8,
  fontSize: 12,
  widthPercent: 100,
  verticalPadding: 6,
  icon: "NONE",
  mobilePresentation: "COMPACT",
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
    title: "Product reward",
    placementLabel: "Product page",
    description: "Show the reward beside the product.",
    art: "product",
    defaults: {
      name: "Product promotion",
      placements: ["PRODUCT"],
      headline: "You can earn",
      description: "A reward for choosing us.",
      message: "Buy this item and earn {{credit_amount}} in Shopify Store Credit.",
      style: "INLINE",
      accentColor: "#287A5A",
      backgroundColor: "#F2FAF5",
      textColor: "#183B2D",
      borderRadius: 8,
      fontSize: 12,
      widthPercent: 100,
      verticalPadding: 6,
      icon: "NONE",
      mobilePresentation: "COMPACT",
    },
  },
  {
    id: "CART",
    title: "Cart reward",
    placementLabel: "Cart page",
    description: "Show the reward for the current cart.",
    art: "cart",
    defaults: {
      name: "Cart promotion",
      placements: ["CART"],
      headline: "Your cart can earn",
      description: "A little more value in every eligible order.",
      message: "Complete your order and earn {{credit_amount}} in Shopify Store Credit.",
      style: "INLINE",
      accentColor: "#287A5A",
      backgroundColor: "#F2FAF5",
      textColor: "#183B2D",
      borderRadius: 8,
      fontSize: 12,
      widthPercent: 100,
      verticalPadding: 6,
      icon: "NONE",
      mobilePresentation: "COMPACT",
    },
  },
  {
    id: "CHECKOUT",
    title: "Checkout reward",
    placementLabel: "Checkout",
    description: "Show the reward during checkout.",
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
    title: "Account reward",
    placementLabel: "Customer account",
    description: "Encourage customers to shop again.",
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
  function themeBlockUrl(template: string, blockHandle: string, target = "mainSection") {
    const url = new URL(shopBase + "/admin/themes/current/editor");
    url.searchParams.set("template", template);
    url.searchParams.set("addAppBlockId", apiKey + "/" + blockHandle);
    url.searchParams.set("target", target);
    return url.toString();
  }

  return {
    widgets: widgets as WidgetRecord[],
    activeRewardRules: activeRewardRules as RuleOption[],
    setupLinks: {
      PRODUCT: {
        label: "Add to product page",
        url: themeBlockUrl("product", "product-reward", "mainSection"),
        hint: "Open the product template, then save the block in the Shopify editor.",
      },
      CART: {
        label: "Add to cart page",
        url: themeBlockUrl("cart", "cart-reward", "newAppsSection"),
        hint: "Open the cart template, then save the block in the Shopify editor.",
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
    const placements = form.getAll("placements").map(String);
    const profileOnly = placements.length === 1 && placements[0] === "CUSTOMER_PROFILE";
    const settings = normalizePromotionalWidgetSettings({
      name: form.get("name"),
      placements,
      headline: form.get("headline"),
      description: form.get("description"),
      message: form.get("message"),
      supportingText: form.get("supportingText"),
      termsAndConditions: form.get("termsAndConditions"),
      ctaLabel: form.get("ctaLabel"),
      ctaUrl: form.get("ctaUrl"),
      profileHeadline: profileOnly ? form.get("headline") : form.get("profileHeadline"),
      profileMessage: profileOnly ? form.get("message") : form.get("profileMessage"),
      style: form.get("style"),
      rewardDisplay: form.get("rewardDisplay"),
      accentColor: form.get("accentColor"),
      backgroundColor: form.get("backgroundColor"),
      textColor: form.get("textColor"),
      borderRadius: form.get("borderRadius"),
      fontSize: form.get("fontSize"),
      widthPercent: form.get("widthPercent"),
      verticalPadding: form.get("verticalPadding"),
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
        data: { shop: session.shop, ...settings, enabled: true },
      });
      return Response.json({
        success: true,
        message: "Widget created. Add it to the selected Shopify page to show it to customers.",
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
  const initialHeadline = profileOnly ? source.profileHeadline : source.headline;
  const initialMessage = profileOnly ? source.profileMessage : source.message;
  const themePlacement = initialPlacements.some((placement) => placement === "PRODUCT" || placement === "CART");
  const initialStyle = themePlacement && source.style === "CARD" ? "INLINE" : String(source.style || "INLINE");

  const hiddenFields: Array<[string, unknown]> = [
    ["description", source.description],
    ["supportingText", source.supportingText],
    ["termsAndConditions", source.termsAndConditions],
    ["ctaLabel", source.ctaLabel],
    ["ctaUrl", source.ctaUrl],
    ["profileHeadline", source.profileHeadline],
    ["profileMessage", source.profileMessage],
    ["rewardDisplay", source.rewardDisplay],
    ["startsAt", source.startsAt],
    ["endsAt", source.endsAt],
    ["scheduleTimeZone", source.scheduleTimeZone],
    ["priority", source.priority],
    ["enabled", widget?.enabled ? "true" : "false"],
  ];


  return (
    <section className="cfpw-form-panel">
      <div className="cfpw-form-heading">
        <div>
          <h3>{operation === "create" ? "Set up " + (template?.title || "your widget") : "Edit " + widget?.name}</h3>
          <p>The template sets the page and design. Just select the reward rule.</p>
        </div>
        <button className="cfpw-icon-button" type="button" onClick={onCancel} aria-label="Close setup">×</button>
      </div>

      <Form method="post" className="cfpw-form">
        <input type="hidden" name="operation" value={operation} />
        {widget ? <input type="hidden" name="id" value={widget.id} /> : null}
        {hiddenFields.map(([name, value]) => (
          <input key={name} type="hidden" name={name} value={String(value ?? "")} />
        ))}
        {initialPlacements.map((placement) => (
          <input key={placement} type="hidden" name="placements" value={placement} />
        ))}

        <div className="cfpw-form-grid cfpw-form-grid--quick">
          <label className="cfpw-field">
            <span>Widget name</span>
            <input name="name" defaultValue={String(source.name || "")} maxLength={80} required />
          </label>
          <RewardRuleSelect rules={rules} selected={widget?.automationRuleId || String(source.automationRuleId || "")} />
        </div>

        <details className="cfpw-customize">
          <summary>{themePlacement ? "Customize strip text" : "Customize message"} <span>Optional</span></summary>
          {themePlacement ? (
            <>
              <input type="hidden" name="message" value={String(source.message || "")} />
              <label className="cfpw-field">
                <span>Strip text</span>
                <input name="headline" defaultValue={String(initialHeadline || "You can earn")} maxLength={120} required />
              </label>
              <small className="cfpw-appearance-hint">The estimated Store Credit amount is added automatically.</small>
            </>
          ) : (
            <>
              <label className="cfpw-field">
                <span>Headline</span>
                <input name="headline" defaultValue={String(initialHeadline || "")} maxLength={120} required />
              </label>
              <label className="cfpw-field">
                <span>Message</span>
                <textarea name="message" rows={2} maxLength={240} defaultValue={String(initialMessage || "")} required />
                <small>Use {"{{credit_amount}}"} to show the calculated reward.</small>
              </label>
            </>
          )}
        </details>

        <details className="cfpw-customize cfpw-appearance">
          <summary>Customize appearance <span>Colors, size and spacing</span></summary>
          <div className="cfpw-appearance-grid">
            <label className="cfpw-field">
              <span>Display style</span>
              <select name="style" defaultValue={initialStyle}>
                <option value="INLINE">Slim strip</option>
                <option value="COMPACT">Compact strip</option>
                <option value="BANNER">Banner</option>
                {!themePlacement ? <option value="CARD">Standard card</option> : null}
              </select>
            </label>
            <label className="cfpw-field">
              <span>Strip width (%)</span>
              <input name="widthPercent" type="number" min="50" max="100" step="5" defaultValue={Number(source.widthPercent ?? 100)} />
            </label>
            <label className="cfpw-field">
              <span>Font size (px)</span>
              <input name="fontSize" type="number" min="11" max="28" defaultValue={Number(source.fontSize ?? 12)} />
            </label>
            <label className="cfpw-field">
              <span>Vertical padding (px)</span>
              <input name="verticalPadding" type="number" min="4" max="18" defaultValue={Number(source.verticalPadding ?? 6)} />
            </label>
            <label className="cfpw-field">
              <span>Corner radius (px)</span>
              <input name="borderRadius" type="number" min="0" max="32" defaultValue={Number(source.borderRadius ?? 8)} />
            </label>
            <label className="cfpw-field">
              <span>Icon</span>
              <select name="icon" defaultValue={String(source.icon || "NONE")}>
                <option value="NONE">No icon</option>
                <option value="SPARKLES">Sparkles</option>
                <option value="GIFT">Gift</option>
                <option value="STAR">Star</option>
                <option value="HEART">Heart</option>
              </select>
            </label>
            <label className="cfpw-field">
              <span>Accent colour</span>
              <input name="accentColor" type="color" defaultValue={String(source.accentColor || "#287A5A")} />
            </label>
            <label className="cfpw-field">
              <span>Background colour</span>
              <input name="backgroundColor" type="color" defaultValue={String(source.backgroundColor || "#F2FAF5")} />
            </label>
            <label className="cfpw-field">
              <span>Text colour</span>
              <input name="textColor" type="color" defaultValue={String(source.textColor || "#183B2D")} />
            </label>
            <label className="cfpw-field">
              <span>Mobile layout</span>
              <select name="mobilePresentation" defaultValue={String(source.mobilePresentation || "COMPACT")}>
                <option value="COMPACT">Compact</option>
                <option value="STACKED">Stacked</option>
              </select>
            </label>
          </div>
          <p className="cfpw-appearance-hint">The theme editor controls where the strip sits on the page. Drag the block beneath Add to cart or Buy it now.</p>
        </details>

        <div className="cfpw-form-actions">
          <button className="cfpw-button cfpw-button--quiet" type="button" onClick={onCancel}>Cancel</button>
          <button className="cfpw-button cfpw-button--primary" type="submit">
            {operation === "create" ? "Create widget" : "Save"}
          </button>
        </div>
        {operation === "create" ? <p className="cfpw-form-footnote">After creating, use Add to Shopify on the widget row.</p> : null}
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
  const label = widget.placements.map((value) => LABELS[value] || value).join(" · ");
  const message = (widget.placements.includes("CUSTOMER_PROFILE") ? widget.profileMessage : widget.message)
    .replace(/\{\{\s*credit_amount\s*\}\}/g, "₹500")
    .replace(/\{\{\s*reward_rate\s*\}\}/g, "10%");
  return (
    <article className="cfpw-widget-row">
      <div className="cfpw-widget-row-main">
        <div className="cfpw-widget-row-mark" aria-hidden="true">✦</div>
        <div className="cfpw-widget-row-copy">
          <strong>{widget.name}</strong>
          <span>{label}</span>
          <small>{message}</small>
        </div>
        <span className={widget.enabled ? "cfpw-status cfpw-status--active" : "cfpw-status"}>
          {widget.enabled ? "Active" : "Paused"}
        </span>
      </div>
      <div className="cfpw-widget-row-actions">
        {widget.placements.map((placement) => {
          const link = setupLinks[placement];
          return link ? (
            <a key={placement} className="cfpw-link" href={link.url} target="_blank" rel="noreferrer">
              {link.label} ↗
            </a>
          ) : null;
        })}
        <button className="cfpw-button cfpw-button--quiet" type="button" onClick={() => onEdit(widget.id)}>Edit</button>
        <Form method="post">
          <input type="hidden" name="operation" value="toggle" />
          <input type="hidden" name="id" value={widget.id} />
          <input type="hidden" name="enabled" value={widget.enabled ? "false" : "true"} />
          <button className="cfpw-button cfpw-button--quiet" type="submit">{widget.enabled ? "Pause" : "Activate"}</button>
        </Form>
        <Form method="post" onSubmit={(event) => {
          if (!window.confirm("Delete this widget?")) event.preventDefault();
        }}>
          <input type="hidden" name="operation" value="delete" />
          <input type="hidden" name="id" value={widget.id} />
          <button className="cfpw-button cfpw-button--delete" type="submit">Delete</button>
        </Form>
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

  useEffect(() => {
    if (actionData?.success) {
      setSelectedTemplate(null);
      setEditingId(null);
    }
  }, [actionData]);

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
            <h2>Promotional widgets</h2>
            <p>Choose a page template. CreditFlow handles the reward display.</p>
          </div>
          <div className="cfpw-header-count">
            <strong>{activeCount}</strong>
            <span>active widgets</span>
          </div>
        </header>

        <div className="cfpw-simple-note">
          One CreditFlow block per page. It shows the highest-priority eligible reward as a single strip.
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
              <h3>Choose a template</h3>
              <p>Four simple placements. No coding required.</p>
            </div>
          </div>
          <div className="cfpw-template-grid">
            {TEMPLATES.map((template) => (
              <article className="cfpw-template-card" key={template.id}>
                <TemplateArt kind={template.art} />
                <div className="cfpw-template-copy">
                  <div>
                    <strong>{template.title}</strong>
                    <span>{template.placementLabel}</span>
                    <small>{template.description}</small>
                  </div>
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

        <p className="cfpw-footer-note">Store Credit estimates are shown before purchase. Credit is issued only after an eligible order is fulfilled.</p>      </main>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);

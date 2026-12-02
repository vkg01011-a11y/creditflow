import { useState } from "react";
import type { CSSProperties, FormEvent } from "react";
import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { Form, useActionData, useLoaderData } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";
import db from "../db.server";
import "../styles/promotional-widgets.css";
import { normalizePromotionalWidgetSettings, PROMOTIONAL_WIDGET_PLACEMENTS } from "../domain/promotional-widgets.mjs";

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
type RuleOption = { id: string; name: string; rewardType: string; percentage: unknown; fixedAmount: unknown; rewardBase: string };
type ActionResult = { success: boolean; message: string; id?: string };

const LABELS: Record<string, string> = {
  PRODUCT: "Product page",
  CART: "Cart page",
  CHECKOUT: "Checkout",
  CUSTOMER_PROFILE: "Customer account",
};
const DEFAULTS = {
  name: "Product reward",
  placements: ["PRODUCT"],
  headline: "You can earn Shopify Store Credit",
  description: "A thank-you for shopping with us.",
  message: "Complete this purchase to earn {{credit_amount}} in Shopify Store Credit.",
  supportingText: "Credit is confirmed and issued after your order is fulfilled.",
  termsAndConditions: "Eligibility depends on the active reward rules.",
  ctaLabel: "Shop now",
  ctaUrl: "/collections/all",
  profileHeadline: "Your next order can earn Store Credit",
  profileMessage: "Add products to your cart to see an estimate for an eligible order.",
  style: "CARD",
  rewardDisplay: "AMOUNT",
  accentColor: "#5B21B6",
  backgroundColor: "#F7F2FC",
  textColor: "#28183B",
  borderRadius: 14,
  fontSize: 14,
  icon: "SPARKLES",
  mobilePresentation: "STACKED",
  startsAt: "",
  endsAt: "",
  scheduleTimeZone: "UTC",
  priority: 100,
  enabled: false,
  automationRuleId: "",
};

export async function loader({ request }: LoaderFunctionArgs) {
  const { session } = await authenticate.admin(request);
  const [widgets, activeRewardRules] = await Promise.all([
    db.promotionalWidget.findMany({ where: { shop: session.shop }, orderBy: [{ priority: "asc" }, { createdAt: "asc" }] }),
    db.automationRule.findMany({
      where: { shop: session.shop, enabled: true, archivedAt: null, trigger: "ORDER_FULFILLED" },
      orderBy: [{ priority: "asc" }, { createdAt: "asc" }],
      select: { id: true, name: true, rewardType: true, percentage: true, fixedAmount: true, rewardBase: true },
    }),
  ]);
  return { widgets: widgets as WidgetRecord[], activeRewardRules: activeRewardRules as RuleOption[] };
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
      message: result.count > 0 ? "Promotional widget deleted." : "Widget was not found for this store.",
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
      const widget = await db.promotionalWidget.create({ data: { shop: session.shop, ...settings, enabled: false } });
      return Response.json({
        success: true,
        message: "Widget created disabled. Review the preview and placement settings, then enable it when ready.",
        id: widget.id,
      } satisfies ActionResult);
    }
    if (operation === "update") {
      const id = String(form.get("id") || "").trim();
      if (!id) return Response.json({ success: false, message: "Widget ID is missing." } satisfies ActionResult);
      const updated = await db.promotionalWidget.updateMany({ where: { id, shop: session.shop }, data: settings });
      return Response.json({
        success: updated.count > 0,
        message: updated.count > 0 ? "Promotional widget settings saved." : "Widget was not found for this store.",
      } satisfies ActionResult);
    }
    return Response.json({ success: false, message: "Unsupported widget operation." } satisfies ActionResult);
  } catch (error) {
    return Response.json({
      success: false,
      message: error instanceof TypeError || error instanceof RangeError
        ? error.message
        : "Promotional widget settings could not be saved. Please try again.",
    } satisfies ActionResult);
  }
}

function PlacementChecks({ values }: { values: string[] }) {
  return <div className="cfpw-check-grid">{PROMOTIONAL_WIDGET_PLACEMENTS.map((placement) => (
    <label className="cfpw-check" key={placement}>
      <input type="checkbox" name="placements" value={placement} defaultChecked={values.includes(placement)} />
      <span>{LABELS[placement]}</span>
    </label>
  ))}</div>;
}

function RewardRuleSelect({ rules, selected }: { rules: RuleOption[]; selected?: string | null }) {
  return <label className="cfpw-field">
    <span>Reward rule</span>
    <select name="automationRuleId" defaultValue={selected || ""}>
      <option value="">Use the first matching rule by priority</option>
      {rules.map((rule) => {
        const reward = rule.rewardType === "PERCENTAGE" ? `${String(rule.percentage)}%` : `${String(rule.fixedAmount)} fixed`;
        const base = rule.rewardBase === "ELIGIBLE_ITEMS" ? "eligible items" : "order subtotal";
        return <option key={rule.id} value={rule.id}>{rule.name} · {reward} · {base}</option>;
      })}
    </select>
    <small>Reward type, eligibility, minimums and caps come from this existing automation rule.</small>
  </label>;
}

function LivePreview({ values }: { values: Record<string, string | string[]> }) {
  const iconMap: Record<string, string> = { SPARKLES: "✦", GIFT: "🎁", STAR: "★", HEART: "♥", NONE: "" };
  const message = String(values.message || "").replace(/\{\{\s*credit_amount\s*\}\}/g, "₹500.00").replace(/\{\{\s*reward_rate\s*\}\}/g, "10%");
  return <aside className="cfpw-preview-panel">
    <div className="cfpw-preview-label"><span>LIVE PREVIEW</span><span>Sample amount</span></div>
    <article className={`cfpw-preview cfpw-preview--${String(values.style || "CARD").toLowerCase()}`} style={{
      "--cfpw-accent": String(values.accentColor || "#5B21B6"),
      "--cfpw-background": String(values.backgroundColor || "#F7F2FC"),
      "--cfpw-text": String(values.textColor || "#28183B"),
      "--cfpw-radius": `${Number(values.borderRadius || 14)}px`,
      "--cfpw-font-size": `${Number(values.fontSize || 14)}px`,
    } as CSSProperties}>
      {values.icon !== "NONE" ? <span className="cfpw-preview-icon" aria-hidden="true">{iconMap[String(values.icon)] || "✦"}</span> : null}
      <h4>{String(values.headline || DEFAULTS.headline)}</h4>
      {values.description ? <p className="cfpw-preview-description">{String(values.description)}</p> : null}
      <p>{message}</p>
      {values.supportingText ? <p className="cfpw-preview-supporting">{String(values.supportingText)}</p> : null}
      <strong>₹500.00 Store Credit</strong>
      {values.termsAndConditions ? <small>{String(values.termsAndConditions)}</small> : null}
      {values.ctaLabel ? <span className="cfpw-preview-cta">{String(values.ctaLabel)}</span> : null}
      <small>Design preview only. This sample is not a calculated reward.</small>
    </article>
  </aside>;
}

function WidgetForm({
  widget,
  rules,
  operation,
  submitLabel,
}: {
  widget?: WidgetRecord;
  rules: RuleOption[];
  operation: "create" | "update";
  submitLabel: string;
}) {
  const source = { ...DEFAULTS, ...(widget || {}) };
  const initial = Object.fromEntries(Object.entries(source).map(([key, value]) => [
    key,
    Array.isArray(value) ? value : String(value ?? ""),
  ])) as Record<string, string | string[]>;
  const [preview, setPreview] = useState(initial);
  function updatePreview(event: FormEvent<HTMLFormElement>) {
    const form = new FormData(event.currentTarget);
    const values: Record<string, string | string[]> = { ...initial };
    for (const [key, value] of form.entries()) {
      if (key === "placements" || key === "enabled") continue;
      values[key] = String(value);
    }
    values.placements = form.getAll("placements").map(String);
    values.enabled = form.getAll("enabled").map(String).includes("true") ? "true" : "false";
    setPreview(values);
  }
  return <div className="cfpw-editor-grid">
    <Form method="post" className="cfpw-form" onInput={updatePreview}>
      <input type="hidden" name="operation" value={operation} />
      {widget ? <><input type="hidden" name="id" value={widget.id} /><input type="hidden" name="enabled" value="false" /></> : <input type="hidden" name="enabled" value="false" />}
      <div className="cfpw-section-label">Content</div>
      <div className="cfpw-field-grid">
        <label className="cfpw-field"><span>Widget name (internal)</span><input name="name" defaultValue={initial.name as string} maxLength={80} required /></label>
        <RewardRuleSelect rules={rules} selected={widget?.automationRuleId} />
      </div>
      <div className="cfpw-field-grid">
        <label className="cfpw-field"><span>Headline</span><input name="headline" defaultValue={initial.headline as string} maxLength={120} required /></label>
        <label className="cfpw-field"><span>Display priority</span><input name="priority" type="number" min="0" max="100000" defaultValue={String(initial.priority)} required /></label>
      </div>
      <label className="cfpw-field"><span>Description</span><input name="description" defaultValue={String(initial.description || "")} maxLength={240} /></label>
      <label className="cfpw-field"><span>Reward message</span><textarea name="message" rows={2} maxLength={240} defaultValue={initial.message as string} required /><small>Use {"{{credit_amount}}"} for the exact eligible estimate and {"{{reward_rate}}"} for percentage rules.</small></label>
      <label className="cfpw-field"><span>Supporting text</span><input name="supportingText" defaultValue={String(initial.supportingText || "")} maxLength={240} /></label>
      <label className="cfpw-field"><span>Terms and eligibility note</span><textarea name="termsAndConditions" rows={2} defaultValue={String(initial.termsAndConditions || "")} maxLength={500} /></label>
      <div className="cfpw-field-grid">
        <label className="cfpw-field"><span>Optional call to action</span><input name="ctaLabel" defaultValue={String(initial.ctaLabel || "")} maxLength={40} placeholder="Shop now" /></label>
        <label className="cfpw-field"><span>Call-to-action URL</span><input name="ctaUrl" defaultValue={String(initial.ctaUrl || "")} maxLength={2048} placeholder="/collections/all" /></label>
      </div>
      <div className="cfpw-field-grid">
        <label className="cfpw-field"><span>Reward display</span><select name="rewardDisplay" defaultValue={String(initial.rewardDisplay)}><option value="AMOUNT">Amount only</option><option value="AMOUNT_AND_RATE">Amount and percentage rate</option></select></label>
        <label className="cfpw-field"><span>Display style</span><select name="style" defaultValue={String(initial.style)}><option value="CARD">Card</option><option value="INLINE">Minimal inline</option><option value="BANNER">Promotional banner</option><option value="COMPACT">Compact notification</option></select></label>
      </div>
      <div className="cfpw-section-label">Customer account copy</div>
      <div className="cfpw-field-grid">
        <label className="cfpw-field"><span>Account headline</span><input name="profileHeadline" defaultValue={initial.profileHeadline as string} maxLength={120} required /></label>
        <label className="cfpw-field"><span>Account message</span><input name="profileMessage" defaultValue={initial.profileMessage as string} maxLength={240} required /></label>
      </div>
      <div className="cfpw-section-label">Appearance</div>
      <div className="cfpw-color-grid">
        <label className="cfpw-field"><span>Accent</span><input type="color" name="accentColor" defaultValue={String(initial.accentColor)} /></label>
        <label className="cfpw-field"><span>Background</span><input type="color" name="backgroundColor" defaultValue={String(initial.backgroundColor)} /></label>
        <label className="cfpw-field"><span>Text</span><input type="color" name="textColor" defaultValue={String(initial.textColor)} /></label>
      </div>
      <div className="cfpw-field-grid">
        <label className="cfpw-field"><span>Border radius (px)</span><input name="borderRadius" type="number" min="0" max="32" defaultValue={String(initial.borderRadius)} /></label>
        <label className="cfpw-field"><span>Font size (px)</span><input name="fontSize" type="number" min="11" max="28" defaultValue={String(initial.fontSize)} /></label>
      </div>
      <div className="cfpw-field-grid">
        <label className="cfpw-field"><span>Icon</span><select name="icon" defaultValue={String(initial.icon)}><option value="SPARKLES">Sparkles</option><option value="GIFT">Gift</option><option value="STAR">Star</option><option value="HEART">Heart</option><option value="NONE">None</option></select></label>
        <label className="cfpw-field"><span>Mobile presentation</span><select name="mobilePresentation" defaultValue={String(initial.mobilePresentation)}><option value="STACKED">Standard</option><option value="COMPACT">Compact on mobile</option></select></label>
      </div>
      <div className="cfpw-section-label">Display and schedule</div>
      <div className="cfpw-field-grid">
        <label className="cfpw-field"><span>Start at (optional)</span><input name="startsAt" type="datetime-local" defaultValue={String(initial.startsAt || "")} /></label>
        <label className="cfpw-field"><span>End at (optional)</span><input name="endsAt" type="datetime-local" defaultValue={String(initial.endsAt || "")} /></label>
      </div>
      <label className="cfpw-field"><span>Schedule timezone</span><input name="scheduleTimeZone" defaultValue={String(initial.scheduleTimeZone)} maxLength={64} placeholder="America/New_York" required /><small>Use an IANA timezone such as Asia/Kolkata or America/New_York.</small></label>
      <div className="cfpw-section-label">Placements</div>
      <PlacementChecks values={Array.isArray(initial.placements) ? initial.placements : ["PRODUCT"]} />
      <div className="cfpw-widget-actions">
        <label className="cfpw-toggle"><input type="checkbox" name="enabled" value="true" defaultChecked={widget?.enabled ?? false} /><span>Enable widget</span></label>
        <button className="cfpw-button cfpw-button--primary" type="submit">{submitLabel}</button>
      </div>
    </Form>
    <LivePreview values={preview} />
  </div>;
}

function CopyWidgetId({ id }: { id: string }) {
  return <button className="cfpw-copy" type="button" onClick={(event) => {
    const button = event.currentTarget;
    void navigator.clipboard?.writeText(id);
    button.textContent = "Copied";
    window.setTimeout(() => { button.textContent = "Copy ID"; }, 1400);
  }}>Copy ID</button>;
}

function WidgetEditor({ widget, rules }: { widget: WidgetRecord; rules: RuleOption[] }) {
  return <section className="cfpw-widget-card">
    <div className="cfpw-widget-top">
      <div>
        <div className="cfpw-eyebrow">PROMOTIONAL WIDGET</div>
        <h3>{widget.name}</h3>
        <p>{widget.placements.map((value) => LABELS[value] || value).join(" · ")}</p>
        <div className="cfpw-id-row"><code>{widget.id}</code><CopyWidgetId id={widget.id} /></div>
      </div>
      <span className={widget.enabled ? "cfpw-status cfpw-status--on" : "cfpw-status"}>{widget.enabled ? "Enabled" : "Disabled"}</span>
    </div>
    <WidgetForm widget={widget} rules={rules} operation="update" submitLabel="Save changes" />
    <Form method="post" className="cfpw-delete-form">
      <input type="hidden" name="operation" value="delete" />
      <input type="hidden" name="id" value={widget.id} />
      <button className="cfpw-button cfpw-button--quiet-danger" type="submit" onClick={(event) => {
        if (!window.confirm("Permanently delete this promotional widget?")) event.preventDefault();
      }}>Delete widget</button>
    </Form>
  </section>;
}

export default function PromotionalWidgetsPage() {
  const data = useLoaderData<typeof loader>();
  const actionData = useActionData<ActionResult>();
  return <s-page heading="Promotional widgets"><main className="cfpw-page">
    <header className="cfpw-intro"><div className="cfpw-intro-copy">
      <span className="cfpw-kicker">PIKMORA PERKS · REWARDS BEFORE CHECKOUT</span>
      <h2>Show eligible rewards where customers decide.</h2>
      <p>Create independently designed widgets. Each estimate uses your existing fulfilment reward rules and the current Shopify product price. Preview requests never issue or reserve Store Credit.</p>
      <div className="cfpw-metrics">
        <div className="cfpw-metric"><strong>{data.widgets.length}</strong><span>Widgets created</span></div>
        <div className="cfpw-metric"><strong>{data.widgets.filter((value) => value.enabled).length}</strong><span>Widgets enabled</span></div>
        <div className="cfpw-metric"><strong>{data.activeRewardRules.length}</strong><span>Active fulfilment rules</span></div>
      </div>
    </div></header>
    <div className="cfpw-note"><strong>Estimate only.</strong> Shopify Native Store Credit remains the balance authority. CreditFlow rechecks eligibility from the completed order and issues credit only after fulfilment. If a discount, customer condition, currency, or product eligibility cannot be verified safely, the estimate is hidden.</div>
    {actionData ? <div className={actionData.success ? "cfpw-result" : "cfpw-result cfpw-result--error"} role="status">{actionData.message}</div> : null}
    {!data.activeRewardRules.length ? <div className="cfpw-result cfpw-result--error" role="status">Add and activate an ORDER_FULFILLED reward rule before product, cart, or checkout widgets can display an estimate.</div> : null}
    <section className="cfpw-placement-guide">
      <h3>Where widgets can appear</h3>
      <div className="cfpw-guide-grid">
        <p><strong>Product and cart</strong><br />Add the Pikmora reward block in Online Store → Themes → Customize. Paste a widget ID to select one widget instance.</p>
        <p><strong>Checkout</strong><br />Add the checkout block in the checkout editor. Checkout-step extensions require Shopify Plus, and the app needs network access approval in the Shopify Dev Dashboard.</p>
        <p><strong>Customer account</strong><br />Add the profile block in the customer account editor. The current profile target is for new customer accounts.</p>
      </div>
      <p className="cfpw-guide-foot">Shopify controls checkout and customer-account styling. Widget colors, icons, and responsive layout apply to Online Store blocks; extension surfaces use Shopify-native components.</p>
      <p className="cfpw-guide-foot">Each enabled widget needs an extension block to be placed by the merchant. Use the copied widget ID in that block to keep placements independent.</p>
    </section>
    <section className="cfpw-create">
      <div className="cfpw-section-heading"><div><span className="cfpw-eyebrow">NEW PLACEMENT</span><h3>Create a promotional widget</h3><p className="cfpw-subtitle">New widgets start disabled so you can review every placement before publishing.</p></div></div>
      <WidgetForm rules={data.activeRewardRules} operation="create" submitLabel="Create disabled widget" />
    </section>
    <div className="cfpw-section-label cfpw-list-heading">Your promotional widgets</div>
    {data.widgets.length ? data.widgets.map((widget) => <WidgetEditor key={widget.id} widget={widget} rules={data.activeRewardRules} />) : <div className="cfpw-empty">No promotional widgets yet. Start with one product or cart placement above.</div>}
  </main></s-page>;
}

export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);

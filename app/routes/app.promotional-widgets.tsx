import type { CSSProperties } from "react";
import { useCallback, useEffect, useState } from "react";
import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useFetcher, useLoaderData } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";
import db from "../db.server";
import "../styles/promotional-widgets.css";
import { normalizePromotionalWidgetSettings } from "../domain/promotional-widgets.mjs";

const PAGE_CONFIGS = [
  {
    placement: "PRODUCT",
    title: "Product Page",
    detail: "Show the reward message on product pages.",
    name: "Product page Store Credit",
    headline: "You can earn",
    message: "Buy this item and earn {{credit_amount}} in Store Credit.",
  },
  {
    placement: "CART",
    title: "Cart Page",
    detail: "Show the reward message in the cart.",
    name: "Cart page Store Credit",
    headline: "Your cart can earn",
    message: "Complete this purchase to earn {{credit_amount}} in Store Credit.",
  },
  {
    placement: "CHECKOUT",
    title: "Checkout Page",
    detail: "Show a supported reward message during checkout.",
    name: "Checkout Store Credit",
    headline: "You can earn Store Credit",
    message: "You can earn {{credit_amount}} in Store Credit on this order after fulfilment.",
  },
  {
    placement: "CUSTOMER_PROFILE",
    title: "Customer Account",
    detail: "Show reward information on the customer profile page.",
    name: "Customer account Store Credit",
    headline: "Store Credit rewards",
    message: "Earn Store Credit on eligible purchases. Rewards are issued after order fulfilment.",
  },
] as const;

type Placement = typeof PAGE_CONFIGS[number]["placement"];
type WidgetRecord = {
  id: string;
  shop: string;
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
  horizontalPadding: number;
  borderWidth: number;
  fontFamily: string;
  fontWeight: number;
  textAlignment: string;
  boxAlignment: string;
  boxShadow: string;
  bannerTone: string;
  icon: string;
  mobilePresentation: string;
  startsAt: string | null;
  endsAt: string | null;
  scheduleTimeZone: string;
  priority: number;
  enabled: boolean;
};
type DesignDraft = {
  headline: string;
  message: string;
  supportingText: string;
  style: "INLINE" | "CARD";
  widthPercent: number;
  fontFamily: "SYSTEM" | "SERIF" | "MONO";
  fontSize: number;
  fontWeight: 400 | 500 | 600 | 700;
  textAlignment: "LEFT" | "CENTER" | "RIGHT";
  boxAlignment: "LEFT" | "CENTER" | "RIGHT";
  accentColor: string;
  backgroundColor: string;
  textColor: string;
  borderRadius: number;
  borderWidth: number;
  verticalPadding: number;
  horizontalPadding: number;
  boxShadow: "NONE" | "SOFT";
  bannerTone: "INFO" | "SUCCESS" | "WARNING";
  icon: "NONE" | "SPARKLES" | "GIFT" | "STAR" | "HEART";
};
type ActionResult = { success: boolean; message: string; kind?: "toggle" | "save"; widget?: WidgetRecord };

const DEFAULT_APPEARANCE = {
  style: "INLINE",
  rewardDisplay: "AMOUNT",
  accentColor: "#287A5A",
  backgroundColor: "#F2FAF5",
  textColor: "#183B2D",
  borderRadius: 8,
  fontSize: 12,
  widthPercent: 100,
  verticalPadding: 6,
  horizontalPadding: 12,
  borderWidth: 1,
  fontFamily: "SYSTEM",
  fontWeight: 600,
  textAlignment: "LEFT",
  boxAlignment: "LEFT",
  boxShadow: "NONE",
  icon: "NONE",
  bannerTone: "INFO",
  mobilePresentation: "COMPACT",
};

function pageData(shop: string, page: typeof PAGE_CONFIGS[number], source?: WidgetRecord) {
  return {
    shop,
    automationRuleId: source?.automationRuleId ?? null,
    name: page.name,
    placements: [page.placement],
    headline: source?.headline || page.headline,
    description: source?.description ?? null,
    message: source?.message || page.message,
    supportingText: source?.supportingText ?? null,
    termsAndConditions: source?.termsAndConditions ?? null,
    ctaLabel: source?.ctaLabel ?? null,
    ctaUrl: source?.ctaUrl ?? null,
    profileHeadline: source?.profileHeadline || page.headline,
    profileMessage: source?.profileMessage || page.message,
    ...DEFAULT_APPEARANCE,
    ...(source ? {
      style: source.style === "CARD" ? "CARD" : "INLINE",
      rewardDisplay: source.rewardDisplay || "AMOUNT",
      accentColor: source.accentColor,
      backgroundColor: source.backgroundColor,
      textColor: source.textColor,
      borderRadius: source.borderRadius,
      fontSize: source.fontSize,
      widthPercent: source.widthPercent ?? 100,
      verticalPadding: source.verticalPadding ?? 6,
      horizontalPadding: source.horizontalPadding ?? 12,
      borderWidth: source.borderWidth ?? 1,
      fontFamily: source.fontFamily || "SYSTEM",
      fontWeight: source.fontWeight || 600,
      textAlignment: source.textAlignment || "LEFT",
      boxAlignment: source.boxAlignment || "LEFT",
      boxShadow: source.boxShadow || "NONE",
      bannerTone: source.bannerTone || "INFO",
      icon: source.icon || "NONE",
      mobilePresentation: source.mobilePresentation || "COMPACT",
      startsAt: source.startsAt,
      endsAt: source.endsAt,
      scheduleTimeZone: source.scheduleTimeZone || "UTC",
      priority: source.priority ?? 0,
      enabled: source.enabled,
    } : {
      startsAt: null,
      endsAt: null,
      scheduleTimeZone: "UTC",
      priority: 0,
      enabled: false,
    }),
  };
}

/**
 * Ensures Product, Cart and Checkout have their own configuration rows.
 * When a legacy row serves multiple placements, split only the visible placement
 * into a new row and leave all remaining placements (including )
 * on the original row. This loader never deletes or blanket-disables records.
 */
async function ensurePageWidgets(shop: string) {
  const existing = await db.promotionalWidget.findMany({
    where: { shop },
    orderBy: [{ priority: "asc" }, { createdAt: "asc" }],
  }) as unknown as WidgetRecord[];
  const widgets: WidgetRecord[] = [];

  for (const page of PAGE_CONFIGS) {
    const matches = existing.filter((widget) => widget.placements.includes(page.placement));
    const source = matches.find((widget) => widget.placements.length === 1) ?? matches[0];

    if (!source) {
      const created = await db.promotionalWidget.create({
        data: pageData(shop, page),
      }) as unknown as WidgetRecord;
      widgets.push(created);
      existing.push(created);
      continue;
    }

    if (source.placements.length > 1) {
      const copy = await db.promotionalWidget.create({
        data: pageData(shop, page, source),
      }) as unknown as WidgetRecord;
      const remainingPlacements = source.placements.filter((value) => value !== page.placement);
      await db.promotionalWidget.update({
        where: { id: source.id },
        data: { placements: remainingPlacements },
      });
      source.placements = remainingPlacements;
      widgets.push(copy);
      existing.push(copy);
      continue;
    }

    // Reuse an existing single-placement row without resetting its saved design.
    widgets.push(source);
  }

  return widgets;
}

export async function loader({ request }: LoaderFunctionArgs) {
  const { admin, session } = await authenticate.admin(request);
  const [widgets, activeRuleCount] = await Promise.all([
    ensurePageWidgets(session.shop),
    db.automationRule.count({
      where: { shop: session.shop, enabled: true, archivedAt: null, trigger: "ORDER_FULFILLED" },
    }),
  ]);

  const shopBase = "https://" + session.shop;
  const themeEditorUrl = (template: string) => {
    const url = new URL(shopBase + "/admin/themes/current/editor");
    url.searchParams.set("template", template);
    // The merchant adds and positions the app block in Shopify's editor.
    // Do not pre-add the block or force a section target.
    return url.toString();
  };

  let shopifyPlus: boolean | null = null;
  let planName = "Plan status unavailable";
  try {
    const planResponse = await admin.graphql(`#graphql
      query PromotionalWidgetCheckoutPlan {
        shop { plan { publicDisplayName shopifyPlus } }
      }
    `);
    const planPayload = await planResponse.json() as {
      data?: { shop?: { plan?: { publicDisplayName?: string; shopifyPlus?: boolean } } };
    };
    shopifyPlus = typeof planPayload.data?.shop?.plan?.shopifyPlus === "boolean"
      ? planPayload.data.shop.plan.shopifyPlus
      : null;
    planName = planPayload.data?.shop?.plan?.publicDisplayName || planName;
  } catch (error) {
    console.warn("[Pikmora Perks] Could not verify checkout UI extension plan requirements.", {
      shop: session.shop,
      errorName: error instanceof Error ? error.name : "UnknownError",
    });
  }

  return {
    widgets,
    activeRuleCount,
    shopifyPlus,
    planName,
    setupLinks: {
      PRODUCT: themeEditorUrl("product"),
      CART: themeEditorUrl("cart"),
      CHECKOUT: shopBase + "/admin/settings/checkout",
      CUSTOMER_PROFILE: shopBase + "/admin/settings/checkout",
    },
  };
}

export async function action({ request }: ActionFunctionArgs) {
  const { session } = await authenticate.admin(request);
  const form = await request.formData();
  const operation = String(form.get("operation") || "");
  const id = String(form.get("id") || "").trim();
  const placement = String(form.get("placement") || "").trim().toUpperCase() as Placement;
  if (!PAGE_CONFIGS.some((page) => page.placement === placement)) {
    return Response.json({ success: false, message: "Choose a valid page placement." } satisfies ActionResult, { status: 400 });
  }

  if (operation === "toggle") {
    const enabled = String(form.get("enabled") || "") === "true";
    const result = await db.promotionalWidget.updateMany({
      where: { id, shop: session.shop, placements: { has: placement } },
      data: { enabled },
    });
    return Response.json({
      success: result.count > 0,
      message: result.count > 0 ? (enabled ? "Promotional widget enabled." : "Promotional widget disabled.") : "Page widget was not found.",
      kind: "toggle",
    } satisfies ActionResult);
  }

  if (operation !== "save-design" || !id) {
    return Response.json({ success: false, message: "The widget could not be saved." } satisfies ActionResult, { status: 400 });
  }

  try {
    const current = await db.promotionalWidget.findFirst({
      where: { id, shop: session.shop, placements: { has: placement } },
    });
    if (!current) throw new TypeError("This page widget could not be found. Refresh and try again.");

    const headline = String(form.get("headline") || "").trim();
    const message = String(form.get("message") || "").trim() || "Earn Store Credit on eligible orders.";
    const nativeSurface = placement === "CHECKOUT" || placement === "CUSTOMER_PROFILE";
    const settings = normalizePromotionalWidgetSettings({
      name: current.name,
      placements: [placement],
      headline,
      description: null,
      message,
      supportingText: String(form.get("supportingText") || "").trim() || null,
      termsAndConditions: null,
      ctaLabel: null,
      ctaUrl: null,
      profileHeadline: headline,
      profileMessage: message,
      style: nativeSurface ? "INLINE" : form.get("style"),
      rewardDisplay: "AMOUNT",
      accentColor: nativeSurface ? current.accentColor : form.get("accentColor"),
      backgroundColor: nativeSurface ? current.backgroundColor : form.get("backgroundColor"),
      textColor: nativeSurface ? current.textColor : form.get("textColor"),
      borderRadius: nativeSurface ? current.borderRadius : form.get("borderRadius"),
      fontSize: nativeSurface ? current.fontSize : form.get("fontSize"),
      widthPercent: nativeSurface ? current.widthPercent : form.get("widthPercent"),
      verticalPadding: nativeSurface ? current.verticalPadding : form.get("verticalPadding"),
      horizontalPadding: nativeSurface ? current.horizontalPadding : form.get("horizontalPadding"),
      borderWidth: nativeSurface ? current.borderWidth : form.get("borderWidth"),
      fontFamily: nativeSurface ? current.fontFamily : form.get("fontFamily"),
      fontWeight: nativeSurface ? current.fontWeight : form.get("fontWeight"),
      textAlignment: nativeSurface ? current.textAlignment : form.get("textAlignment"),
      boxAlignment: nativeSurface ? current.boxAlignment : form.get("boxAlignment"),
      boxShadow: nativeSurface ? current.boxShadow : form.get("boxShadow"),
      bannerTone: form.get("bannerTone"),
      icon: nativeSurface ? "NONE" : form.get("icon"),
      mobilePresentation: "COMPACT",
      startsAt: null,
      endsAt: null,
      scheduleTimeZone: "UTC",
      priority: 0,
      enabled: current.enabled,
      automationRuleId: null,
    });

    const saved = await db.promotionalWidget.update({
      where: { id: current.id },
      data: settings,
    }) as unknown as WidgetRecord;
    return Response.json({
      success: true,
      message: "Design saved.",
      kind: "save",
      widget: saved,
    } satisfies ActionResult);
  } catch (error) {
    return Response.json({
      success: false,
      message: error instanceof TypeError || error instanceof RangeError
        ? error.message
        : "The widget design could not be saved. Please try again.",
      kind: "save",
    } satisfies ActionResult);
  }
}

function makeDraft(widget: WidgetRecord): DesignDraft {
  return {
    headline: widget.headline,
    message: widget.message,
    supportingText: widget.supportingText || "",
    style: widget.style === "CARD" ? "CARD" : "INLINE",
    widthPercent: widget.widthPercent ?? 100,
    fontFamily: (widget.fontFamily || "SYSTEM") as DesignDraft["fontFamily"],
    fontSize: widget.fontSize || 12,
    fontWeight: ([400, 500, 600, 700].includes(widget.fontWeight) ? widget.fontWeight : 600) as DesignDraft["fontWeight"],
    textAlignment: (widget.textAlignment || "LEFT") as DesignDraft["textAlignment"],
    boxAlignment: (widget.boxAlignment || "LEFT") as DesignDraft["boxAlignment"],
    accentColor: widget.accentColor,
    backgroundColor: widget.backgroundColor,
    textColor: widget.textColor,
    borderRadius: widget.borderRadius ?? 8,
    borderWidth: widget.borderWidth ?? 1,
    verticalPadding: widget.verticalPadding ?? 6,
    horizontalPadding: widget.horizontalPadding ?? 12,
    boxShadow: (widget.boxShadow || "NONE") as DesignDraft["boxShadow"],
    bannerTone: (widget.bannerTone || "INFO") as DesignDraft["bannerTone"],
    icon: (widget.icon || "NONE") as DesignDraft["icon"],
  };
}

const FONT_STACKS: Record<DesignDraft["fontFamily"], string> = {
  SYSTEM: "system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
  SERIF: "Georgia, 'Times New Roman', serif",
  MONO: "'SFMono-Regular', Consolas, monospace",
};

function PreviewWidget({ draft, page }: { draft: DesignDraft; page: typeof PAGE_CONFIGS[number] }) {
  const nativeSurface = page.placement === "CHECKOUT" || page.placement === "CUSTOMER_PROFILE";
  const alignMargin = draft.boxAlignment === "CENTER" ? "auto" : draft.boxAlignment === "RIGHT" ? "0 0 0 auto" : "0 auto 0 0";
  const message = draft.message.trim() || "You can earn {{credit_amount}} Store Credit when you complete this purchase.";
  const parts = message.split(/(\{\{\s*credit_amount\s*\}\}|\{\{\s*reward_rate\s*\}\})/g);
  const hasCreditToken = /\{\{\s*credit_amount\s*\}\}/.test(message);
  const style: CSSProperties = nativeSurface ? {} : {
    boxSizing: "border-box", display: "flex", alignItems: "center", gap: "7px",
    width: draft.widthPercent + "%", maxWidth: "100%", margin: alignMargin,
    background: draft.backgroundColor, color: draft.textColor, borderColor: draft.accentColor,
    borderWidth: draft.borderWidth + "px", borderStyle: "solid", borderLeftWidth: "3px",
    borderRadius: draft.borderRadius + "px",
    padding: draft.verticalPadding + "px " + draft.horizontalPadding + "px",
    fontFamily: FONT_STACKS[draft.fontFamily], fontSize: draft.fontSize + "px",
    fontWeight: draft.fontWeight,
    textAlign: draft.textAlignment.toLowerCase() as "left" | "center" | "right",
    lineHeight: 1.35, boxShadow: draft.boxShadow === "SOFT" ? "0 2px 8px rgba(20,35,28,.08)" : "none",
  };
  return (
    <div className={nativeSurface ? "cfpw-preview-native cfpw-preview-native--" + draft.bannerTone.toLowerCase() : "cfpw-live-widget cfpw-live-widget--strip"} style={style}>
      {draft.icon !== "NONE" && !nativeSurface ? <span className="cfpw-live-icon" style={{ color: draft.accentColor }} aria-hidden="true">{draft.icon === "GIFT" ? "♧" : draft.icon === "HEART" ? "♥" : draft.icon === "STAR" ? "★" : "✦"}</span> : null}
      <span className="cfpw-live-copy">
        {parts.map((part, index) => {
          if (/^\{\{\s*credit_amount\s*\}\}$/.test(part)) return <strong className="cfpw-live-amount" style={{ color: draft.accentColor }} key={index}>₹500.00</strong>;
          if (/^\{\{\s*reward_rate\s*\}\}$/.test(part)) return <strong className="cfpw-live-amount" style={{ color: draft.accentColor }} key={index}>10%</strong>;
          return <span key={index}>{part}</span>;
        })}
        {!hasCreditToken ? <><strong className="cfpw-live-amount" style={{ color: draft.accentColor }}>₹500.00</strong>{" "}Store Credit</> : null}
        {draft.supportingText ? <small>{draft.supportingText}</small> : null}
      </span>
    </div>
  );
}

function DevicePreview({ draft, page }: { draft: DesignDraft; page: typeof PAGE_CONFIGS[number] }) {
  const [device, setDevice] = useState<"DESKTOP" | "MOBILE">("DESKTOP");
  return (
    <aside className="cfpw-clean-preview" aria-label="Storefront preview">
      <div className="cfpw-clean-preview-header">
        <div className="cfpw-clean-preview-title">
          <strong>Storefront Preview</strong>
          <span>{page.title}</span>
        </div>
        <div className="cfpw-device-switch" role="group" aria-label="Preview device">
          <button type="button" aria-pressed={device === "DESKTOP"} onClick={() => setDevice("DESKTOP")}>Desktop</button>
          <button type="button" aria-pressed={device === "MOBILE"} onClick={() => setDevice("MOBILE")}>Mobile</button>
        </div>
      </div>
      <div className="cfpw-clean-sample-label">SAMPLE REWARD · FOR DESIGN REFERENCE ONLY</div>
      <div className={"cfpw-preview-viewport cfpw-preview-viewport--" + device.toLowerCase()}>
        <div className="cfpw-preview-storebar">Your Store</div>
        <div className={"cfpw-preview-page-context cfpw-preview-page-context--" + page.placement.toLowerCase()}>
          {page.placement === "PRODUCT" ? (
            <>
              <div className="cfpw-preview-placeholder" />
              <span className="cfpw-preview-lines">Wireless Headphones · ₹1,499</span>
              <div className="cfpw-preview-action">Add to cart</div>
              <PreviewWidget draft={draft} page={page} />
            </>
          ) : page.placement === "CART" ? (
            <>
              <strong>Your cart</strong>
              <span className="cfpw-preview-lines">Wireless Headphones · Quantity 1</span>
              <PreviewWidget draft={draft} page={page} />
              <div className="cfpw-preview-action">Checkout</div>
            </>
          ) : page.placement === "CHECKOUT" ? (
            <>
              <strong>Checkout</strong>
              <span className="cfpw-preview-lines">Contact · Delivery · Payment</span>
              <PreviewWidget draft={draft} page={page} />
            </>
          ) : (
            <>
              <strong>Customer account</strong>
              <span className="cfpw-preview-lines">Profile · Addresses · Account settings</span>
              <PreviewWidget draft={draft} page={page} />
            </>
          )}
        </div>
      </div>
      {page.placement === "CHECKOUT" ? (
        <p className="cfpw-preview-note">Shopify controls checkout block styling and placement. The message preview updates here; add and position the block in Shopify&apos;s Checkout Editor on a supported plan.</p>
      ) : page.placement === "CUSTOMER_PROFILE" ? (
        <p className="cfpw-preview-note">Shopify controls customer account styling. Add this block in the checkout and accounts editor; rewards are issued after eligible orders are fulfilled.</p>
      ) : (
        <p className="cfpw-preview-note">Preview updates as you edit. The amount shown is illustrative; customer rewards are calculated from active rules and the actual order.</p>
      )}
    </aside>
  );
}

function DesignEditor({ page, widget, draft, setDraft }: {
  page: typeof PAGE_CONFIGS[number];
  widget: WidgetRecord;
  draft: DesignDraft;
  setDraft: (next: DesignDraft) => void;
}) {
  const designFetcher = useFetcher<ActionResult>();
  const platformSurface = page.placement === "CHECKOUT" || page.placement === "CUSTOMER_PROFILE";
  const [savedDraft, setSavedDraft] = useState<DesignDraft>(() => makeDraft(widget));

  useEffect(() => {
    const result = designFetcher.data;
    if (result?.success && result.kind === "save" && result.widget?.id === widget.id) {
      const next = makeDraft(result.widget);
      setSavedDraft(next);
      setDraft(next);
    }
  }, [designFetcher.data, widget.id, setDraft]);

  const update = <K extends keyof DesignDraft>(key: K, value: DesignDraft[K]) => {
    setDraft({ ...draft, [key]: value });
  };
  const dirty = JSON.stringify(draft) !== JSON.stringify(savedDraft);
  const reset = () => setDraft(savedDraft);

  return (
    <section className="cfpw-clean-editor" aria-label={"Customize " + page.title}>
      <div className="cfpw-clean-editor-heading">
        <div>
          <span className="cfpw-eyebrow">CUSTOMIZE PLACEMENT</span>
          <h3>Customize {page.title}</h3>
          <p>Changes appear in the preview immediately.</p>
        </div>
        {dirty ? <span className="cfpw-unsaved-indicator"><i />Unsaved changes</span> : null}
      </div>
      <designFetcher.Form method="post" className="cfpw-clean-editor-form">
        <input type="hidden" name="operation" value="save-design" />
        <input type="hidden" name="id" value={widget.id} />
        <input type="hidden" name="placement" value={page.placement} />
        <input type="hidden" name="headline" value={draft.headline} />
        <input type="hidden" name="message" value={draft.message} />
        <input type="hidden" name="supportingText" value={draft.supportingText} />
        <input type="hidden" name="style" value={draft.style} />
        <input type="hidden" name="widthPercent" value={String(draft.widthPercent)} />
        <input type="hidden" name="fontFamily" value={draft.fontFamily} />
        <input type="hidden" name="fontSize" value={String(draft.fontSize)} />
        <input type="hidden" name="fontWeight" value={String(draft.fontWeight)} />
        <input type="hidden" name="textAlignment" value={draft.textAlignment} />
        <input type="hidden" name="boxAlignment" value={draft.boxAlignment} />
        <input type="hidden" name="accentColor" value={draft.accentColor} />
        <input type="hidden" name="backgroundColor" value={draft.backgroundColor} />
        <input type="hidden" name="textColor" value={draft.textColor} />
        <input type="hidden" name="borderRadius" value={String(draft.borderRadius)} />
        <input type="hidden" name="borderWidth" value={String(draft.borderWidth)} />
        <input type="hidden" name="verticalPadding" value={String(draft.verticalPadding)} />
        <input type="hidden" name="horizontalPadding" value={String(draft.horizontalPadding)} />
        <input type="hidden" name="boxShadow" value={draft.boxShadow} />
        <input type="hidden" name="bannerTone" value={draft.bannerTone} />
        <input type="hidden" name="icon" value={draft.icon} />
        <div className="cfpw-clean-control-group">
          <label className="cfpw-clean-field">
            <span>Display message</span>
            <textarea rows={2} value={draft.message} maxLength={240} onChange={(event) => update("message", event.currentTarget.value)} />
            <small>
              {page.placement === "CUSTOMER_PROFILE"
                ? "Shown on the customer profile. Store Credit is issued after an eligible order is fulfilled."
                : <>Use {"{{credit_amount}}"} for the calculated Store Credit amount. {"{{reward_rate}}"} is also supported.</>}
            </small>
          </label>
          <label className="cfpw-clean-field">
            <span>Supporting text <em>Optional</em></span>
            <input value={draft.supportingText} maxLength={240} onChange={(event) => update("supportingText", event.currentTarget.value)} />
          </label>
        </div>
        {platformSurface ? (
          <div className="cfpw-clean-platform-note">
            Shopify controls the checkout extension&apos;s base styling. You can edit the message here; the Checkout Editor controls supported block placement and Shopify-managed styling.
          </div>
        ) : (
          <div className="cfpw-clean-control-grid">
            <label className="cfpw-clean-field cfpw-clean-color-field">
              <span>Background colour</span>
              <input type="color" value={draft.backgroundColor} onChange={(event) => update("backgroundColor", event.currentTarget.value)} />
            </label>
            <label className="cfpw-clean-field cfpw-clean-color-field">
              <span>Text colour</span>
              <input type="color" value={draft.textColor} onChange={(event) => update("textColor", event.currentTarget.value)} />
            </label>
            <label className="cfpw-clean-field">
              <span>Typography</span>
              <select value={draft.fontFamily} onChange={(event) => update("fontFamily", event.currentTarget.value as DesignDraft["fontFamily"])}>
                <option value="SYSTEM">Inter / System</option>
                <option value="SERIF">Serif</option>
                <option value="MONO">Monospace</option>
              </select>
            </label>
            <label className="cfpw-clean-field">
              <span>Widget alignment</span>
              <select value={draft.boxAlignment} onChange={(event) => update("boxAlignment", event.currentTarget.value as DesignDraft["boxAlignment"])}>
                <option value="LEFT">Left</option>
                <option value="CENTER">Center</option>
                <option value="RIGHT">Right</option>
              </select>
              <small>Choose the block&apos;s page position in Shopify&apos;s Theme Editor after Setup.</small>
            </label>
          </div>
        )}
        <details className="cfpw-clean-advanced">
          <summary>Advanced settings <small>Border, padding, corner radius and more.</small></summary>
          {platformSurface ? (
            <div className="cfpw-clean-platform-note">Checkout blocks use Shopify-managed styling. Add and position the block in the Checkout Editor.</div>
          ) : (
            <div className="cfpw-clean-control-grid cfpw-clean-advanced-grid">
              <label className="cfpw-clean-field">
                <span>Widget style</span>
                <select value={draft.style} onChange={(event) => update("style", event.currentTarget.value as DesignDraft["style"])}>
                  <option value="INLINE">Slim strip</option>
                  <option value="CARD">Box</option>
                </select>
              </label>
              <label className="cfpw-clean-field">
                <span>Width ({draft.widthPercent}%)</span>
                <input type="range" min="50" max="100" step="5" value={draft.widthPercent} onChange={(event) => update("widthPercent", Number(event.currentTarget.value))} />
              </label>
              <label className="cfpw-clean-field">
                <span>Font size ({draft.fontSize}px)</span>
                <input type="range" min="11" max="28" value={draft.fontSize} onChange={(event) => update("fontSize", Number(event.currentTarget.value))} />
              </label>
              <label className="cfpw-clean-field">
                <span>Font weight</span>
                <select value={String(draft.fontWeight)} onChange={(event) => update("fontWeight", Number(event.currentTarget.value) as DesignDraft["fontWeight"])}>
                  <option value="400">Regular</option>
                  <option value="500">Medium</option>
                  <option value="600">Semibold</option>
                  <option value="700">Bold</option>
                </select>
              </label>
              <label className="cfpw-clean-field cfpw-clean-color-field">
                <span>Accent colour</span>
                <input type="color" value={draft.accentColor} onChange={(event) => update("accentColor", event.currentTarget.value)} />
              </label>
              <label className="cfpw-clean-field">
                <span>Corner radius ({draft.borderRadius}px)</span>
                <input type="range" min="0" max="32" value={draft.borderRadius} onChange={(event) => update("borderRadius", Number(event.currentTarget.value))} />
              </label>
              <label className="cfpw-clean-field">
                <span>Vertical padding ({draft.verticalPadding}px)</span>
                <input type="range" min="4" max="18" value={draft.verticalPadding} onChange={(event) => update("verticalPadding", Number(event.currentTarget.value))} />
              </label>
              <label className="cfpw-clean-field">
                <span>Horizontal padding ({draft.horizontalPadding}px)</span>
                <input type="range" min="0" max="24" value={draft.horizontalPadding} onChange={(event) => update("horizontalPadding", Number(event.currentTarget.value))} />
              </label>
              <label className="cfpw-clean-field">
                <span>Text alignment</span>
                <select value={draft.textAlignment} onChange={(event) => update("textAlignment", event.currentTarget.value as DesignDraft["textAlignment"])}>
                  <option value="LEFT">Left</option>
                  <option value="CENTER">Center</option>
                  <option value="RIGHT">Right</option>
                </select>
              </label>
              <label className="cfpw-clean-field">
                <span>Icon</span>
                <select value={draft.icon} onChange={(event) => update("icon", event.currentTarget.value as DesignDraft["icon"])}>
                  <option value="NONE">None</option>
                  <option value="SPARKLES">Sparkles</option>
                  <option value="GIFT">Gift</option>
                  <option value="STAR">Star</option>
                  <option value="HEART">Heart</option>
                </select>
              </label>
              <label className="cfpw-clean-field">
                <span>Shadow</span>
                <select value={draft.boxShadow} onChange={(event) => update("boxShadow", event.currentTarget.value as DesignDraft["boxShadow"])}>
                  <option value="NONE">None</option>
                  <option value="SOFT">Soft</option>
                </select>
              </label>
            </div>
          )}
        </details>
        <div className="cfpw-clean-editor-actions">
          <button className="cfpw-button cfpw-button--quiet" type="button" onClick={reset} disabled={!dirty}>Reset changes</button>
          <button className="cfpw-button cfpw-button--primary" type="submit" disabled={!dirty || designFetcher.state !== "idle"}>
            {designFetcher.state !== "idle" ? "Saving…" : "Save changes"}
          </button>
        </div>
        {designFetcher.data?.message ? (
          <p className={designFetcher.data.success ? "cfpw-save-feedback cfpw-save-feedback--success" : "cfpw-result cfpw-result--error"} role={designFetcher.data.success ? "status" : "alert"}>
            {designFetcher.data.message}
          </p>
        ) : null}
      </designFetcher.Form>
    </section>
  );
}

function PlacementGlyph({ placement }: { placement: Placement }) {
  if (placement === "PRODUCT") {
    return (
      <svg viewBox="0 0 40 40" aria-hidden="true">
        <path d="M12 14h16l2 19H10l2-19Z" />
        <path d="M16 15v-3a4 4 0 0 1 8 0v3" />
        <path d="M16 22h8" />
      </svg>
    );
  }
  if (placement === "CART") {
    return (
      <svg viewBox="0 0 40 40" aria-hidden="true">
        <path d="M8 11h4l3 17h15l4-12H14" />
        <path d="M17 18h12M18 22h10" />
        <circle cx="18" cy="33" r="2" />
        <circle cx="29" cy="33" r="2" />
      </svg>
    );
  }
  if (placement === "CUSTOMER_PROFILE") {
    return (
      <svg viewBox="0 0 40 40" aria-hidden="true">
        <circle cx="20" cy="13" r="6" />
        <path d="M8 34c1-7 5-11 12-11s11 4 12 11" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 40 40" aria-hidden="true">
      <rect x="9" y="7" width="22" height="27" rx="4" />
      <path d="M14 14h12M14 19h8M14 26h12" />
      <path d="m24 23 2 2 4-5" />
    </svg>
  );
}

type ExtensionActivation = {
  handle?: string;
  status?: "active" | "available" | "unavailable" | string;
  target?: string;
  activations?: Array<{ target?: string; themeId?: string }>;
};
type ExtensionInfo = {
  handle?: string;
  type?: "ui_extension" | "theme_app_extension" | string;
  activations?: ExtensionActivation[];
};
type SetupStatus = { label: string; tone: "success" | "warning" | "neutral" | "danger" };

function getSetupStatus(
  placement: Placement,
  extensions: ExtensionInfo[] | null,
  shopifyPlus: boolean | null,
): SetupStatus {
  if (placement === "CHECKOUT") {
    if (shopifyPlus === false) return { label: "Plan required", tone: "warning" };
    if (!extensions) return { label: "Status unavailable", tone: "neutral" };
    const checkoutExtension = extensions.find((item) =>
      item.type === "ui_extension" && item.handle === "pikmora-perks-checkout",
    );
    if (!checkoutExtension) return { label: "Status unavailable", tone: "neutral" };
    const active = checkoutExtension.activations?.some((activation) =>
      activation.target === "purchase.checkout.block.render",
    );
    return active
      ? { label: "Enabled", tone: "success" }
      : { label: "Setup required", tone: "warning" };
  }

  if (placement === "CUSTOMER_PROFILE") {
    if (!extensions) return { label: "Status unavailable", tone: "neutral" };
    const accountExtension = extensions.find((item) =>
      item.type === "ui_extension" && item.handle === "pikmora-perks-customer-account",
    );
    if (!accountExtension) return { label: "Status unavailable", tone: "neutral" };
    const active = accountExtension.activations?.some((activation) =>
      activation.target === "customer-account.profile.block.render",
    );
    return active
      ? { label: "Added to account", tone: "success" }
      : { label: "Setup required", tone: "warning" };
  }

  if (!extensions) return { label: "Status unavailable", tone: "neutral" };
  const handle = placement === "PRODUCT" ? "product-reward" : "cart-reward";
  const themeExtension = extensions.find((item) => item.type === "theme_app_extension");
  const block = themeExtension?.activations?.find((activation) => activation.handle === handle);
  if (block?.status === "active") return { label: "Added to theme", tone: "success" };
  if (block?.status === "available") return { label: "Setup required", tone: "warning" };
  if (block?.status === "unavailable") return { label: "Unavailable", tone: "danger" };
  return { label: "Status unavailable", tone: "neutral" };
}

export default function PromotionalWidgetsPage() {
  const data = useLoaderData<typeof loader>();
  const toggleFetcher = useFetcher<ActionResult>();
  const [editingPlacement, setEditingPlacement] = useState<Placement>("PRODUCT");
  const [draft, setDraft] = useState<DesignDraft | null>(() => {
    const widget = data.widgets.find((item) => item.placements.includes("PRODUCT"));
    return widget ? makeDraft(widget) : null;
  });
  const [extensions, setExtensions] = useState<ExtensionInfo[] | null>(null);

  useEffect(() => {
    let active = true;
    const bridge = (window as unknown as {
      shopify?: { app?: { extensions?: () => Promise<ExtensionInfo[]> } };
    }).shopify;
    const readExtensions = bridge?.app?.extensions;
    if (!readExtensions) {
      setExtensions(null);
      return () => { active = false; };
    }
    void readExtensions.call(bridge?.app)
      .then((result) => { if (active) setExtensions(Array.isArray(result) ? result : null); })
      .catch(() => { if (active) setExtensions(null); });
    return () => { active = false; };
  }, []);

  const currentPage = PAGE_CONFIGS.find((item) => item.placement === editingPlacement) ?? PAGE_CONFIGS[0];
  const currentWidget = data.widgets.find((widget) => widget.placements.includes(editingPlacement));
  const currentDraft = draft ?? (currentWidget ? makeDraft(currentWidget) : null);
  const setCurrentDraft = useCallback((next: DesignDraft) => setDraft(next), []);

  function selectPlacement(page: typeof PAGE_CONFIGS[number], widget: WidgetRecord) {
    setEditingPlacement(page.placement);
    setDraft(makeDraft(widget));
  }

  return (
    <s-page heading="Storefront Widgets">
      <main className="cfpw-clean-page">
        <header className="cfpw-clean-header">
          <div>
            <span className="cfpw-eyebrow">REWARD DISPLAY</span>
            <h2>Storefront Widgets</h2>
            <p>Manage where rewards appear in your store and customize their appearance.</p>
          </div>
        </header>

        {toggleFetcher.data?.message ? (
          <div className={toggleFetcher.data.success ? "cfpw-result" : "cfpw-result cfpw-result--error"} role="status">
            {toggleFetcher.data.message}
          </div>
        ) : null}

        <section className="cfpw-placement-grid" aria-label="Widget placements">
          {PAGE_CONFIGS.map((page) => {
            const widget = data.widgets.find((item) => item.placements.includes(page.placement));
            if (!widget) return null;
            const selected = editingPlacement === page.placement;
            const status = getSetupStatus(page.placement, extensions, data.shopifyPlus);
            return (
              <article className={"cfpw-placement-card" + (selected ? " is-selected" : "")} key={page.placement}>
                <div className="cfpw-placement-card-top">
                  <button
                    type="button"
                    className="cfpw-placement-select"
                    aria-pressed={selected}
                    onClick={() => selectPlacement(page, widget)}
                  >
                    <span className={"cfpw-clean-placement-icon cfpw-placement-glyph--" + page.placement.toLowerCase()}>
                      <PlacementGlyph placement={page.placement} />
                    </span>
                    <span className="cfpw-clean-placement-copy">
                      <strong>{page.title}</strong>
                      <small>{page.detail}</small>
                    </span>
                  </button>
                  <div className="cfpw-placement-card-status">
                    <span className={"cfpw-placement-status cfpw-placement-status--" + status.tone}>{status.label}</span>
                    <label className="cfpw-switch cfpw-clean-switch">
                      <input
                        className="cfpw-switch-input"
                        type="checkbox"
                        aria-label={"Enable widget on " + page.title}
                        checked={widget.enabled}
                        disabled={toggleFetcher.state !== "idle"}
                        onChange={(event) => toggleFetcher.submit({
                          operation: "toggle",
                          id: widget.id,
                          placement: page.placement,
                          enabled: String(event.currentTarget.checked),
                        }, { method: "post" })}
                      />
                      <span className="cfpw-switch-track" aria-hidden="true" />
                      <span className="cfpw-switch-state">{widget.enabled ? "On" : "Off"}</span>
                    </label>
                  </div>
                </div>
                <div className="cfpw-placement-card-actions">
                  <a
                    className="cfpw-placement-setup"
                    href={data.setupLinks[page.placement]}
                    target="_top"
                    rel="noreferrer"
                  >
                    Setup <span aria-hidden="true">↗</span>
                  </a>
                  <button
                    type="button"
                    className="cfpw-placement-customize"
                    aria-pressed={selected}
                    onClick={() => selectPlacement(page, widget)}
                  >
                    Customize
                  </button>
                </div>
              </article>
            );
          })}
        </section>

        <div className="cfpw-editor-preview-grid">
          <section className="cfpw-clean-main" aria-label="Placement customization">
            {currentWidget && currentPage && currentDraft ? (
              <DesignEditor
                key={editingPlacement}
                page={currentPage}
                widget={currentWidget}
                draft={currentDraft}
                setDraft={setCurrentDraft}
              />
            ) : null}
            {editingPlacement === "CHECKOUT" ? (
              <div className="cfpw-clean-plan-note" role="note">
                <strong>Checkout availability</strong>
                <p>
                  {data.shopifyPlus === false
                    ? `This store is on the ${data.planName} plan. Shopify requires Shopify Plus for checkout UI extensions on the information, shipping and payment steps. Setup opens Shopify's Checkout settings so you can review the available configuration; this placement will not be available in those checkout steps on the current plan.`
                    : data.shopifyPlus === true
                      ? "Add this block through Shopify's Checkout Editor. Shopify controls its visual styling and lets you choose its placement."
                      : "Shopify controls checkout extension availability and styling. Check your plan in Shopify Admin before enabling this placement."}
                </p>
              </div>
            ) : null}
          </section>
          {currentDraft ? <DevicePreview draft={currentDraft} page={currentPage} /> : null}
        </div>
      </main>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);

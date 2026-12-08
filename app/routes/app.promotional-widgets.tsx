import type { CSSProperties } from "react";
import { useEffect, useState } from "react";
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
    title: "Product page",
    prompt: "Show your credit as a promotional widget on the product page",
    detail: "Place it below Add to cart or Buy it now.",
    name: "Product page Store Credit",
    headline: "You can earn",
    message: "Earn Store Credit when you complete an eligible purchase.",
    setupLabel: "Add to product page",
  },
  {
    placement: "CART",
    title: "Cart page",
    prompt: "Show your credit as a promotional widget on the cart page",
    detail: "Show the estimated reward for the cart.",
    name: "Cart page Store Credit",
    headline: "Your cart can earn",
    message: "Complete your order to earn Store Credit.",
    setupLabel: "Add to cart page",
  },
  {
    placement: "CHECKOUT",
    title: "Checkout page",
    prompt: "Show your credit as a promotional widget at checkout",
    detail: "Use Shopify's native checkout banner styling.",
    name: "Checkout Store Credit",
    headline: "You can earn Store Credit",
    message: "Your eligible order earns Store Credit after fulfilment.",
    setupLabel: "Add to checkout",
  },
  {
    placement: "CUSTOMER_PROFILE",
    title: "Customer account",
    prompt: "Show your credit as a promotional widget in customer accounts",
    detail: "Remind customers that their next order can earn credit.",
    name: "Customer account Store Credit",
    headline: "Your next order can earn Store Credit",
    message: "Shop again and earn Store Credit on eligible orders.",
    setupLabel: "Add to customer accounts",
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
type ActionResult = { success: boolean; message: string; kind?: "toggle" | "save" };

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
    automationRuleId: null,
    name: page.name,
    placements: [page.placement],
    headline: source?.headline || page.headline,
    description: null,
    message: source?.message || page.message,
    supportingText: source?.supportingText ?? null,
    termsAndConditions: null,
    ctaLabel: null,
    ctaUrl: null,
    profileHeadline: source?.profileHeadline || page.headline,
    profileMessage: source?.profileMessage || page.message,
    ...DEFAULT_APPEARANCE,
    ...(source ? {
      style: source.style === "CARD" ? "CARD" : "INLINE",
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
      icon: source.icon,
      mobilePresentation: source.mobilePresentation || "COMPACT",
    } : {}),
    startsAt: null,
    endsAt: null,
    scheduleTimeZone: "UTC",
    priority: 0,
    enabled: source?.enabled ?? false,
  };
}

async function ensurePageWidgets(shop: string) {
  const existing = await db.promotionalWidget.findMany({
    where: { shop },
    orderBy: [{ priority: "asc" }, { createdAt: "asc" }],
  }) as unknown as WidgetRecord[];
  const used = new Set<string>();
  const widgets: WidgetRecord[] = [];

  for (const page of PAGE_CONFIGS) {
    const matches = existing.filter((widget) => widget.placements.includes(page.placement));
    const source = matches.find((widget) => !used.has(widget.id) && widget.placements.length === 1)
      ?? matches.find((widget) => !used.has(widget.id))
      ?? matches[0];

    if (source && !used.has(source.id)) {
      const alreadyPageSpecific =
        source.placements.length === 1 &&
        source.placements[0] === page.placement &&
        source.automationRuleId === null &&
        source.startsAt === null &&
        source.endsAt === null &&
        source.priority === 0;
      const widget = alreadyPageSpecific
        ? source
        : await db.promotionalWidget.update({
          where: { id: source.id },
          data: pageData(shop, page, source),
        }) as unknown as WidgetRecord;
      used.add(widget.id);
      widgets.push(widget);
      continue;
    }

    const widget = await db.promotionalWidget.create({
      data: pageData(shop, page, source),
    }) as unknown as WidgetRecord;
    used.add(widget.id);
    widgets.push(widget);
  }

  const unusedIds = existing.map((widget) => widget.id).filter((id) => !used.has(id));
  if (unusedIds.length) {
    await db.promotionalWidget.updateMany({
      where: { shop, id: { in: unusedIds } },
      data: { enabled: false, placements: [] },
    });
  }
  return widgets;
}

export async function loader({ request }: LoaderFunctionArgs) {
  const { session } = await authenticate.admin(request);
  const [widgets, activeRuleCount] = await Promise.all([
    ensurePageWidgets(session.shop),
    db.automationRule.count({
      where: { shop: session.shop, enabled: true, archivedAt: null, trigger: "ORDER_FULFILLED" },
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
    widgets,
    activeRuleCount,
    setupLinks: {
      PRODUCT: themeBlockUrl("product", "product-reward", "mainSection"),
      CART: themeBlockUrl("cart", "cart-reward", "newAppsSection"),
      CHECKOUT: shopBase + "/admin/settings/checkout",
      CUSTOMER_PROFILE: shopBase + "/admin/settings/customer_accounts",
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

    await db.promotionalWidget.update({
      where: { id: current.id },
      data: settings,
    });
    return Response.json({ success: true, message: "Design saved.", kind: "save" } satisfies ActionResult);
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
  const alignMargin = draft.boxAlignment === "CENTER"
    ? "auto"
    : draft.boxAlignment === "RIGHT" ? "0 0 0 auto" : "0 auto 0 0";
  const style: CSSProperties = nativeSurface ? {} : {
    width: draft.widthPercent + "%",
    maxWidth: "100%",
    margin: alignMargin,
    background: draft.backgroundColor,
    color: draft.textColor,
    borderColor: draft.accentColor,
    borderWidth: draft.borderWidth + "px",
    borderStyle: "solid",
    borderRadius: draft.borderRadius + "px",
    padding: draft.verticalPadding + "px " + draft.horizontalPadding + "px",
    fontFamily: FONT_STACKS[draft.fontFamily],
    fontSize: draft.fontSize + "px",
    fontWeight: draft.fontWeight,
    textAlign: draft.textAlignment.toLowerCase() as "left" | "center" | "right",
    boxShadow: draft.boxShadow === "SOFT" ? "0 3px 12px rgba(20,35,28,.12)" : "none",
  };
  return (
    <div className={nativeSurface ? "cfpw-preview-native cfpw-preview-native--" + draft.bannerTone.toLowerCase() : "cfpw-live-widget cfpw-live-widget--" + draft.style} style={style}>
      {draft.icon !== "NONE" && !nativeSurface ? <span className="cfpw-live-icon" style={{color:draft.accentColor}}>{draft.icon === "GIFT" ? "♧" : draft.icon === "HEART" ? "♥" : draft.icon === "STAR" ? "★" : "✦"}</span> : null}
      <span className="cfpw-live-copy">
        <strong>{draft.headline || "You can earn"}</strong>
        {nativeSurface && page.placement === "CHECKOUT" && draft.message ? <small>{draft.message}</small> : null}
        {draft.supportingText ? <small>{draft.supportingText}</small> : null}
      </span>
      {page.placement === "CUSTOMER_PROFILE" ? (
        <small className="cfpw-live-account-message">{draft.message}</small>
      ) : (
        <strong className="cfpw-live-amount" style={{color:nativeSurface ? "inherit" : draft.accentColor}}>₹500.00 Store Credit</strong>
      )}
    </div>
  );
}

function DevicePreview({ draft, page }: { draft: DesignDraft; page: typeof PAGE_CONFIGS[number] }) {
  const nativeSurface = page.placement === "CHECKOUT" || page.placement === "CUSTOMER_PROFILE";
  const [device, setDevice] = useState<"DESKTOP" | "MOBILE">("DESKTOP");
  return (
    <aside className="cfpw-preview-panel">
      <div className="cfpw-preview-heading">
        <div>
          <strong>Live preview</strong>
          <span>{page.title}</span>
        </div>
        <div className="cfpw-device-switch">
          <button type="button" aria-pressed={device === "DESKTOP"} onClick={() => setDevice("DESKTOP")}>Desktop</button>
          <button type="button" aria-pressed={device === "MOBILE"} onClick={() => setDevice("MOBILE")}>Mobile</button>
        </div>
      </div>
      <div className={"cfpw-preview-viewport cfpw-preview-viewport--" + device.toLowerCase()}>
        <div className="cfpw-preview-storebar">Your Store</div>
        <div className="cfpw-preview-page-context">
          {page.placement === "PRODUCT" ? (
            <>
              <div className="cfpw-preview-placeholder" />
              <span className="cfpw-preview-lines">Product name · ₹1,499</span>
              <div className="cfpw-preview-action">Add to cart</div>
            </>
          ) : page.placement === "CART" ? (
            <>
              <strong>Your cart</strong>
              <span className="cfpw-preview-lines">Product · Quantity 1</span>
              <div className="cfpw-preview-action">Checkout</div>
            </>
          ) : page.placement === "CHECKOUT" ? (
            <>
              <strong>Checkout</strong>
              <span className="cfpw-preview-lines">Contact · Delivery · Payment</span>
            </>
          ) : (
            <>
              <strong>Your account</strong>
              <span className="cfpw-preview-lines">Orders · Profile · Addresses</span>
            </>
          )}
          <PreviewWidget draft={draft} page={page} />
        </div>
      </div>
      {nativeSurface ? (
        <p className="cfpw-preview-note">Shopify controls the font and base styling. The preview reflects the selected native banner tone.</p>
      ) : (
        <p className="cfpw-preview-note">Sample reward shown for design preview only. Actual amount follows the first matching active reward rule.</p>
      )}
    </aside>
  );
}

function DesignEditor({
  page,
  widget,
  draft,
  setDraft,
  onClose,
}: {
  page: typeof PAGE_CONFIGS[number];
  widget: WidgetRecord;
  draft: DesignDraft;
  setDraft: (next: DesignDraft) => void;
  onClose: () => void;
}) {
  const designFetcher = useFetcher<ActionResult>();
  const nativeSurface = page.placement === "CHECKOUT" || page.placement === "CUSTOMER_PROFILE";
  useEffect(() => {
    if (designFetcher.data?.success && designFetcher.data.kind === "save") onClose();
  }, [designFetcher.data, onClose]);
  const update = <K extends keyof DesignDraft>(key: K, value: DesignDraft[K]) => setDraft({ ...draft, [key]: value });
  return (
    <section className="cfpw-editor">
      <header className="cfpw-editor-header">
        <div>
          <span className="cfpw-editor-eyebrow">PAGE TEMPLATE</span>
          <h3>Edit {page.title} design</h3>
          <p>Changes apply only to this page.</p>
        </div>
        <button type="button" className="cfpw-close" onClick={onClose} aria-label="Close editor">×</button>
      </header>

      <div className="cfpw-editor-layout">
        <designFetcher.Form method="post" className="cfpw-editor-form">
          <input type="hidden" name="operation" value="save-design" />
          <input type="hidden" name="id" value={widget.id} />
          <input type="hidden" name="placement" value={page.placement} />
          <input type="hidden" name="headline" value={draft.headline} />
          {!nativeSurface ? <input type="hidden" name="message" value={draft.message} /> : null}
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

          <div className="cfpw-editor-section">
            <h4>Text</h4>
            <label className="cfpw-control">
              <span>Heading</span>
              <input value={draft.headline} maxLength={120} onChange={(event) => update("headline", event.currentTarget.value)} />
            </label>
            <label className="cfpw-control">
              <span>Supporting line <small>Optional</small></span>
              <input value={draft.supportingText} maxLength={240} onChange={(event) => update("supportingText", event.currentTarget.value)} />
            </label>
            {nativeSurface ? (
              <>
                <label className="cfpw-control">
                  <span>Message</span>
                  <textarea rows={2} value={draft.message} maxLength={240} onChange={(event) => update("message", event.currentTarget.value)} />
                </label>
                <label className="cfpw-control">
                  <span>Banner tone</span>
                  <select value={draft.bannerTone} onChange={(event) => update("bannerTone", event.currentTarget.value as DesignDraft["bannerTone"])}>
                    <option value="INFO">Informational</option>
                    <option value="SUCCESS">Success</option>
                    <option value="WARNING">Warning</option>
                  </select>
                </label>
              </>
            ) : null}
          </div>

          {nativeSurface ? (
            <div className="cfpw-platform-note">
              <strong>Shopify-managed styling</strong>
              <p>Shopify controls fonts, custom colours and CSS on these pages. You can edit the message and choose a supported banner tone; the rest follows your store&apos;s Shopify branding.</p>
            </div>
          ) : (
            <>
              <div className="cfpw-editor-section">
                <h4>Layout</h4>
                <div className="cfpw-control-grid">
                  <label className="cfpw-control">
                    <span>Widget shape</span>
                    <select value={draft.style} onChange={(event) => update("style", event.currentTarget.value as DesignDraft["style"])}>
                      <option value="INLINE">Slim strip</option>
                      <option value="CARD">Box</option>
                    </select>
                  </label>
                  <label className="cfpw-control">
                    <span>Width ({draft.widthPercent}%)</span>
                    <input type="range" min="50" max="100" step="5" value={draft.widthPercent} onChange={(event) => update("widthPercent", Number(event.currentTarget.value))} />
                  </label>
                  <label className="cfpw-control">
                    <span>Box position</span>
                    <select value={draft.boxAlignment} onChange={(event) => update("boxAlignment", event.currentTarget.value as DesignDraft["boxAlignment"])}>
                      <option value="LEFT">Left</option>
                      <option value="CENTER">Center</option>
                      <option value="RIGHT">Right</option>
                    </select>
                  </label>
                  <label className="cfpw-control">
                    <span>Text alignment</span>
                    <select value={draft.textAlignment} onChange={(event) => update("textAlignment", event.currentTarget.value as DesignDraft["textAlignment"])}>
                      <option value="LEFT">Left</option>
                      <option value="CENTER">Center</option>
                      <option value="RIGHT">Right</option>
                    </select>
                  </label>
                </div>
              </div>

              <div className="cfpw-editor-section">
                <h4>Typography</h4>
                <div className="cfpw-control-grid">
                  <label className="cfpw-control">
                    <span>Font</span>
                    <select value={draft.fontFamily} onChange={(event) => update("fontFamily", event.currentTarget.value as DesignDraft["fontFamily"])}>
                      <option value="SYSTEM">System</option>
                      <option value="SERIF">Serif</option>
                      <option value="MONO">Monospace</option>
                    </select>
                  </label>
                  <label className="cfpw-control">
                    <span>Font size ({draft.fontSize}px)</span>
                    <input type="range" min="11" max="28" value={draft.fontSize} onChange={(event) => update("fontSize", Number(event.currentTarget.value))} />
                  </label>
                  <label className="cfpw-control">
                    <span>Font weight</span>
                    <select value={String(draft.fontWeight)} onChange={(event) => update("fontWeight", Number(event.currentTarget.value) as DesignDraft["fontWeight"])}>
                      <option value="400">Normal</option>
                      <option value="500">Medium</option>
                      <option value="600">Semibold</option>
                      <option value="700">Bold</option>
                    </select>
                  </label>
                  <label className="cfpw-control">
                    <span>Icon</span>
                    <select value={draft.icon} onChange={(event) => update("icon", event.currentTarget.value as DesignDraft["icon"])}>
                      <option value="NONE">None</option>
                      <option value="SPARKLES">Sparkles</option>
                      <option value="GIFT">Gift</option>
                      <option value="STAR">Star</option>
                      <option value="HEART">Heart</option>
                    </select>
                  </label>
                </div>
              </div>

              <div className="cfpw-editor-section">
                <h4>Colours and box</h4>
                <div className="cfpw-control-grid">
                  <label className="cfpw-control cfpw-color-control">
                    <span>Text</span><input type="color" value={draft.textColor} onChange={(event) => update("textColor", event.currentTarget.value)} />
                  </label>
                  <label className="cfpw-control cfpw-color-control">
                    <span>Background</span><input type="color" value={draft.backgroundColor} onChange={(event) => update("backgroundColor", event.currentTarget.value)} />
                  </label>
                  <label className="cfpw-control cfpw-color-control">
                    <span>Accent / border</span><input type="color" value={draft.accentColor} onChange={(event) => update("accentColor", event.currentTarget.value)} />
                  </label>
                  <label className="cfpw-control">
                    <span>Corner radius ({draft.borderRadius}px)</span>
                    <input type="range" min="0" max="32" value={draft.borderRadius} onChange={(event) => update("borderRadius", Number(event.currentTarget.value))} />
                  </label>
                  <label className="cfpw-control">
                    <span>Border width ({draft.borderWidth}px)</span>
                    <input type="range" min="0" max="3" value={draft.borderWidth} onChange={(event) => update("borderWidth", Number(event.currentTarget.value))} />
                  </label>
                  <label className="cfpw-control">
                    <span>Vertical padding ({draft.verticalPadding}px)</span>
                    <input type="range" min="4" max="18" value={draft.verticalPadding} onChange={(event) => update("verticalPadding", Number(event.currentTarget.value))} />
                  </label>
                  <label className="cfpw-control">
                    <span>Horizontal padding ({draft.horizontalPadding}px)</span>
                    <input type="range" min="0" max="24" value={draft.horizontalPadding} onChange={(event) => update("horizontalPadding", Number(event.currentTarget.value))} />
                  </label>
                  <label className="cfpw-control">
                    <span>Shadow</span>
                    <select value={draft.boxShadow} onChange={(event) => update("boxShadow", event.currentTarget.value as DesignDraft["boxShadow"])}>
                      <option value="NONE">None</option>
                      <option value="SOFT">Soft</option>
                    </select>
                  </label>
                </div>
              </div>
            </>
          )}

          <div className="cfpw-editor-actions">
            <button className="cfpw-button cfpw-button--quiet" type="button" onClick={onClose}>Cancel</button>
            <button className="cfpw-button cfpw-button--primary" type="submit" disabled={designFetcher.state !== "idle"}>
              {designFetcher.state !== "idle" ? "Saving…" : "Save design"}
            </button>
          </div>
        </designFetcher.Form>

      </div>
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
  if (placement === "CHECKOUT") {
    return (
      <svg viewBox="0 0 40 40" aria-hidden="true">
        <rect x="9" y="7" width="22" height="27" rx="4" />
        <path d="M14 14h12M14 19h8M14 26h12" />
        <path d="m24 23 2 2 4-5" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 40 40" aria-hidden="true">
      <circle cx="20" cy="13" r="6" />
      <path d="M8 33c1.2-6 5.2-9 12-9s10.8 3 12 9" />
      <path d="M28 12h5M30.5 9.5v5" />
    </svg>
  );
}

export default function PromotionalWidgetsPage() {
  const data = useLoaderData<typeof loader>();
  const toggleFetcher = useFetcher<ActionResult>();
  const [editingPlacement, setEditingPlacement] = useState<Placement | null>(null);
  const [previewPlacement, setPreviewPlacement] = useState<Placement>("PRODUCT");
  const [draft, setDraft] = useState<DesignDraft | null>(null);

  const enabledCount = data.widgets.filter((widget) => widget.enabled).length;
  const currentWidget = editingPlacement
    ? data.widgets.find((widget) => widget.placements.includes(editingPlacement))
    : undefined;
  const currentPage = editingPlacement
    ? PAGE_CONFIGS.find((page) => page.placement === editingPlacement)
    : undefined;
  const previewPage = PAGE_CONFIGS.find((page) => page.placement === previewPlacement) ?? PAGE_CONFIGS[0];
  const previewWidget = data.widgets.find((widget) => widget.placements.includes(previewPlacement));
  const previewDraft = editingPlacement === previewPlacement && draft
    ? draft
    : previewWidget
      ? makeDraft(previewWidget)
      : null;

  function openDesign(page: typeof PAGE_CONFIGS[number], widget: WidgetRecord) {
    setPreviewPlacement(page.placement);
    setEditingPlacement(page.placement);
    setDraft(makeDraft(widget));
  }

  return (
    <s-page heading="Promotional widgets">
      <main className="cfpw-page cfpw-simple-page cfpw-workspace-page">
        <header className="cfpw-simple-header cfpw-workspace-header">
          <div className="cfpw-workspace-title">
            <span className="cfpw-eyebrow">STORE CREDIT · DISPLAY</span>
            <h2>Promotional widgets</h2>
            <p>Choose where customers see the credit they can earn.</p>
          </div>
          <div className="cfpw-workspace-summary">
            <span className="cfpw-rule-note">
              {data.activeRuleCount > 0 ? "Connected to your first matching reward rule" : "No active reward rule"}
            </span>
            <div className="cfpw-activation-summary" aria-label={enabledCount + " of 4 placements enabled"}>
              <div className="cfpw-activation-summary-top">
                <strong>{enabledCount} <span>/ 4</span></strong>
                <small>placements active</small>
              </div>
              <div className="cfpw-activation-track">
                <span style={{ width: (enabledCount / PAGE_CONFIGS.length) * 100 + "%" }} />
              </div>
            </div>
          </div>
        </header>

        {toggleFetcher.data?.message ? (
          <div className={toggleFetcher.data.success ? "cfpw-result" : "cfpw-result cfpw-result--error"} role="status">
            {toggleFetcher.data.message}
          </div>
        ) : null}

        <div className="cfpw-workspace">
          <section className="cfpw-workspace-main" aria-label="Promotional widget setup">
            <div className="cfpw-workspace-section-heading">
              <div>
                <h3>Where should it appear?</h3>
                <p>Switch on a placement, then tailor its message and look.</p>
              </div>
              <span>01 <i>/</i> 04</span>
            </div>

            <div className="cfpw-placement-grid">
              {PAGE_CONFIGS.map((page) => {
                const widget = data.widgets.find((item) => item.placements.includes(page.placement));
                if (!widget) return null;
                const selected = previewPlacement === page.placement;
                return (
                  <article
                    className={"cfpw-placement-card" + (selected ? " is-selected" : "")}
                    key={page.placement}
                  >
                    <div className="cfpw-placement-card-top">
                      <div className={"cfpw-placement-glyph cfpw-placement-glyph--" + page.placement.toLowerCase()}>
                        <PlacementGlyph placement={page.placement} />
                      </div>
                      <div className="cfpw-placement-copy">
                        <strong>{page.title}</strong>
                        <span>{page.detail}</span>
                      </div>
                      <span className={"cfpw-status" + (widget.enabled ? " cfpw-status--active" : "")}>
                        {widget.enabled ? "Active" : "Off"}
                      </span>
                    </div>

                    <div className="cfpw-placement-card-bottom">
                      <label className="cfpw-switch">
                        <input
                          className="cfpw-switch-input"
                          type="checkbox"
                          aria-label={"Show widget on " + page.title}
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
                      <div className="cfpw-placement-actions">
                        <button
                          className="cfpw-card-action cfpw-card-action--edit"
                          type="button"
                          onClick={() => openDesign(page, widget)}
                        >
                          Edit design
                        </button>
                        <button
                          className="cfpw-card-action cfpw-card-action--preview"
                          type="button"
                          aria-pressed={selected}
                          onClick={() => setPreviewPlacement(page.placement)}
                        >
                          Preview
                        </button>
                        <a
                          className="cfpw-setup-link"
                          href={data.setupLinks[page.placement]}
                          target="_blank"
                          rel="noreferrer"
                        >
                          Set up <span aria-hidden="true">↗</span>
                        </a>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>

            {currentPage && currentWidget && draft ? (
              <DesignEditor
                page={currentPage}
                widget={currentWidget}
                draft={draft}
                setDraft={setDraft}
                onClose={() => { setEditingPlacement(null); setDraft(null); }}
              />
            ) : null}

            <p className="cfpw-workspace-footnote">
              {data.activeRuleCount === 0
                ? "Activate an order-fulfilled reward rule before customers can see an estimated credit amount."
                : "The first matching active reward rule sets the estimate. Shopify remains the source of truth for Store Credit."}
            </p>
          </section>

          {previewDraft ? (
            <DevicePreview draft={previewDraft} page={previewPage} />
          ) : null}
        </div>
      </main>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);

import { useEffect, useMemo, useState } from "react";
import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useFetcher, useLoaderData } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";

import { authenticate } from "../shopify.server";
import db from "../db.server";
import { getBillingStatus, getPlanSelectionUrl } from "../services/billing.server";
import { DEFAULT_ISSUED_MESSAGE, LEGACY_DEFAULT_ISSUED_MESSAGE } from "../domain/email-template.mjs";
import { hasExpiryReminderScheduleChanged, expiryScanResetFields, normalizeExpiryReminderDays } from "../domain/email-reminder-schedule.mjs";

type ActionResponse = {
  success?: boolean;
  error?: string;
  message?: string;
  settings?: Settings;
};

type Settings = {
  issuedEmailMode: "SHOPIFY_NATIVE" | "CREDITFLOW_CUSTOM" | "DISABLED";
  expiryReminderEnabled: boolean;
  expiryReminderDays: number[];
  senderName: string;
  replyToEmail: string;
  logoUrl: string;
  accentColor: string;
  issuedSubject: string;
  issuedHeadline: string;
  issuedMessage: string;
  issuedCtaLabel: string;
  expirySubject: string;
  expiryHeadline: string;
  expiryMessage: string;
  expiryCtaLabel: string;
  reversalSubject: string;
  reversalHeadline: string;
  reversalMessage: string;
  reversalCtaLabel: string;
  footerText: string;
};

const DEFAULT_SETTINGS: Settings = {
  issuedEmailMode: "SHOPIFY_NATIVE",
  expiryReminderEnabled: false,
  expiryReminderDays: [7, 1],
  senderName: "",
  replyToEmail: "",
  logoUrl: "",
  accentColor: "#5B21B6",
  issuedSubject: "A little something for your next order",
  issuedHeadline: "You've got store credit!",
  issuedMessage: DEFAULT_ISSUED_MESSAGE,
  issuedCtaLabel: "Shop now",
  expirySubject: "Your store credit is about to expire",
  expiryHeadline: "A little reminder before it expires",
  expiryMessage: "You still have {{ remaining_amount }} in store credit. Use it before {{ expiry_date }}.",
  expiryCtaLabel: "Use my credit",
  reversalSubject: "Your store credit was adjusted after a refund",
  reversalHeadline: "Your reward credit was adjusted",
  reversalMessage: "We adjusted {{ reversed_amount }} from your Shopify Store Credit after refund {{ refund_reference }}. Any remaining Store Credit is still available in Shopify.",
  reversalCtaLabel: "Continue shopping",
  footerText: "",
};

const STRING_LIMITS: Record<string, number> = {
  senderName: 100,
  replyToEmail: 254,
  logoUrl: 2048,
  issuedSubject: 180,
  issuedHeadline: 120,
  issuedMessage: 500,
  issuedCtaLabel: 40,
  expirySubject: 180,
  expiryHeadline: 120,
  expiryMessage: 500,
  expiryCtaLabel: 40,
  reversalSubject: 180,
  reversalHeadline: 120,
  reversalMessage: 500,
  reversalCtaLabel: 40,
  footerText: 240,
};

function safeText(form: FormData, key: string) {
  const value = String(form.get(key) ?? "").trim();
  const maximum = STRING_LIMITS[key] ?? 500;
  if (value.length > maximum) {
    throw new Error(key + " is too long.");
  }
  return value;
}

function validateLogoUrl(value: string) {
  if (!value) return null;
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error("Logo URL must be a valid HTTPS URL.");
  }
  if (parsed.protocol !== "https:") {
    throw new Error("Logo URL must use HTTPS.");
  }
  return parsed.toString();
}

function serializeSettings(settings: Awaited<ReturnType<typeof db.emailNotificationSettings.upsert>>): Settings {
  const days = Array.isArray(settings.expiryReminderDays)
    ? settings.expiryReminderDays.map(Number).filter((day) => [1, 3, 7].includes(day))
    : [7, 1];

  return {
    issuedEmailMode: settings.issuedEmailMode,
    expiryReminderEnabled: settings.expiryReminderEnabled,
    expiryReminderDays: days,
    senderName: settings.senderName ?? "",
    replyToEmail: settings.replyToEmail ?? "",
    logoUrl: settings.logoUrl ?? "",
    accentColor: settings.accentColor,
    issuedSubject: settings.issuedSubject,
    issuedHeadline: settings.issuedHeadline,
    issuedMessage: settings.issuedMessage === LEGACY_DEFAULT_ISSUED_MESSAGE
      ? DEFAULT_ISSUED_MESSAGE
      : settings.issuedMessage,
    issuedCtaLabel: settings.issuedCtaLabel,
    expirySubject: settings.expirySubject,
    expiryHeadline: settings.expiryHeadline,
    expiryMessage: settings.expiryMessage,
    expiryCtaLabel: settings.expiryCtaLabel,
    reversalSubject: settings.reversalSubject,
    reversalHeadline: settings.reversalHeadline,
    reversalMessage: settings.reversalMessage,
    reversalCtaLabel: settings.reversalCtaLabel,
    footerText: settings.footerText ?? "",
  };
}

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const shop = session.shop;
  let billing = null;
  try { billing = await getBillingStatus(admin, shop); } catch { /* Paid features remain disabled when billing cannot be verified. */ }

  const stored = await db.emailNotificationSettings.upsert({
    where: { shop },
    create: { shop },
    update: {},
  });
  const safeSettings = serializeSettings(stored);
  if (!billing?.emailEntitled) {
    if (safeSettings.issuedEmailMode === "CREDITFLOW_CUSTOM") {
      safeSettings.issuedEmailMode = "SHOPIFY_NATIVE";
    }
    safeSettings.expiryReminderEnabled = false;
  }

  return {
    shop,
    settings: safeSettings,
    emailProviderConfigured: Boolean(
      process.env.RESEND_API_KEY && process.env.CREDITFLOW_EMAIL_FROM,
    ),
    emailTrackingConfigured: Boolean(process.env.RESEND_WEBHOOK_SECRET),
    emailWebhookUrl: (process.env.SHOPIFY_APP_URL ?? "").replace(/\/$/, "") + "/webhooks/resend",
    customEmailEntitled: Boolean(billing?.emailEntitled),
    currentPlanName: billing?.planName ?? "Billing status unavailable",
    billingUrl: getPlanSelectionUrl(shop),
  };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  if (request.method !== "POST") {
    return Response.json({ error: "Method not allowed." }, { status: 405 });
  }

  const { admin, session } = await authenticate.admin(request);
  const shop = session.shop;
  const form = await request.formData();

  try {
    const issuedEmailMode = String(form.get("issuedEmailMode") ?? "");
    if (!["SHOPIFY_NATIVE", "CREDITFLOW_CUSTOM", "DISABLED"].includes(issuedEmailMode)) {
      throw new Error("Select a valid credit-issued email mode.");
    }

    const expiryReminderEnabled = form.get("expiryReminderEnabled") === "true";
    const expiryReminderDays = normalizeExpiryReminderDays(
      form.getAll("expiryReminderDays").map((value) => Number(value)),
    );

    if (expiryReminderEnabled && expiryReminderDays.length === 0) {
      throw new Error("Select at least one expiry reminder time.");
    }
    if (expiryReminderEnabled && issuedEmailMode !== "CREDITFLOW_CUSTOM") {
      throw new Error("Expiry reminders require Pikmora Perks-branded email mode.");
    }

    const senderName = safeText(form, "senderName");
    const replyToEmail = safeText(form, "replyToEmail");
    if (replyToEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(replyToEmail)) {
      throw new Error("Enter a valid reply-to email address.");
    }

    const accentColor = String(form.get("accentColor") ?? "");
    if (!/^#[0-9a-f]{6}$/i.test(accentColor)) {
      throw new Error("Choose a valid six-digit brand colour.");
    }

    if (issuedEmailMode === "CREDITFLOW_CUSTOM" || expiryReminderEnabled) {
      const billing = await getBillingStatus(admin, shop, true);
      if (!billing.emailEntitled) {
        throw new Error("Pikmora Perks-branded emails and expiry reminders require the Professional ($19/month) or Business ($49/month) plan. Choose a plan in Plan & usage.");
      }
    }

    const data = {
      issuedEmailMode: issuedEmailMode as Settings["issuedEmailMode"],
      expiryReminderEnabled,
      expiryReminderDays,
      senderName: senderName || null,
      replyToEmail: replyToEmail || null,
      logoUrl: validateLogoUrl(safeText(form, "logoUrl")),
      accentColor,
      issuedSubject: safeText(form, "issuedSubject"),
      issuedHeadline: safeText(form, "issuedHeadline"),
      issuedMessage: safeText(form, "issuedMessage"),
      issuedCtaLabel: safeText(form, "issuedCtaLabel"),
      expirySubject: safeText(form, "expirySubject"),
      expiryHeadline: safeText(form, "expiryHeadline"),
      expiryMessage: safeText(form, "expiryMessage"),
      expiryCtaLabel: safeText(form, "expiryCtaLabel"),
      reversalSubject: safeText(form, "reversalSubject"),
      reversalHeadline: safeText(form, "reversalHeadline"),
      reversalMessage: safeText(form, "reversalMessage"),
      reversalCtaLabel: safeText(form, "reversalCtaLabel"),
      footerText: safeText(form, "footerText") || null,
    };

    if ((issuedEmailMode === "CREDITFLOW_CUSTOM" || expiryReminderEnabled) &&
        !process.env.RESEND_WEBHOOK_SECRET) {
      throw new Error("Configure RESEND_WEBHOOK_SECRET on the host and register the Resend webhook before enabling branded notifications.");
    }

    if (
      (issuedEmailMode === "CREDITFLOW_CUSTOM" || expiryReminderEnabled) &&
      (!process.env.RESEND_API_KEY || !process.env.CREDITFLOW_EMAIL_FROM)
    ) {
      throw new Error(
        "Pikmora Perks email delivery is not configured yet. Add RESEND_API_KEY and CREDITFLOW_EMAIL_FROM to the hosting environment first.",
      );
    }

    const previousSettings = await db.emailNotificationSettings.findUnique({
      where: { shop },
      select: {
        issuedEmailMode: true,
        expiryReminderEnabled: true,
        expiryReminderDays: true,
      },
    });
    const reminderScheduleChanged = hasExpiryReminderScheduleChanged(
      previousSettings,
      { issuedEmailMode, expiryReminderEnabled, expiryReminderDays },
    );

    const saved = await db.emailNotificationSettings.upsert({
      where: { shop },
      create: { shop, ...data },
      update: {
        ...data,
        ...expiryScanResetFields(reminderScheduleChanged),
      },
    });

    return Response.json({
      success: true,
      message: "Customer email settings saved.",
      settings: serializeSettings(saved),
    });
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : "Unable to save email settings." },
      { status: 400 },
    );
  }
};

function replacePreviewTokens(value: string, values: Record<string, string>) {
  return value.replace(/\{\{\s*([a-z_]+)\s*\}\}/gi, (_match, key: string) => values[key] ?? "");
}

function Field({
  label,
  hint,
  value,
  name,
  onChange,
  maxLength,
}: {
  label: string;
  hint?: string;
  value: string;
  name: string;
  onChange: (value: string) => void;
  maxLength?: number;
}) {
  return (
    <label className="cfe-field">
      <span className="cfe-field-label">{label}</span>
      <input
        name={name}
        value={value}
        maxLength={maxLength}
        onChange={(event) => onChange(event.currentTarget.value)}
      />
      {hint ? <span className="cfe-hint">{hint}</span> : null}
    </label>
  );
}

function MessageField({
  label,
  hint,
  value,
  name,
  onChange,
  maxLength,
}: {
  label: string;
  hint?: string;
  value: string;
  name: string;
  onChange: (value: string) => void;
  maxLength?: number;
}) {
  return (
    <label className="cfe-field">
      <span className="cfe-field-label">{label}</span>
      <textarea
        name={name}
        rows={3}
        value={value}
        maxLength={maxLength}
        onChange={(event) => onChange(event.currentTarget.value)}
      />
      {hint ? <span className="cfe-hint">{hint}</span> : null}
    </label>
  );
}

export default function NotificationsPage() {
  const data = useLoaderData<typeof loader>();
  const fetcher = useFetcher<ActionResponse>();
  const testFetcher = useFetcher<ActionResponse>();
  const [settings, setSettings] = useState<Settings>(data.settings ?? DEFAULT_SETTINGS);
  const [templateType, setTemplateType] = useState<"issued" | "expiry" | "reversed">("issued");
  const [testType, setTestType] = useState<"issued" | "expiring" | "reversed">("issued");
  const [testRecipient, setTestRecipient] = useState("");
  const [previewSubmissionId, setPreviewSubmissionId] = useState("");

  useEffect(() => {
    if (fetcher.data?.settings) setSettings(fetcher.data.settings);
  }, [fetcher.data]);

  useEffect(() => {
    setPreviewSubmissionId(window.crypto.randomUUID());
  }, [testFetcher.data]);

  const update = <K extends keyof Settings>(key: K, value: Settings[K]) => {
    setSettings((current) => ({
      ...current,
      [key]: value,
      ...(key === "issuedEmailMode" && value !== "CREDITFLOW_CUSTOM"
        ? { expiryReminderEnabled: false }
        : {}),
    }));
  };

  const preview = useMemo(() => {
    const values = {
      shop_name: "Your Store",
      customer_first_name: "Alex",
      credit_amount: "₹250.00",
      remaining_amount: "₹180.00",
      expiry_date: "30 November 2026",
      reward_reason: "your example order #1001",
      reversed_amount: "₹50.00",
      refund_reference: "#1001",
    };
    const subject = templateType === "issued" ? settings.issuedSubject
      : templateType === "expiry" ? settings.expirySubject : settings.reversalSubject;
    const headline = templateType === "issued" ? settings.issuedHeadline
      : templateType === "expiry" ? settings.expiryHeadline : settings.reversalHeadline;
    const message = templateType === "issued" ? settings.issuedMessage
      : templateType === "expiry" ? settings.expiryMessage : settings.reversalMessage;
    const cta = templateType === "issued" ? settings.issuedCtaLabel
      : templateType === "expiry" ? settings.expiryCtaLabel : settings.reversalCtaLabel;
    return {
      subject: replacePreviewTokens(subject, values),
      headline: replacePreviewTokens(headline, values),
      message: replacePreviewTokens(message, values),
      cta,
    };
  }, [settings, templateType]);

  const saving = fetcher.state !== "idle";
  const error = fetcher.data?.error ?? null;
  const success = fetcher.data?.message ?? null;
  const days = [7, 3, 1];

  return (
    <s-page heading="Customer emails">
      <div className="cfe-page">
        <style>{".cfe-page{display:grid;gap:14px;padding:4px 0 28px;color:#202a26}.cfe-topline{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}.cfe-muted{margin:0;color:#68766e;font-size:12px;line-height:1.5}.cfe-plan{font-size:12px;color:#68766e}.cfe-plan a{font-weight:650}.cfe-statusline{display:flex;gap:8px;align-items:center;flex-wrap:wrap;font-size:11px;color:#67766c}.cfe-dot{width:7px;height:7px;border-radius:50%;display:inline-block;background:#c18a42}.cfe-dot--ok{background:#36845b}.cfe-layout{display:grid;grid-template-columns:minmax(0,1.1fr) minmax(290px,.9fr);gap:14px;align-items:start}.cfe-panel{background:#fff;border:1px solid #e1e8e3;border-radius:12px;padding:15px;display:grid;gap:13px;min-width:0}.cfe-panel h2{font-size:14px;margin:0}.cfe-panel h3{font-size:12px;margin:0;color:#48584e}.cfe-row{display:flex;gap:10px;align-items:center;flex-wrap:wrap}.cfe-row--between{justify-content:space-between}.cfe-fields{display:grid;grid-template-columns:1fr 1fr;gap:10px}.cfe-field{display:grid;gap:5px;min-width:0}.cfe-field-label{font-size:11px;font-weight:650;color:#405047}.cfe-field input,.cfe-field textarea,.cfe-select{width:100%;box-sizing:border-box;border:1px solid #d9e1db;border-radius:7px;background:#fff;padding:8px 9px;font:inherit;font-size:12px;color:#202a26}.cfe-field textarea{resize:vertical;line-height:1.45;min-height:66px}.cfe-hint{font-size:10px;color:#7b887f;line-height:1.4}.cfe-mode-select{max-width:100%;min-width:250px;border:1px solid #d9e1db;border-radius:8px;padding:9px 10px;font-size:12px;background:#fff;color:#202a26}.cfe-divider{height:1px;background:#edf1ed}.cfe-tabs{display:flex;gap:5px;flex-wrap:wrap}.cfe-tab{border:1px solid #dce5de;background:#fff;color:#58665d;border-radius:7px;padding:7px 9px;font-size:11px;font-weight:650;cursor:pointer}.cfe-tab[aria-pressed=true]{background:#eaf2ed;color:#214b37;border-color:#bdd3c4}.cfe-colour{width:38px;height:32px;padding:2px;border:1px solid #d7dfda;border-radius:7px;background:#fff}.cfe-save{border:0;border-radius:8px;background:#193c31;color:white;font-weight:700;padding:10px 15px;font-size:12px;cursor:pointer}.cfe-save:disabled{opacity:.55;cursor:wait}.cfe-alert{border-radius:8px;padding:9px 11px;font-size:11px;line-height:1.5}.cfe-alert--error{background:#fff0ee;color:#933d32}.cfe-alert--success{background:#eaf5ed;color:#27623f}.cfe-preview{background:#f5f8f5;border:1px solid #e1e8e3;border-radius:12px;padding:13px;display:grid;gap:10px}.cfe-preview-meta{font-size:10px;color:#6f7c73;overflow-wrap:anywhere}.cfe-mail{background:#fff;border:1px solid #e8ede9;border-radius:9px;overflow:hidden}.cfe-mail-head{padding:23px 17px;text-align:center;border-top:4px solid #176B5B}.cfe-mail-brand{font-size:10px;letter-spacing:1px;text-transform:uppercase;color:#75827b;font-weight:700;margin-bottom:12px}.cfe-mail-title{font-size:19px;line-height:1.2;font-weight:750;margin:0 0 10px;color:#202a26}.cfe-mail-copy{font-size:11px;line-height:1.6;color:#65736b;margin:0 0 15px;white-space:pre-wrap}.cfe-mail-button{display:inline-block;border-radius:7px;padding:9px 13px;color:#fff;font-size:10px;font-weight:700}.cfe-mail-foot{background:#f8faf8;text-align:center;padding:11px;color:#7b8780;font-size:9px;line-height:1.5}.cfe-note{font-size:10px;color:#78847c;line-height:1.5}.cfe-days{display:flex;gap:12px;flex-wrap:wrap}.cfe-days label{display:flex;gap:5px;align-items:center;font-size:11px;color:#526158}.cfe-test{display:grid;grid-template-columns:minmax(200px,1fr) minmax(170px,.75fr) auto;gap:9px;align-items:end}.cfe-test .cfe-field{min-width:0}.cfe-footer{display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap}.cfe-brand-grid{display:grid;grid-template-columns:1fr 1fr;gap:10px}@media(max-width:850px){.cfe-layout{grid-template-columns:1fr}.cfe-preview{order:2}}@media(max-width:600px){.cfe-fields,.cfe-brand-grid,.cfe-test{grid-template-columns:1fr}.cfe-mode-select{width:100%;min-width:0}}"} </style>

        <div className="cfe-topline">
          <p className="cfe-muted">Set the customer email style and content in one place.</p>
          <div className="cfe-statusline">
            <span><i className={"cfe-dot" + (data.emailProviderConfigured ? " cfe-dot--ok" : "")} /> Resend credentials {data.emailProviderConfigured ? "found" : "missing"}</span>
            <span>·</span>
            <span><i className={"cfe-dot" + (data.emailTrackingConfigured ? " cfe-dot--ok" : "")} /> Delivery tracking {data.emailTrackingConfigured ? "ready" : "not set up"}</span>
          </div>
        </div>

        {!data.customEmailEntitled ? (
          <div className="cfe-plan">Branded emails and expiry reminders are included with Professional and Business. <a href={data.billingUrl} target="_top" rel="noreferrer">View plans</a>.</div>
        ) : null}

        {error ? <div className="cfe-alert cfe-alert--error">{error}</div> : null}
        {success ? <div className="cfe-alert cfe-alert--success">{success}</div> : null}

        <fetcher.Form method="post">
          <div className="cfe-layout">
            <section className="cfe-panel">
              <div>
                <h2>Notifications</h2>
                <p className="cfe-muted">Choose how customers receive store-credit updates.</p>
              </div>

              <label className="cfe-field">
                <span className="cfe-field-label">Email mode</span>
                <select
                  className="cfe-mode-select"
                  name="issuedEmailMode"
                  value={settings.issuedEmailMode}
                  onChange={(event) => update("issuedEmailMode", event.currentTarget.value as Settings["issuedEmailMode"])}
                >
                  <option value="SHOPIFY_NATIVE">Shopify sends the standard credit email</option>
                  <option value="CREDITFLOW_CUSTOM" disabled={!data.customEmailEntitled}>Pikmora Perks branded emails</option>
                  <option value="DISABLED">Turn off customer emails</option>
                </select>
              </label>

              <div className="cfe-divider" />
              <div className="cfe-row cfe-row--between">
                <h3>Brand details</h3>
                <span className="cfe-hint">Optional</span>
              </div>
              <div className="cfe-brand-grid">
                <Field label="Sender name" name="senderName" value={settings.senderName} onChange={(v) => update("senderName", v)} maxLength={100} />
                <Field label="Reply-to email" name="replyToEmail" value={settings.replyToEmail} onChange={(v) => update("replyToEmail", v)} maxLength={254} />
                <Field label="Logo URL" name="logoUrl" value={settings.logoUrl} onChange={(v) => update("logoUrl", v)} maxLength={2048} hint="HTTPS image URL" />
                <label className="cfe-field">
                  <span className="cfe-field-label">Brand colour</span>
                  <span className="cfe-row">
                    <input className="cfe-colour" type="color" name="accentColor" value={settings.accentColor} onChange={(event) => update("accentColor", event.currentTarget.value)} />
                    <span className="cfe-hint">{settings.accentColor}</span>
                  </span>
                </label>
              </div>

              <div className="cfe-divider" />
              <div className="cfe-row cfe-row--between">
                <h3>Email content</h3>
                <span className="cfe-hint">Choose a message to edit</span>
              </div>
              <div className="cfe-tabs" role="group" aria-label="Choose email template">
                <button type="button" className="cfe-tab" aria-pressed={templateType === "issued"} onClick={() => setTemplateType("issued")}>Credit issued</button>
                <button type="button" className="cfe-tab" aria-pressed={templateType === "expiry"} onClick={() => setTemplateType("expiry")}>Expiry reminder</button>
                <button type="button" className="cfe-tab" aria-pressed={templateType === "reversed"} onClick={() => setTemplateType("reversed")}>Refund adjustment</button>
              </div>

              {templateType !== "issued" ? (
                <>
                  <input type="hidden" name="issuedSubject" value={settings.issuedSubject} />
                  <input type="hidden" name="issuedHeadline" value={settings.issuedHeadline} />
                  <input type="hidden" name="issuedMessage" value={settings.issuedMessage} />
                  <input type="hidden" name="issuedCtaLabel" value={settings.issuedCtaLabel} />
                </>
              ) : (
                <>
                  <Field label="Email subject" name="issuedSubject" value={settings.issuedSubject} onChange={(v) => update("issuedSubject", v)} maxLength={180} />
                  <Field label="Headline" name="issuedHeadline" value={settings.issuedHeadline} onChange={(v) => update("issuedHeadline", v)} maxLength={120} />
                  <MessageField label="Message" name="issuedMessage" value={settings.issuedMessage} onChange={(v) => update("issuedMessage", v)} maxLength={500} hint="Available tokens: {{ shop_name }}, {{ customer_first_name }}, {{ credit_amount }}" />
                  <Field label="Button text" name="issuedCtaLabel" value={settings.issuedCtaLabel} onChange={(v) => update("issuedCtaLabel", v)} maxLength={40} />
                </>
              )}

              {templateType !== "expiry" ? (
                <>
                  <input type="hidden" name="expirySubject" value={settings.expirySubject} />
                  <input type="hidden" name="expiryHeadline" value={settings.expiryHeadline} />
                  <input type="hidden" name="expiryMessage" value={settings.expiryMessage} />
                  <input type="hidden" name="expiryCtaLabel" value={settings.expiryCtaLabel} />
                </>
              ) : (
                <>
                  <Field label="Email subject" name="expirySubject" value={settings.expirySubject} onChange={(v) => update("expirySubject", v)} maxLength={180} />
                  <Field label="Headline" name="expiryHeadline" value={settings.expiryHeadline} onChange={(v) => update("expiryHeadline", v)} maxLength={120} />
                  <MessageField label="Message" name="expiryMessage" value={settings.expiryMessage} onChange={(v) => update("expiryMessage", v)} maxLength={500} hint="Available tokens: {{ shop_name }}, {{ customer_first_name }}, {{ remaining_amount }}, {{ expiry_date }}" />
                  <Field label="Button text" name="expiryCtaLabel" value={settings.expiryCtaLabel} onChange={(v) => update("expiryCtaLabel", v)} maxLength={40} />
                </>
              )}

              {templateType !== "reversed" ? (
                <>
                  <input type="hidden" name="reversalSubject" value={settings.reversalSubject} />
                  <input type="hidden" name="reversalHeadline" value={settings.reversalHeadline} />
                  <input type="hidden" name="reversalMessage" value={settings.reversalMessage} />
                  <input type="hidden" name="reversalCtaLabel" value={settings.reversalCtaLabel} />
                </>
              ) : (
                <>
                  <p className="cfe-note">Sent only after Shopify confirms the reward-credit adjustment.</p>
                  <Field label="Email subject" name="reversalSubject" value={settings.reversalSubject} onChange={(v) => update("reversalSubject", v)} maxLength={180} />
                  <Field label="Headline" name="reversalHeadline" value={settings.reversalHeadline} onChange={(v) => update("reversalHeadline", v)} maxLength={120} />
                  <MessageField label="Message" name="reversalMessage" value={settings.reversalMessage} onChange={(v) => update("reversalMessage", v)} maxLength={500} hint="Available tokens: {{ shop_name }}, {{ customer_first_name }}, {{ reversed_amount }}, {{ refund_reference }}" />
                  <Field label="Button text" name="reversalCtaLabel" value={settings.reversalCtaLabel} onChange={(v) => update("reversalCtaLabel", v)} maxLength={40} />
                </>
              )}

              <Field label="Email footer note" name="footerText" value={settings.footerText} onChange={(v) => update("footerText", v)} maxLength={240} />
              <div className="cfe-divider" />
              <div className="cfe-row cfe-row--between">
                <div>
                  <h3>Expiry reminders</h3>
                  <p className="cfe-note">Only sent when Shopify confirms there is credit remaining.</p>
                </div>
                <label className="cfe-row" style={{fontSize:11}}>
                  <input
                    type="checkbox"
                    name="expiryReminderEnabled"
                    value="true"
                    disabled={!data.customEmailEntitled || settings.issuedEmailMode !== "CREDITFLOW_CUSTOM"}
                    checked={settings.expiryReminderEnabled}
                    onChange={(event) => update("expiryReminderEnabled", event.currentTarget.checked)}
                  />
                  Enable
                </label>
              </div>
              <div className="cfe-days">
                {days.map((day) => (
                  <label key={day}>
                    <input
                      type="checkbox"
                      name="expiryReminderDays"
                      value={String(day)}
                      disabled={!data.customEmailEntitled || settings.issuedEmailMode !== "CREDITFLOW_CUSTOM" || !settings.expiryReminderEnabled}
                      checked={settings.expiryReminderDays.includes(day)}
                      onChange={(event) => {
                        const next = event.currentTarget.checked
                          ? [...settings.expiryReminderDays, day]
                          : settings.expiryReminderDays.filter((item) => item !== day);
                        update("expiryReminderDays", next.sort((a, b) => b - a));
                      }}
                    />
                    {day} days before
                  </label>
                ))}
              </div>

              <div className="cfe-footer">
                <span className="cfe-note">Shopify remains the source of truth for credit balances.</span>
                <button className="cfe-save" type="submit" disabled={saving}>{saving ? "Saving…" : "Save email settings"}</button>
              </div>
            </section>

            <aside className="cfe-panel">
              <div className="cfe-row cfe-row--between">
                <h2>Preview</h2>
                <span className="cfe-hint">Sample customer</span>
              </div>
              <div className="cfe-preview">
                <div className="cfe-preview-meta">Subject: {preview.subject}</div>
                <div className="cfe-mail">
                  <div className="cfe-mail-head" style={{borderTopColor:settings.accentColor}}>
                    {settings.logoUrl && /^https:\/\//i.test(settings.logoUrl) ? <img src={settings.logoUrl} alt="Store logo" style={{maxWidth:120,maxHeight:40,objectFit:"contain",margin:"0 auto 12px",display:"block"}} /> : null}
                    <div className="cfe-mail-brand">{settings.senderName || "Your Store"}</div>
                    <h3 className="cfe-mail-title">{preview.headline || "Your store credit"}</h3>
                    <p className="cfe-mail-copy">{replacePreviewTokens(preview.message, {shop_name:"Your Store",customer_first_name:"Alex",credit_amount:"₹250.00",remaining_amount:"₹180.00",expiry_date:"30 November 2026",reversed_amount:"₹50.00",refund_reference:"#1001"})}</p>
                    <span className="cfe-mail-button" style={{background:settings.accentColor}}>{preview.cta || "Shop now"}</span>
                  </div>
                  <div className="cfe-mail-foot">{settings.footerText || "You received this email because your store credit account was updated."}<br />Store credit is managed securely by Shopify.</div>
                </div>
                <p className="cfe-note">Preview uses sample values. Actual amounts and dates come from Shopify.</p>
              </div>

              <div className="cfe-divider" />
              <div>
                <h2>Send a test email</h2>
                <p className="cfe-muted">Send a sample to your own inbox. No customer or credit balance is affected.</p>
              </div>
              <testFetcher.Form method="post" action="/api/email-preview" className="cfe-test">
                <input type="hidden" name="submissionId" value={previewSubmissionId} />
                <label className="cfe-field">
                  <span className="cfe-field-label">Send to</span>
                  <input type="email" name="recipient" value={testRecipient} maxLength={254} required onChange={(event) => setTestRecipient(event.currentTarget.value)} placeholder="you@example.com" />
                </label>
                <label className="cfe-field">
                  <span className="cfe-field-label">Email type</span>
                  <select className="cfe-select" name="type" value={testType} onChange={(event) => setTestType(event.currentTarget.value as "issued" | "expiring" | "reversed")}>
                    <option value="issued">Credit issued</option>
                    <option value="expiring">Expiry reminder</option>
                    <option value="reversed">Refund adjustment</option>
                  </select>
                </label>
                <button className="cfe-save" type="submit" disabled={!data.emailProviderConfigured || !data.customEmailEntitled || !previewSubmissionId || testFetcher.state !== "idle" || saving}>
                  {testFetcher.state !== "idle" ? "Sending…" : "Send test"}
                </button>
              </testFetcher.Form>
              {!data.emailProviderConfigured ? <p className="cfe-note">Test sending is unavailable until the email provider is configured.</p> : null}
              {!data.customEmailEntitled ? <p className="cfe-note">Test branded emails on Professional or Business. <a href={data.billingUrl} target="_top" rel="noreferrer">View plans</a>.</p> : null}
              {testFetcher.data?.error ? <div className="cfe-alert cfe-alert--error" role="alert">{testFetcher.data.error}</div> : null}
              {testFetcher.data?.message ? <div className="cfe-alert cfe-alert--success" role="status">{testFetcher.data.message}</div> : null}
              <p className="cfe-note">Resend accepting a request does not guarantee inbox delivery; the sending domain must be verified.</p>
            </aside>
          </div>
        </fetcher.Form>
      </div>
    </s-page>
  );
}
export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);

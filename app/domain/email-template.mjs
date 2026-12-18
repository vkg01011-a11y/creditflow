export const DEFAULT_ISSUED_MESSAGE = "We've added {{ credit_amount }} to your store credit balance as a reward for {{ reward_reason }}. Enjoy it on your next order.";
export const LEGACY_DEFAULT_ISSUED_MESSAGE = "Thank you for shopping with {{ shop_name }}. We've added {{ credit_amount }} to your store credit account.";
export const PREVIOUS_DEFAULT_ISSUED_MESSAGE = "Thank you for shopping with {{ shop_name }}. We've added {{ credit_amount }} to your store credit account as a reward for {{ reward_reason }}.";
export const PLATFORM_DEFAULT_ISSUED_MESSAGE = "We've added {{ credit_amount }} to your Shopify Store Credit as a reward for {{ reward_reason }}. Your reward is ready to use at checkout. Browse the store, find something you love, and redeem your credit on your next order.";
export const PLATFORM_DEFAULT_REVERSAL_MESSAGE = "We adjusted {{ reversed_amount }} from your Shopify Store Credit after refund {{ refund_reference }}. Any remaining Store Credit is still available in Shopify.";

const DEFAULTS = {
  issuedSubject: "Your {{ credit_amount }} reward is ready",
  issuedHeadline: "A little extra for your next order",
  issuedMessage: DEFAULT_ISSUED_MESSAGE,
  issuedCtaLabel: "Shop with your credit",
  expirySubject: "Your store credit is about to expire",
  expiryHeadline: "A little reminder before it expires",
  expiryMessage: "You still have {{ remaining_amount }} in store credit. Use it before {{ expiry_date }}.",
  expiryCtaLabel: "Use my credit",
  reversalSubject: "Your store credit was adjusted after a refund",
  reversalHeadline: "Your reward credit was adjusted",
  reversalMessage: "We adjusted {{ reversed_amount }} from your store credit after refund {{ refund_reference }}. Any remaining credit is still available to use.",
  reversalCtaLabel: "Continue shopping",
  accentColor: "#5B21B6",
};

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[character]);
}

function safeHttpsUrl(value) {
  try {
    const url = new URL(String(value ?? ""));
    return url.protocol === "https:" ? url.toString() : "";
  } catch {
    return "";
  }
}

function interpolateText(template, values) {
  return String(template ?? "").replace(
    /\{\{\s*([a-z_]+)\s*\}\}/gi,
    (_match, key) => String(values[key] ?? ""),
  );
}

function interpolateHtml(template, values) {
  // Merchant-authored template markup is plain text, never trusted HTML.
  // Escape the entire template before inserting escaped placeholder values.
  return escapeHtml(template ?? "").replace(
    /\{\{\s*([a-z_]+)\s*\}\}/gi,
    (_match, key) => escapeHtml(values[key] ?? ""),
  );
}

function normalizeColor(value) {
  return /^#[0-9a-f]{6}$/i.test(String(value ?? ""))
    ? String(value)
    : DEFAULTS.accentColor;
}

function contrastTextColor(background) {
  const channels = background.slice(1).match(/.{2}/g)?.map((part) => parseInt(part, 16) / 255) ?? [0, 0, 0];
  const luminance = channels.map((value) =>
    value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4,
  ).reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index], 0);
  const whiteContrast = 1.05 / (luminance + 0.05);
  const darkContrast = (luminance + 0.05) / 0.05;
  return whiteContrast >= darkContrast ? "#ffffff" : "#24133f";
}

export function renderCreditEmail({ type, settings = {}, data = {} }) {
  if (type !== "issued" && type !== "expiring" && type !== "reversed") {
    throw new Error("Unsupported credit email type.");
  }

  const issued = type === "issued";
  const prefix = type === "issued" ? "issued" : type === "expiring" ? "expiry" : "reversal";
  const configuredSubject = settings[prefix + "Subject"];
  const configuredHeadline = settings[prefix + "Headline"];
  const configuredCtaLabel = settings[prefix + "CtaLabel"];
  const subjectTemplate = issued && [
    "A little something for your next order",
    "Your {{ credit_amount }} store credit is ready to use",
  ].includes(configuredSubject)
    ? DEFAULTS.issuedSubject
    : configuredSubject || DEFAULTS[prefix + "Subject"];
  const headlineTemplate = issued && configuredHeadline === "You've got store credit!"
    ? DEFAULTS.issuedHeadline
    : configuredHeadline || DEFAULTS[prefix + "Headline"];
  const configuredMessage = settings[prefix + "Message"];
  const messageTemplate =
    (issued && [
      LEGACY_DEFAULT_ISSUED_MESSAGE,
      PREVIOUS_DEFAULT_ISSUED_MESSAGE,
      PLATFORM_DEFAULT_ISSUED_MESSAGE,
    ].includes(configuredMessage)) ||
    (type === "reversed" && configuredMessage === PLATFORM_DEFAULT_REVERSAL_MESSAGE)
      ? DEFAULTS[prefix + "Message"]
      : configuredMessage || DEFAULTS[prefix + "Message"];
  const ctaLabel = issued && [
    "Shop now",
    "Shop & use my credit",
  ].includes(configuredCtaLabel)
    ? DEFAULTS.issuedCtaLabel
    : configuredCtaLabel || DEFAULTS[prefix + "CtaLabel"];

  const values = {
    shop_name: data.shopName ?? "",
    customer_first_name: data.customerFirstName ?? "",
    credit_amount: data.creditAmount ?? "",
    store_credit_balance: data.storeCreditBalance ?? "",
    remaining_amount: data.remainingAmount ?? "",
    expiry_date: data.expiryDate ?? "",
    reward_reason: data.rewardReason ?? "your qualifying order",
    reversed_amount: data.reversedAmount ?? "",
    refund_reference: data.refundReference ?? "",
  };

  const subject = interpolateText(subjectTemplate, values)
    .replace(/[\r\n]+/g, " ")
    .slice(0, 180);
  const headlineText = interpolateText(headlineTemplate, values);
  const messageText = interpolateText(messageTemplate, values);
  const headline = interpolateHtml(headlineTemplate, values);
  const message = interpolateHtml(messageTemplate, values);
  const color = normalizeColor(settings.accentColor);
  const buttonTextColor = contrastTextColor(color);
  const shopName = escapeHtml(data.shopName ?? "Our store");
  const logoUrl = safeHttpsUrl(settings.logoUrl);
  const ctaUrl = safeHttpsUrl(data.shopUrl);
  const button = ctaUrl
    ? '<a href="' + escapeHtml(ctaUrl) + '" style="display:inline-block;background:' + color + ';color:' + buttonTextColor + ';text-decoration:none;padding:14px 24px;border-radius:8px;font-size:15px;font-weight:700;">' + escapeHtml(ctaLabel) + '</a>'
    : "";
  const logo = logoUrl
    ? '<img src="' + escapeHtml(logoUrl) + '" alt="' + shopName + '" style="max-width:160px;max-height:54px;object-fit:contain;display:block;margin:0 auto 22px;">'
    : "";
  const firstName = data.customerFirstName
    ? "Hi " + escapeHtml(data.customerFirstName) + ","
    : "Hello,";
  const issueSummary = issued
    ? [
        '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:430px;margin:0 auto 18px;background:#faf9fd;border:1px solid #ece7f5;border-radius:10px;">',
        '<tr><td style="padding:13px 16px 10px;text-align:left;border-bottom:1px solid #ebe7f1;">',
        '<div style="font-size:10px;letter-spacing:1px;text-transform:uppercase;color:#7a6b98;font-weight:700;margin-bottom:4px;">Reward added</div>',
        '<div style="font-size:24px;line-height:1.2;font-weight:700;color:#24133f;">' + escapeHtml(data.creditAmount ?? "") + '</div>',
        '</td></tr>',
        '<tr><td style="padding:9px 16px;text-align:left;border-bottom:1px solid #ebe7f1;">',
        '<div style="font-size:11px;color:#72677f;margin-bottom:3px;">Current store credit balance</div>',
        '<div style="font-size:17px;line-height:1.25;font-weight:700;color:#24133f;">' + escapeHtml(data.storeCreditBalance || "View your account") + '</div>',
        '</td></tr>',
        '<tr><td style="padding:9px 16px 12px;text-align:left;">',
        '<div style="font-size:11px;color:#72677f;margin-bottom:3px;">Valid until</div>',
        '<div style="font-size:13px;line-height:1.4;font-weight:700;color:#24133f;">' + escapeHtml(data.expiryDate || "No expiry date") + '</div>',
        '</td></tr></table>',
      ].join("")
    : "";
  const footerText = settings.footerText ||
    "You’re receiving this email because a reward was added to your account.";
  const footer = escapeHtml(footerText);

  const html = [
    '<!doctype html>',
    '<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="x-apple-disable-message-reformatting"><title>',
    escapeHtml(subject),
    '</title></head>',
    '<body style="margin:0;padding:0;background:#f4f6f5;font-family:Arial,Helvetica,sans-serif;color:#1d2925;">',
    '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f4f6f5;padding:32px 12px;"><tr><td align="center">',
    '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:580px;background:#ffffff;border-radius:16px;overflow:hidden;">',
    '<tr><td style="padding:36px 34px 32px;text-align:center;border-top:5px solid ' + color + ';">',
    logo,
    '<div style="font-size:12px;letter-spacing:1.6px;text-transform:uppercase;color:#718078;font-weight:700;margin-bottom:18px;">' + shopName + '</div>',
    '<div style="font-size:28px;line-height:1.2;font-weight:700;letter-spacing:-.5px;margin:0 0 18px;">' + headline + '</div>',
    '<div style="font-size:15px;line-height:1.7;color:#596760;margin:0 0 12px;">' + firstName + '</div>',
    '<div style="font-size:15px;line-height:1.7;color:#596760;margin:0 auto 26px;max-width:440px;">' + message.replace(/\r?\n/g, "<br>") + '</div>',
    issueSummary,
    button,
    '</td></tr>',
    '<tr><td style="background:#f9fbfa;padding:14px 22px;text-align:center;color:#7a8780;font-size:10px;line-height:1.5;">' + footer + '</td></tr>',
    '</table></td></tr></table></body></html>',
  ].join("");

  const text = [
    data.shopName ?? "Our store",
    "",
    headlineText,
    "",
    data.customerFirstName ? "Hi " + data.customerFirstName + "," : "Hello,",
    messageText,
    "",
    ...(issued ? [
      "Reward added: " + String(data.creditAmount ?? ""),
      "Current store credit balance: " + String(data.storeCreditBalance || "View your account"),
      "Valid until: " + String(data.expiryDate || "No expiry date"),
      "",
    ] : []),
    ctaUrl ? ctaLabel + ": " + ctaUrl : "",
    "",
    footerText,
  ].filter(Boolean).join("\n");

  return { subject, html, text };
}

export { DEFAULTS };

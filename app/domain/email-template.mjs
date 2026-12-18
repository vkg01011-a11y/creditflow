export const DEFAULT_ISSUED_MESSAGE = "We've added {{ credit_amount }} to your Shopify Store Credit as a reward for {{ reward_reason }}. Your reward is ready to use at checkout. Browse the store, find something you love, and redeem your credit on your next order.";
export const LEGACY_DEFAULT_ISSUED_MESSAGE = "Thank you for shopping with {{ shop_name }}. We've added {{ credit_amount }} to your store credit account.";
export const PREVIOUS_DEFAULT_ISSUED_MESSAGE = "Thank you for shopping with {{ shop_name }}. We've added {{ credit_amount }} to your store credit account as a reward for {{ reward_reason }}.";

const DEFAULTS = {
  issuedSubject: "Your {{ credit_amount }} store credit is ready to use",
  issuedHeadline: "A little extra for your next order",
  issuedMessage: DEFAULT_ISSUED_MESSAGE,
  issuedCtaLabel: "Shop & use my credit",
  expirySubject: "Your store credit is about to expire",
  expiryHeadline: "A little reminder before it expires",
  expiryMessage: "You still have {{ remaining_amount }} in store credit. Use it before {{ expiry_date }}.",
  expiryCtaLabel: "Use my credit",
  reversalSubject: "Your store credit was adjusted after a refund",
  reversalHeadline: "Your reward credit was adjusted",
  reversalMessage: "We adjusted {{ reversed_amount }} from your Shopify Store Credit after refund {{ refund_reference }}. Any remaining Store Credit is still available in Shopify.",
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
  const subjectTemplate = settings[prefix + "Subject"]
    || DEFAULTS[prefix + "Subject"];
  const headlineTemplate = settings[prefix + "Headline"]
    || DEFAULTS[prefix + "Headline"];
  const configuredMessage = settings[prefix + "Message"];
  const messageTemplate = issued &&
    (configuredMessage === LEGACY_DEFAULT_ISSUED_MESSAGE ||
     configuredMessage === PREVIOUS_DEFAULT_ISSUED_MESSAGE)
    ? DEFAULT_ISSUED_MESSAGE
    : configuredMessage || DEFAULTS[prefix + "Message"];
  const ctaLabel = settings[prefix + "CtaLabel"]
    || DEFAULTS[prefix + "CtaLabel"];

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
        '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:430px;margin:0 auto 24px;background:#faf8ff;border:1px solid #e9e1f8;border-radius:12px;">',
        '<tr><td style="padding:17px 18px 13px;text-align:left;border-bottom:1px solid #ebe5f5;">',
        '<div style="font-size:10px;letter-spacing:1.2px;text-transform:uppercase;color:#7a6b98;font-weight:700;margin-bottom:6px;">Store credit added</div>',
        '<div style="font-size:26px;line-height:1.2;font-weight:700;color:#24133f;">' + escapeHtml(data.creditAmount ?? "") + '</div>',
        '</td></tr>',
        '<tr><td style="padding:13px 18px;text-align:left;border-bottom:1px solid #ebe5f5;">',
        '<div style="font-size:12px;color:#72677f;margin-bottom:4px;">Your updated Shopify Store Credit balance</div>',
        '<div style="font-size:19px;line-height:1.3;font-weight:700;color:#24133f;">' + escapeHtml(data.storeCreditBalance || "View your Shopify account") + '</div>',
        '</td></tr>',
        '<tr><td style="padding:13px 18px 16px;text-align:left;">',
        '<div style="font-size:12px;color:#72677f;margin-bottom:4px;">Use this reward by</div>',
        '<div style="font-size:14px;line-height:1.5;font-weight:700;color:#24133f;">' + escapeHtml(data.expiryDate || "No expiry date") + '</div>',
        '</td></tr></table>',
        '<div style="max-width:430px;margin:0 auto 22px;font-size:13px;line-height:1.65;color:#6b6175;">Your credit is ready for your next checkout. Find something you love and put your reward towards it before it expires.</div>',
      ].join("")
    : "";
  const footerText = settings.footerText ||
    ["You received this transactional email because", data.shopName ?? "this store", "updated your Shopify Store Credit."].join(" ");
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
    '<tr><td style="background:#f9fbfa;padding:20px 28px;text-align:center;color:#7a8780;font-size:11px;line-height:1.6;">' + footer + '<br><span>Store credit is managed securely by Shopify.</span><br><span style="color:#6d28d9;font-weight:700;">Pikmora Perks</span><span> · Rewards. Retention. Repeat.</span></td></tr>',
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
      "Your updated Shopify Store Credit balance: " + String(data.storeCreditBalance || "View your Shopify account"),
      "Use this reward by: " + String(data.expiryDate || "No expiry date"),
      "Your credit is ready for your next checkout. Find something you love and put your reward towards it before it expires.",
      "",
    ] : []),
    ctaUrl ? ctaLabel + ": " + ctaUrl : "",
    "",
    footerText,
  ].filter(Boolean).join("\n");

  return { subject, html, text };
}

export { DEFAULTS };

import { createHash } from "node:crypto";
import { domainToASCII } from "node:url";

export type ResendDnsRecord = {
  record: string;
  type: string;
  name: string;
  value: string;
  status: string;
  ttl: string;
  priority: string;
};

export type ResendSendingDomain = {
  id: string;
  name: string;
  status: string;
  records: ResendDnsRecord[];
};

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function unwrapData(payload: unknown): JsonRecord {
  if (!isRecord(payload)) return {};
  return isRecord(payload.data) ? payload.data : payload;
}

export function normalizeSendingDomain(value: unknown): string {
  if (typeof value !== "string") throw new Error("Enter a valid sending domain.");
  const raw = value.trim().toLowerCase();
  if (!raw || raw.length > 253 || /[/:@?#\s]/.test(raw) || raw.includes("..")) {
    throw new Error("Enter a domain only, such as mail.yourstore.com. Do not include https:// or an email address.");
  }
  const ascii = domainToASCII(raw.replace(/\.$/, ""));
  if (
    !ascii ||
    ascii.length > 253 ||
    !/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(ascii) ||
    /^\d{1,3}(?:\.\d{1,3}){3}$/.test(ascii)
  ) {
    throw new Error("Enter a valid public domain name, such as mail.yourstore.com.");
  }
  return ascii;
}

export function normalizeSenderLocalPart(value: unknown): string {
  if (typeof value !== "string") throw new Error("Enter a sender address name.");
  const localPart = value.trim().toLowerCase();
  if (
    localPart.length < 1 ||
    localPart.length > 64 ||
    !/^[a-z0-9](?:[a-z0-9._+-]*[a-z0-9])?$/.test(localPart) ||
    localPart.includes("..")
  ) {
    throw new Error("Use 1–64 letters, numbers, dots, underscores, plus signs or hyphens for the sender address.");
  }
  return localPart;
}

export function buildSenderEmail(localPart: unknown, domain: unknown): string {
  return normalizeSenderLocalPart(String(localPart ?? "")) + "@" +
    normalizeSendingDomain(domain);
}

function normalizeRecords(value: unknown): ResendDnsRecord[] {
  if (!Array.isArray(value)) return [];
  return value.filter(isRecord).map((record) => ({
    record: String(record.record ?? record.name ?? record.type ?? "DNS"),
    type: String(record.type ?? ""),
    name: String(record.name ?? ""),
    value: String(record.value ?? ""),
    status: String(record.status ?? ""),
    ttl: record.ttl === undefined || record.ttl === null ? "" : String(record.ttl),
    priority: record.priority === undefined || record.priority === null ? "" : String(record.priority),
  }));
}

function normalizeDomain(payload: unknown): ResendSendingDomain {
  const data = unwrapData(payload);
  const id = typeof data.id === "string" ? data.id : "";
  const name = typeof data.name === "string" ? data.name : "";
  if (!id || !name) {
    throw new Error("The email provider returned an incomplete domain response.");
  }
  return {
    id,
    name: normalizeSendingDomain(name),
    status: typeof data.status === "string" ? data.status.toLowerCase() : "pending",
    records: normalizeRecords(data.records),
  };
}

async function resendRequest(path: string, method: "GET" | "POST" | "DELETE", body?: JsonRecord): Promise<unknown> {
  const apiKey = process.env.RESEND_DOMAIN_MANAGEMENT_API_KEY?.trim();
  if (!apiKey) throw new Error("Custom domain setup is unavailable because the email provider is not configured.");

  let response: Response;
  try {
    response = await fetch("https://api.resend.com" + path, {
      method,
      headers: {
        Authorization: "Bearer " + apiKey,
        "Content-Type": "application/json",
        "User-Agent": "PikmoraPerks/1.0",
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(12000),
    });
  } catch {
    throw new Error("Could not reach the email provider. Please try again.");
  }

  const payload: unknown = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (response.status === 401 || response.status === 403) {
      throw new Error("Pikmora's Resend API key needs domain-management permissions. Please contact support.");
    }
    if (response.status === 409) {
      throw new Error("This domain is already registered with the connected email provider. Please contact support.");
    }
    const data = unwrapData(payload);
    const providerMessage = typeof data.message === "string" ? data.message : "";
    const safeMessage = providerMessage
      .replace(/re_[A-Za-z0-9_-]{12,}/g, "[redacted]")
      .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[email]")
      .slice(0, 180);
    throw new Error(safeMessage || "The email provider could not process this domain request.");
  }
  return payload;
}

export async function createResendSendingDomain(name: string): Promise<ResendSendingDomain> {
  const normalizedName = normalizeSendingDomain(name);
  const payload = await resendRequest("/domains", "POST", {
    name: normalizedName,
    region: "us-east-1",
    custom_return_path: "bounce",
    open_tracking: false,
    click_tracking: false,
  });
  return normalizeDomain(payload);
}

export async function getResendSendingDomain(id: string): Promise<ResendSendingDomain> {
  if (!/^[-A-Za-z0-9_]{4,128}$/.test(id)) throw new Error("The saved email domain reference is invalid.");
  const payload = await resendRequest("/domains/" + encodeURIComponent(id), "GET");
  return normalizeDomain(payload);
}

export async function verifyResendSendingDomain(id: string): Promise<void> {
  if (!/^[-A-Za-z0-9_]{4,128}$/.test(id)) throw new Error("The saved email domain reference is invalid.");
  await resendRequest("/domains/" + encodeURIComponent(id) + "/verify", "POST", {});
}

export async function createResendSendingApiKey(
  domainId: string,
  shop: string,
): Promise<{ id: string; token: string }> {
  if (!/^[-A-Za-z0-9_]{4,128}$/.test(domainId)) {
    throw new Error("The verified Resend domain reference is invalid.");
  }
  const shopHash = createHash("sha256").update(shop.trim().toLowerCase()).digest("hex").slice(0, 16);
  const payload = unwrapData(await resendRequest("/api-keys", "POST", {
    name: "Pikmora merchant " + shopHash,
    permission: "sending_access",
    domain_id: domainId,
  }));
  const id = typeof payload.id === "string" ? payload.id : "";
  const token = typeof payload.token === "string" ? payload.token : "";
  if (!id || !/^re_[A-Za-z0-9_-]{12,}$/.test(token)) {
    throw new Error("Resend did not return the merchant's scoped sending credential.");
  }
  return { id, token };
}

export async function revokeResendSendingApiKey(id: string): Promise<void> {
  if (!/^[-A-Za-z0-9_-]{4,128}$/.test(id)) {
    throw new Error("The saved Resend API key reference is invalid.");
  }
  await resendRequest("/api-keys/" + encodeURIComponent(id), "DELETE");
}


export type ResendDomainQuotaPlan = "free" | "pro" | "scale" | "custom";

export type ResendDomainQuotaSummary = {
  plan: ResendDomainQuotaPlan;
  used: number;
  limit: number;
  remaining: number;
  isAtLimit: boolean;
  usagePercent: number;
};

const RESEND_DOMAIN_PLAN_LIMITS: Record<Exclude<ResendDomainQuotaPlan, "custom">, number> = {
  free: 3,
  pro: 10,
  scale: 1000,
};

/**
 * The Resend account plan cannot be read from the public domains API.
 * Keep one platform-wide plan setting in Render; RESEND_DOMAIN_LIMIT can
 * override the tier default for a negotiated/custom quota or a domain add-on.
 */
function getResendDomainQuotaConfig(): { plan: ResendDomainQuotaPlan; limit: number } {
  const rawPlan = (process.env.RESEND_DOMAIN_PLAN || "free").trim().toLowerCase();
  if (!["free", "pro", "scale", "custom"].includes(rawPlan)) {
    throw new Error("RESEND_DOMAIN_PLAN must be free, pro, scale, or custom.");
  }
  const plan = rawPlan as ResendDomainQuotaPlan;
  const rawLimit = process.env.RESEND_DOMAIN_LIMIT?.trim();
  let limit: number;
  if (rawLimit) {
    limit = Number(rawLimit);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100000) {
      throw new Error("RESEND_DOMAIN_LIMIT must be a whole number between 1 and 100000.");
    }
  } else if (plan === "custom") {
    throw new Error("RESEND_DOMAIN_LIMIT is required when RESEND_DOMAIN_PLAN=custom.");
  } else {
    limit = RESEND_DOMAIN_PLAN_LIMITS[plan];
  }
  return { plan, limit };
}

/**
 * Counts every domain in Pikmora's connected Resend team, including domains
 * created outside Pikmora. The account list endpoint is paginated, so read all
 * pages before allowing a new domain. Resend itself remains the final guard
 * against concurrent requests arriving at the same time.
 */
export async function getResendDomainQuotaSummary(): Promise<ResendDomainQuotaSummary> {
  const config = getResendDomainQuotaConfig();
  let used = 0;
  let after: string | null = null;
  let pageCount = 0;

  do {
    const query = new URLSearchParams({ limit: "100" });
    if (after) query.set("after", after);
    const payload = await resendRequest("/domains?" + query.toString(), "GET");
    const page = unwrapData(payload);
    if (!Array.isArray(page.data)) {
      throw new Error("Resend returned an invalid domain-capacity response. Please retry.");
    }

    used += page.data.length;
    const hasMore = page.has_more === true || page.hasMore === true;
    if (!hasMore) break;

    const lastDomain = page.data[page.data.length - 1];
    if (!isRecord(lastDomain) || typeof lastDomain.id !== "string" || !lastDomain.id) {
      throw new Error("Resend returned an incomplete domain-capacity page. Please retry.");
    }
    after = lastDomain.id;
    pageCount += 1;
    if (pageCount >= 100) {
      throw new Error("Resend returned too many domain pages to verify capacity safely.");
    }
  } while (true);

  return {
    plan: config.plan,
    used,
    limit: config.limit,
    remaining: Math.max(0, config.limit - used),
    isAtLimit: used >= config.limit,
    usagePercent: Math.min(100, Math.round((used / config.limit) * 100)),
  };
}

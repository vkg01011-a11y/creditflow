const BIMI_VERSION = "BIMI1";

function parseTags(value) {
  const tags = {};
  for (const part of String(value ?? "").split(";")) {
    const separator = part.indexOf("=");
    if (separator < 1) continue;
    const key = part.slice(0, separator).trim().toLowerCase();
    const tagValue = part.slice(separator + 1).trim();
    if (key) tags[key] = tagValue;
  }
  return tags;
}

export function normalizeBimiAssetUrl(value, kind = "logo") {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(kind === "logo"
      ? "Add a public HTTPS URL for your BIMI SVG logo."
      : "Add a valid public HTTPS certificate URL.");
  }
  if (value.trim().length > 2048) throw new Error("The BIMI asset URL is too long.");

  let parsed;
  try {
    parsed = new URL(value.trim());
  } catch {
    throw new Error("Enter a valid HTTPS URL.");
  }

  const hostname = parsed.hostname.toLowerCase();
  if (
    parsed.protocol !== "https:" ||
    !hostname ||
    parsed.username ||
    parsed.password ||
    parsed.hash ||
    hostname === "localhost" ||
    hostname.endsWith(".local")
  ) {
    throw new Error("BIMI files must use a public HTTPS URL without credentials or a fragment.");
  }

  const pathname = parsed.pathname.toLowerCase();
  if (kind === "logo" && !pathname.endsWith(".svg")) {
    throw new Error("Use a BIMI SVG logo file ending in .svg. PNG and JPG files are not valid BIMI logos.");
  }
  if (kind === "certificate" && !pathname.endsWith(".pem")) {
    throw new Error("Use the VMC or CMC certificate file ending in .pem.");
  }

  return parsed.toString();
}

export function buildBimiDnsRecord(domain, logoUrl, certificateUrl = "") {
  const normalizedDomain = String(domain ?? "").trim().toLowerCase().replace(/\.$/, "");
  if (!/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(normalizedDomain)) {
    throw new Error("A verified sending domain is required to create the BIMI record.");
  }
  const logo = normalizeBimiAssetUrl(logoUrl, "logo");
  const certificate = certificateUrl ? normalizeBimiAssetUrl(certificateUrl, "certificate") : "";
  const tags = [`v=${BIMI_VERSION}`, `l=${logo}`];
  if (certificate) tags.push(`a=${certificate}`);
  return {
    host: `default._bimi.${normalizedDomain}`,
    value: tags.join("; "),
  };
}

export function evaluateDmarcTxtRecords(records, host = "") {
  const parsed = (Array.isArray(records) ? records : []).map((record) => ({
    raw: String(record),
    tags: parseTags(record),
  })).filter((entry) => entry.tags.v?.toUpperCase() === "DMARC1");

  if (parsed.length === 0) {
    return {
      status: "missing",
      host,
      record: null,
      message: "No DMARC record was found at this sender-domain host.",
    };
  }
  if (parsed.length > 1) {
    return {
      status: "needs_enforcement",
      host,
      record: null,
      message: "More than one DMARC record was found. Publish only one DMARC record for this host.",
    };
  }

  const { raw, tags } = parsed[0];
  const policy = String(tags.p ?? "").toLowerCase();
  const subdomainPolicy = tags.sp === undefined ? policy : String(tags.sp).toLowerCase();
  const percentage = tags.pct === undefined ? 100 : Number(tags.pct);
  const policyIsEnforced = ["quarantine", "reject"].includes(policy);
  const subdomainPolicyIsEnforced = ["quarantine", "reject"].includes(subdomainPolicy);
  const appliesToAllMail = Number.isFinite(percentage) && percentage === 100;
  const ready = policyIsEnforced && subdomainPolicyIsEnforced && appliesToAllMail;

  return {
    status: ready ? "pass" : "needs_enforcement",
    host,
    record: raw.slice(0, 1000),
    policy,
    subdomainPolicy,
    percentage,
    message: ready
      ? "DMARC uses quarantine or reject and applies to 100% of mail."
      : "BIMI requires DMARC p=quarantine or p=reject, pct=100, and an enforcing subdomain policy (sp) when specified.",
  };
}

export function evaluateBimiTxtRecords(records, expected, host = "") {
  const parsed = (Array.isArray(records) ? records : []).map((record) => ({
    raw: String(record),
    tags: parseTags(record),
  })).filter((entry) => entry.tags.v?.toUpperCase() === BIMI_VERSION);

  if (parsed.length === 0) {
    return {
      status: "missing",
      host,
      record: null,
      message: "The BIMI TXT record has not been found yet. Add the record shown below, then check again.",
    };
  }
  if (parsed.length !== 1) {
    return {
      status: "mismatch",
      host,
      record: null,
      message: "Exactly one BIMI1 TXT record is expected at this host.",
    };
  }

  const { raw, tags } = parsed[0];
  const logoMatches = String(tags.l ?? "") === expected.logoUrl;
  const certificateMatches = !expected.certificateUrl || String(tags.a ?? "") === expected.certificateUrl;
  const matches = logoMatches && certificateMatches;

  return {
    status: matches ? "pass" : "mismatch",
    host,
    record: raw.slice(0, 1000),
    message: matches
      ? "The published BIMI record matches the logo and certificate URLs saved in Pikmora."
      : "A BIMI1 record exists, but its logo or certificate URL differs from the saved setup. Update the DNS value to match the record below.",
  };
}

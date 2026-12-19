const FALLBACK_TIME_ZONE = "UTC";

function normalizedTimeZone(timeZone) {
  if (typeof timeZone === "string" && timeZone.trim()) {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone }).format(0);
      return timeZone;
    } catch {
      // Never fall back to the browser timezone when store metadata is invalid.
    }
  }
  return FALLBACK_TIME_ZONE;
}

function parseDate(value) {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isFinite(date.getTime()) ? date : null;
}

export function formatShopDateTime(value, timeZone, { includeTimeZone = true } = {}) {
  const date = parseDate(value);
  if (!date) return "—";
  return new Intl.DateTimeFormat("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    ...(includeTimeZone ? { timeZoneName: "short" } : {}),
    timeZone: normalizedTimeZone(timeZone),
  }).format(date);
}

export function formatShopDate(value, timeZone) {
  const date = parseDate(value);
  if (!date) return "—";
  return new Intl.DateTimeFormat("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: normalizedTimeZone(timeZone),
  }).format(date);
}

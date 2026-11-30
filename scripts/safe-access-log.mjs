function safeField(value, fallback = "-") {
  const normalized = String(value ?? fallback).replace(/[\u0000-\u001f\u007f]/g, "?");
  return normalized.slice(0, 256) || fallback;
}

export function formatAccessLog({ method, originalUrl, statusCode, durationMs }) {
  let pathname = "/";
  try {
    pathname = new URL(String(originalUrl ?? "/"), "http://localhost").pathname || "/";
  } catch {
    // Keep malformed request targets out of logs rather than falling back to the raw URL.
  }

  const safeStatus = /^\d{3}$/.test(String(statusCode)) ? String(statusCode) : "---";
  const safeDuration = Number.isFinite(durationMs) && durationMs >= 0 ? durationMs.toFixed(3) : "0.000";
  return `${safeField(method, "UNKNOWN")} ${safeField(pathname, "/")} ${safeStatus} - - ${safeDuration} ms`;
}

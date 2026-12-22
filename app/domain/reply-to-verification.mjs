import { createHmac, timingSafeEqual } from "node:crypto";

export function normalizeReplyToEmail(value) {
  if (typeof value !== "string") throw new Error("Enter a valid reply-to email address.");
  const email = value.trim();
  const [localPart, domain, ...extra] = email.split("@");
  if (
    email.length < 6 ||
    email.length > 254 ||
    extra.length > 0 ||
    !localPart ||
    !domain ||
    /[\s<>(),;:"\[\]]/.test(email) ||
    email.includes("..") ||
    localPart.startsWith(".") ||
    localPart.endsWith(".") ||
    !/^[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+$/i.test(localPart) ||
    !/^(?:[A-Z0-9](?:[A-Z0-9-]{0,61}[A-Z0-9])?\.)+[A-Z]{2,63}$/i.test(domain)
  ) {
    throw new Error("Enter a valid email address for customer replies.");
  }
  return email.toLowerCase();
}

export function hashReplyToVerificationCode(shop, email, code, secret) {
  if (typeof secret !== "string" || secret.length < 16) {
    throw new Error("Reply-to verification is not securely configured. Contact support.");
  }
  return createHmac("sha256", secret)
    .update(["pikmora-reply-to", shop, email.toLowerCase(), code].join(":"))
    .digest("hex");
}

export function verifyReplyToVerificationCode(shop, email, code, secret, storedHash) {
  if (typeof code !== "string" || !/^\d{6}$/.test(code)) return false;
  if (typeof storedHash !== "string" || !/^[a-f0-9]{64}$/i.test(storedHash)) return false;
  try {
    const expected = Buffer.from(hashReplyToVerificationCode(shop, email, code, secret), "hex");
    const actual = Buffer.from(storedHash, "hex");
    return expected.length === actual.length && timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}

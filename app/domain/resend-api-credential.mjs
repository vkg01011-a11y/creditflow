import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

function encryptionKey(secret) {
  if (typeof secret !== "string" || !secret.trim()) {
    throw new Error("Resend credential encryption is not configured.");
  }
  const value = secret.trim();
  let key;
  if (/^[a-f0-9]{64}$/i.test(value)) key = Buffer.from(value, "hex");
  else key = Buffer.from(value, "base64");
  if (key.length !== 32) {
    throw new Error("Resend credential encryption key must be 32 bytes (base64 or 64-character hex).");
  }
  return key;
}

function associatedData(shop, domainId) {
  if (typeof shop !== "string" || !shop.trim() || typeof domainId !== "string" || !domainId.trim()) {
    throw new Error("The merchant and Resend domain are required to protect a sending credential.");
  }
  return Buffer.from("pikmora-resend-sending-key:v1:" + shop.trim().toLowerCase() + ":" + domainId.trim(), "utf8");
}

export function validateResendCredentialEncryptionKey(secret) {
  encryptionKey(secret);
  return true;
}

export function encryptResendApiKey(token, shop, domainId, secret) {
  if (typeof token !== "string" || !/^re_[A-Za-z0-9_-]{12,}$/.test(token)) {
    throw new Error("Resend did not return a valid sending credential.");
  }
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(secret), iv);
  cipher.setAAD(associatedData(shop, domainId));
  const ciphertext = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
  return {
    ciphertext: ciphertext.toString("base64"),
    iv: iv.toString("hex"),
    authTag: cipher.getAuthTag().toString("hex"),
  };
}

export function decryptResendApiKey(record, shop, domainId, secret) {
  if (!record || typeof record !== "object" ||
      typeof record.ciphertext !== "string" ||
      typeof record.iv !== "string" ||
      typeof record.authTag !== "string" ||
      !/^[a-f0-9]{24}$/i.test(record.iv) ||
      !/^[a-f0-9]{32}$/i.test(record.authTag)) {
    throw new Error("This merchant's Resend sending credential is incomplete. Reconnect the sending domain.");
  }
  try {
    const decipher = createDecipheriv("aes-256-gcm", encryptionKey(secret), Buffer.from(record.iv, "hex"));
    decipher.setAAD(associatedData(shop, domainId));
    decipher.setAuthTag(Buffer.from(record.authTag, "hex"));
    const token = Buffer.concat([
      decipher.update(Buffer.from(record.ciphertext, "base64")),
      decipher.final(),
    ]).toString("utf8");
    if (!/^re_[A-Za-z0-9_-]{12,}$/.test(token)) throw new Error("Invalid credential payload.");
    return token;
  } catch {
    throw new Error("Pikmora could not decrypt this merchant's Resend sending credential. Check RESEND_CREDENTIAL_ENCRYPTION_KEY before rotating it.");
  }
}

export type EncryptedResendApiKey = {
  ciphertext: string;
  iv: string;
  authTag: string;
};

export function validateResendCredentialEncryptionKey(secret: string | undefined): true;
export function encryptResendApiKey(
  token: string,
  shop: string,
  domainId: string,
  secret: string | undefined,
): EncryptedResendApiKey;
export function decryptResendApiKey(
  record: EncryptedResendApiKey,
  shop: string,
  domainId: string,
  secret: string | undefined,
): string;

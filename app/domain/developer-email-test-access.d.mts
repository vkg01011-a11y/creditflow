export type DeveloperEmailTestAccessInput = {
  shop: string;
  observedShopDomain: string;
  partnerDevelopment: boolean;
  allowedShops: string[];
  appUrl: string;
};
export function isDeveloperEmailTestAccess(input: DeveloperEmailTestAccessInput): boolean;

export type StoreSetupPlacement = "PRODUCT" | "CART" | "CHECKOUT";
export type StoreSetupWidgetRow = { enabled: boolean; placements: string[] };
export type StoreSetupExtensionActivation = {
  handle?: string;
  status?: string;
  target?: string;
};
export type StoreSetupExtension = {
  type?: string;
  handle?: string;
  activations?: StoreSetupExtensionActivation[];
};
export type StorefrontWidgetStatus = {
  status: "DISABLED" | "CHECKING" | "SETUP_REQUIRED" | "ADDED";
  label: string;
  completed: boolean;
  enabledPlacements: StoreSetupPlacement[];
  description: string;
};
export function getStorefrontWidgetStatus(
  rows: StoreSetupWidgetRow[],
  extensions: StoreSetupExtension[] | null,
  options?: { shopifyPlus?: boolean | null; verified?: boolean; checking?: boolean },
): StorefrontWidgetStatus;

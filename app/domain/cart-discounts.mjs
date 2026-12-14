function minorUnits(value) {
  const text = String(value ?? "");
  if (!/^\d+$/.test(text)) return null;
  try { return BigInt(text); }
  catch { return null; }
}

/**
 * Ajax Cart's final_line_price includes product/line discounts. total_discount
 * also includes order-level cart discounts, while line_level_total_discount
 * identifies the already-applied line portion. Return the exact payable line
 * amount in currency minor units, or null when Shopify's fields disagree.
 */
export function cartLineAmountAfterDiscounts(finalLinePrice, totalDiscount, lineLevelTotalDiscount) {
  const finalLine = minorUnits(finalLinePrice);
  const total = minorUnits(totalDiscount);
  const lineLevel = minorUnits(lineLevelTotalDiscount);
  if (finalLine === null || total === null || lineLevel === null || total < lineLevel) return null;
  const orderDiscountAllocation = total - lineLevel;
  if (orderDiscountAllocation > finalLine) return null;
  return (finalLine - orderDiscountAllocation).toString();
}

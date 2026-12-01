
import { fromMinorUnits, toMinorUnits } from "./money.mjs";
export const PROMOTIONAL_WIDGET_PLACEMENTS = Object.freeze(["PRODUCT","CART","CHECKOUT","CUSTOMER_PROFILE"]);
const PLACEMENTS = new Set(PROMOTIONAL_WIDGET_PLACEMENTS);
const STYLES = new Set(["CARD","INLINE","BANNER"]);
function cleanText(value, field, limit) {
  const text=String(value??"").trim();
  if(!text) throw new TypeError(field+" is required.");
  if(text.length>limit) throw new RangeError(field+" must be "+limit+" characters or fewer.");
  return text;
}
function cleanColor(value,field,fallback) {
  const color=String(value??fallback).trim();
  if(!/^#[0-9a-fA-F]{6}$/.test(color)) throw new TypeError(field+" must be a six-digit hex color.");
  return color.toUpperCase();
}
export function normalizePromotionalWidgetSettings(input) {
  if(!input||typeof input!=="object"||Array.isArray(input)) throw new TypeError("Promotional widget settings are invalid.");
  const placements=[...new Set((Array.isArray(input.placements)?input.placements:[]).map(x=>String(x).trim().toUpperCase()))];
  if(!placements.length||placements.some(x=>!PLACEMENTS.has(x))) throw new TypeError("Choose at least one valid placement.");
  const style=String(input.style||"CARD").trim().toUpperCase();
  if(!STYLES.has(style)) throw new TypeError("Choose a valid widget style.");
  const priority=Number(input.priority??100);
  if(!Number.isInteger(priority)||priority<0||priority>100000) throw new TypeError("Priority must be a whole number from 0 to 100000.");
  return {
    name:cleanText(input.name,"Widget name",80), placements,
    headline:cleanText(input.headline,"Headline",120),
    message:cleanText(input.message,"Storefront message",240),
    profileHeadline:cleanText(input.profileHeadline,"Customer account headline",120),
    profileMessage:cleanText(input.profileMessage,"Customer account message",240),
    style, accentColor:cleanColor(input.accentColor,"Accent color","#5B21B6"),
    backgroundColor:cleanColor(input.backgroundColor,"Background color","#F7F2FC"),
    textColor:cleanColor(input.textColor,"Text color","#28183B"),
    priority, enabled:input.enabled===true,
  };
}
function normalizeVariantId(value) {
  const match=String(value??"").trim().match(/^(?:gid:\/\/shopify\/ProductVariant\/)?([0-9]+)$/);
  if(!match) throw new TypeError("A valid Shopify variant ID is required for each cart line.");
  return {id:"gid://shopify/ProductVariant/"+match[1],numericId:match[1]};
}
export function normalizePromotionalWidgetPreviewRequest(input) {
  if(!input||typeof input!=="object"||Array.isArray(input)) throw new TypeError("Preview request is invalid.");
  const placement=String(input.placement??"").trim().toUpperCase();
  if(!PLACEMENTS.has(placement)) throw new TypeError("A valid promotional widget placement is required.");
  const rawCurrency=String(input.currencyCode??"").trim().toUpperCase();
  const currencyCode=rawCurrency||null;
  if(placement!=="CUSTOMER_PROFILE"&&!/^[A-Z]{3}$/.test(rawCurrency)) throw new TypeError("A valid ISO currency code is required.");
  if(currencyCode&&!/^[A-Z]{3}$/.test(currencyCode)) throw new TypeError("A valid ISO currency code is required.");
  const rawLines=Array.isArray(input.lines)?input.lines:[];
  if(rawLines.length>50) throw new RangeError("A preview can contain at most 50 cart lines.");
  if(placement!=="CUSTOMER_PROFILE"&&!rawLines.length) throw new TypeError("At least one cart line is required.");
  const lines=rawLines.map(line=>{
    if(!line||typeof line!=="object"||Array.isArray(line)) throw new TypeError("A cart line is invalid.");
    const variant=normalizeVariantId(line.variantId), quantity=Number(line.quantity);
    if(!Number.isSafeInteger(quantity)||quantity<1||quantity>999) throw new RangeError("Cart line quantity must be a whole number from 1 to 999.");
    if(line.lineTotal==null||line.lineTotal===""||!currencyCode) throw new TypeError("A cart line total is required.");
    const minorUnits=toMinorUnits(String(line.lineTotal),currencyCode);
    if(minorUnits<=0n) throw new RangeError("Cart line total must be greater than zero.");
    return {variantId:variant.id,numericVariantId:variant.numericId,quantity,lineTotal:fromMinorUnits(minorUnits,currencyCode),lineTotalMinorUnits:minorUnits.toString()};
  });
  if(placement==="CUSTOMER_PROFILE") return {placement,currencyCode,lines:[],orderSubtotal:null,orderSubtotalMinorUnits:null};
  const linesTotal=lines.reduce((total,line)=>total+BigInt(line.lineTotalMinorUnits),0n);
  const supplied=input.orderSubtotal==null||input.orderSubtotal===""?null:toMinorUnits(String(input.orderSubtotal),currencyCode);
  const subtotal=supplied??linesTotal;
  if(subtotal>linesTotal) throw new RangeError("Order subtotal cannot exceed the combined cart line totals.");
  if(subtotal<=0n) throw new RangeError("Order subtotal must be greater than zero.");
  return {placement,currencyCode,lines,orderSubtotal:fromMinorUnits(subtotal,currencyCode),orderSubtotalMinorUnits:subtotal.toString()};
}

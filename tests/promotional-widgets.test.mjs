
import test from "node:test";
import assert from "node:assert/strict";
import {normalizePromotionalWidgetPreviewRequest,normalizePromotionalWidgetSettings} from "../app/domain/promotional-widgets.mjs";
test("settings validate placements and normalize colors",()=>{
  const settings=normalizePromotionalWidgetSettings({name:"Checkout reward",placements:["PRODUCT","CHECKOUT","PRODUCT"],headline:"Earn Store Credit",message:"Earn {{credit_amount}}",profileHeadline:"Next order rewards",profileMessage:"Add items to see your estimate",style:"card",accentColor:"#5b21b6",backgroundColor:"#f7f2fc",textColor:"#28183b",priority:"20",enabled:true});
  assert.deepEqual(settings.placements,["PRODUCT","CHECKOUT"]);assert.equal(settings.style,"CARD");assert.equal(settings.accentColor,"#5B21B6");assert.equal(settings.enabled,true);
});
test("settings reject unsupported placements and invalid colors",()=>{
  const base={name:"Promo",placements:["PRODUCT"],headline:"Headline",message:"Message",profileHeadline:"Profile",profileMessage:"Profile message",style:"CARD",accentColor:"#FFFFFF",backgroundColor:"#FFFFFF",textColor:"#000000",priority:1};
  assert.throws(()=>normalizePromotionalWidgetSettings({...base,placements:["ADMIN"]}),/placement/i);
  assert.throws(()=>normalizePromotionalWidgetSettings({...base,accentColor:"purple"}),/hex color/i);
});
test("preview normalizes variant GIDs and sums exact minor units",()=>{
  const req=normalizePromotionalWidgetPreviewRequest({placement:"CART",currencyCode:"INR",lines:[{variantId:"gid://shopify/ProductVariant/123",quantity:2,lineTotal:"199.00"},{variantId:"456",quantity:1,lineTotal:"100.50"}]});
  assert.equal(req.lines[0].variantId,"gid://shopify/ProductVariant/123");assert.equal(req.orderSubtotal,"299.50");assert.equal(req.lines[0].quantity,2);
});
test("preview rejects invalid IDs, quantities and excessive subtotals",()=>{
  assert.throws(()=>normalizePromotionalWidgetPreviewRequest({placement:"PRODUCT",currencyCode:"INR",lines:[{variantId:"nope",quantity:1,lineTotal:"10.00"}]}),/variant ID/i);
  assert.throws(()=>normalizePromotionalWidgetPreviewRequest({placement:"PRODUCT",currencyCode:"INR",lines:[{variantId:"123",quantity:1000,lineTotal:"10.00"}]}),/quantity/i);
  assert.throws(()=>normalizePromotionalWidgetPreviewRequest({placement:"CART",currencyCode:"INR",orderSubtotal:"500.00",lines:[{variantId:"123",quantity:1,lineTotal:"100.00"}]}),/exceed/i);
});
test("customer profile preview needs neither cart nor currency",()=>{
  const req=normalizePromotionalWidgetPreviewRequest({placement:"CUSTOMER_PROFILE",lines:[]});
  assert.equal(req.placement,"CUSTOMER_PROFILE");assert.equal(req.currencyCode,null);assert.deepEqual(req.lines,[]);
});

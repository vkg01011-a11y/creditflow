
import type { ShopifyAdmin } from "./fulfillment-reward.server";
import db from "../db.server";
import { calculateEligibleLineSubtotal, calculateReward, evaluateRuleConditions } from "../domain/reward-engine.mjs";
import { fromMinorUnits, toMinorUnits } from "../domain/money.mjs";
import { evaluateRuleSchedule } from "../domain/shop-time.mjs";
import { normalizePromotionalWidgetPreviewRequest } from "../domain/promotional-widgets.mjs";
import { hasCustomerConditions, hasPreviousOrderConditions, loadCustomerConditionData, loadProductCollectionMembership } from "./fulfillment-reward.server";
import { getShopMetadata } from "./merchant.server";

type Placement="PRODUCT"|"CART"|"CHECKOUT"|"CUSTOMER_PROFILE";
type VariantLookupResponse={data?:{nodes?:Array<{id?:string;product?:{id?:string}|null}|null>};errors?:Array<{message?:string}>};
type PromoRule={
  name:string;enabled:boolean;rewardType:string;rewardBase:string;percentage:unknown;fixedAmount:unknown;
  minimumOrderValue:unknown;maximumReward:unknown;productMode:string;productIds:string;
  collectionMode:string;collectionIds:string;startsOn:string|null;endsOn:string|null;
  scheduleTimeZone:string|null;conditions:unknown;requirePrepaid:boolean;
};
function numericProductId(gid:string){return gid.match(/^gid:\/\/shopify\/Product\/([0-9]+)$/)?.[1]??null;}
function parseIdList(value:string,label:string){
  let parsed:unknown;try{parsed=JSON.parse(value||"[]");}catch{throw new Error("An active reward rule has invalid "+label+" configuration.");}
  if(!Array.isArray(parsed)) throw new Error("An active reward rule has invalid "+label+" configuration.");
  const ids=parsed.map(String);if(ids.some(id=>!/^[0-9]+$/.test(id))) throw new Error("An active reward rule has invalid "+label+" references.");
  return [...new Set(ids)];
}
function conditionsNeedUnavailableCheckoutData(value:unknown):boolean{
  if(!value||typeof value!=="object"||Array.isArray(value)) return false;
  const record=value as Record<string,unknown>;
  const unavailable=new Set(["PAYMENT_STATUS","ORDER_TAG","DISCOUNT_CODE","SHIPPING_COUNTRY"]);
  const rules=Array.isArray(record.rules)?record.rules:[];
  if(rules.some(rule=>Boolean(rule)&&typeof rule==="object"&&unavailable.has(String((rule as Record<string,unknown>).field??"")))) return true;
  const groups=Array.isArray(record.groups)?record.groups:[];
  return groups.some(group=>conditionsNeedUnavailableCheckoutData(group));
}
function scheduled(rule:PromoRule,timeZone:string,evaluatedAt:Date){
  try{return evaluateRuleSchedule({startsOn:rule.startsOn,endsOn:rule.endsOn,timeZone:rule.scheduleTimeZone||timeZone||"UTC",evaluatedAt}).active;}
  catch{return false;}
}
function publicWidget(widget:{id:string;name:string;headline:string;message:string;profileHeadline:string;profileMessage:string;style:string;accentColor:string;backgroundColor:string;textColor:string}){
  return {id:widget.id,name:widget.name,headline:widget.headline,message:widget.message,profileHeadline:widget.profileHeadline,profileMessage:widget.profileMessage,style:widget.style,accentColor:widget.accentColor,backgroundColor:widget.backgroundColor,textColor:widget.textColor};
}

export async function getPromotionalWidgetPayload({shop,admin,placement,input,customerGid,evaluatedAt=new Date()}:{
  shop:string;admin:ShopifyAdmin;placement:Placement;input:Record<string,unknown>;customerGid:string|null;evaluatedAt?:Date;
}){
  const normalized=normalizePromotionalWidgetPreviewRequest({...input,placement});
  const [widgets,rawRules,metadata]=await Promise.all([
    db.promotionalWidget.findMany({where:{shop,enabled:true,placements:{has:placement}},orderBy:[{priority:"asc"},{createdAt:"asc"}],select:{id:true,name:true,headline:true,message:true,profileHeadline:true,profileMessage:true,style:true,accentColor:true,backgroundColor:true,textColor:true}}),
    db.automationRule.findMany({where:{shop,enabled:true,archivedAt:null,trigger:"ORDER_FULFILLED"},orderBy:[{priority:"asc"},{createdAt:"asc"}]}),
    getShopMetadata(shop,()=>admin.graphql("query CreditFlowPromotionalWidgetShop { shop { name currencyCode ianaTimezone } }")),
  ]);
  const empty={widgets:[] as ReturnType<typeof publicWidget>[],estimatedCredit:null as string|null,currencyCode:normalized.currencyCode||metadata.currencyCode,rewardRate:null as string|null,ruleName:null as string|null,note:null as string|null};
  if(!widgets.length||!rawRules.length) return empty;
  if(placement==="CUSTOMER_PROFILE") return {...empty,widgets:widgets.map(publicWidget),note:"Add products to your cart to see an order-specific Store Credit estimate."};
  if(!normalized.currencyCode||!normalized.lines.length) return empty;

  const response=await admin.graphql(
    "query CreditFlowPromotionalWidgetProducts($ids:[ID!]!){nodes(ids:$ids){... on ProductVariant{id product{id}}}}",
    {variables:{ids:normalized.lines.map(line=>line.variantId)}},
  );
  const body=await response.json() as VariantLookupResponse;
  const nodes=body.data?.nodes??[];
  if(!response.ok||body.errors?.length||nodes.length!==normalized.lines.length) throw new Error("Shopify could not verify every cart product for the Store Credit estimate.");
  const productByVariant=new Map<string,string>();
  for(const node of nodes){
    if(!node||typeof node.id!=="string"||!node.product||typeof node.product.id!=="string") throw new Error("Shopify returned an incomplete product reference for the Store Credit estimate.");
    const productId=numericProductId(node.product.id);
    if(!productId||productByVariant.has(node.id)) throw new Error("Shopify returned an invalid product reference for the Store Credit estimate.");
    productByVariant.set(node.id,productId);
  }
  const productIds=normalized.lines.map(line=>{
    const id=productByVariant.get(line.variantId);if(!id) throw new Error("A cart product could not be verified by Shopify.");return id;
  });
  const orderLines=normalized.lines.map((line,index)=>({product_id:productIds[index],quantity:line.quantity,price:line.lineTotal,total_discount:"0"}));
  const eligibleLines=normalized.lines.map((line,index)=>({product_id:productIds[index],quantity:1,price:line.lineTotal,total_discount:"0"}));

  const rules=rawRules as unknown as PromoRule[];
  const needsCustomer=rules.some(rule=>hasCustomerConditions(rule.conditions));
  const needsHistory=rules.some(rule=>hasPreviousOrderConditions(rule.conditions));
  const customerData=needsCustomer&&customerGid?await loadCustomerConditionData(admin,customerGid,evaluatedAt.toISOString(),needsHistory):null;
  const customer=customerData?{...customerData,numberOfOrders:customerData.numberOfOrders==null?null:customerData.numberOfOrders+1}:null;

  const selectedCollections=[...new Set(rules.flatMap(rule=>rule.collectionMode==="ALL"?[]:parseIdList(rule.collectionIds,"collectionIds")))];
  let collectionIdsByProduct:Record<string,string[]|null>={},collectionMembershipAvailable=true;
  if(selectedCollections.length){
    try{collectionIdsByProduct=await loadProductCollectionMembership(admin,[...new Set(productIds)],selectedCollections);}
    catch(error){collectionMembershipAvailable=false;console.warn("[CreditFlow] Promotional estimate skipped collection-targeted rules because membership could not be verified.",{shop,errorName:error instanceof Error?error.name:"UnknownError"});}
  }

  const orderSubtotal=normalized.orderSubtotal!;
  const orderSubtotalMinor=BigInt(normalized.orderSubtotalMinorUnits!);
  const combinedLinesMinor=normalized.lines.reduce((sum,line)=>sum+BigInt(line.lineTotalMinorUnits),0n);
  const orderContext={tags:"",discount_codes:[],shipping_address:null,line_items:orderLines};

  for(const rule of rules){
    if(!["PERCENTAGE","FIXED"].includes(rule.rewardType)||!["ORDER_SUBTOTAL","ELIGIBLE_ITEMS"].includes(rule.rewardBase)||
      !["ALL","INCLUDE","EXCLUDE"].includes(rule.productMode)||!["ALL","INCLUDE","EXCLUDE"].includes(rule.collectionMode)) continue;
    if(!scheduled(rule,metadata.timezone,evaluatedAt)||conditionsNeedUnavailableCheckoutData(rule.conditions)) continue;
    if(hasCustomerConditions(rule.conditions)&&!customer) continue;
    if(rule.requirePrepaid) continue;
    if(rule.collectionMode!=="ALL"&&!collectionMembershipAvailable) continue;
    const productRuleIds=parseIdList(rule.productIds,"productIds");
    const collectionRuleIds=parseIdList(rule.collectionIds,"collectionIds");
    if(rule.collectionMode!=="ALL"&&collectionRuleIds.length&&productIds.some(id=>!Array.isArray(collectionIdsByProduct[id]))) continue;
    const conditionResult=evaluateRuleConditions({order:orderContext,conditions:rule.conditions,orderSubtotal,currencyCode:normalized.currencyCode,paymentStatus:"UNKNOWN",customer});
    if(!conditionResult.matches) continue;
    let eligibleSubtotal=calculateEligibleLineSubtotal(eligibleLines,{
      productMode:rule.productMode as "ALL"|"INCLUDE"|"EXCLUDE",productIds:productRuleIds,
      collectionMode:rule.collectionMode as "ALL"|"INCLUDE"|"EXCLUDE",collectionIds:collectionRuleIds,
    },normalized.currencyCode,collectionIdsByProduct);
    if(combinedLinesMinor>0n&&orderSubtotalMinor<combinedLinesMinor){
      const eligibleMinor=toMinorUnits(eligibleSubtotal,normalized.currencyCode);
      eligibleSubtotal=fromMinorUnits((eligibleMinor*orderSubtotalMinor)/combinedLinesMinor,normalized.currencyCode);
    }
    const reward=calculateReward({
      orderSubtotal,eligibleSubtotal,currencyCode:normalized.currencyCode,paymentStatus:"UNKNOWN",
      rule:{
        enabled:rule.enabled,requirePrepaid:rule.requirePrepaid,
        minimumOrderValue:rule.minimumOrderValue==null?null:String(rule.minimumOrderValue),
        rewardBase:rule.rewardBase as "ORDER_SUBTOTAL"|"ELIGIBLE_ITEMS",
        rewardType:rule.rewardType as "PERCENTAGE"|"FIXED",
        percentage:rule.percentage==null?undefined:String(rule.percentage),
        fixedAmount:rule.fixedAmount==null?undefined:String(rule.fixedAmount),
        maximumReward:rule.maximumReward==null?null:String(rule.maximumReward),
        productMode:rule.productMode as "ALL"|"INCLUDE"|"EXCLUDE",productIds:productRuleIds,
        collectionMode:rule.collectionMode as "ALL"|"INCLUDE"|"EXCLUDE",collectionIds:collectionRuleIds,
      },
    });
    if(!reward.eligible||BigInt(reward.amountMinorUnits)<=0n) continue;
    return {widgets:widgets.map(publicWidget),estimatedCredit:reward.amount,currencyCode:reward.currencyCode,rewardRate:rule.rewardType==="PERCENTAGE"?String(rule.percentage??""):null,ruleName:rule.name,note:"Estimate only. Final Store Credit is confirmed from the completed order and issued after the order is fully fulfilled."};
  }
  return empty;
}

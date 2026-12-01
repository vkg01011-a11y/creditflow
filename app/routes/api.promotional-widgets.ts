
import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {authenticate,unauthenticated} from "../shopify.server";
import {getPromotionalWidgetPayload} from "../services/promotional-widgets.server";
const CORS={"Access-Control-Allow-Origin":"*","Access-Control-Allow-Methods":"GET, POST, OPTIONS","Access-Control-Allow-Headers":"Authorization, Content-Type, Accept","Access-Control-Max-Age":"86400"};
function emptyPayload(){return {widgets:[],estimatedCredit:null,currencyCode:null,rewardRate:null,ruleName:null,note:null};}
function jsonResponse(data:unknown,status=200){return Response.json(data,{status,headers:{"Cache-Control":"no-store","X-Content-Type-Options":"nosniff"}});}
function customerGid(value:unknown):string|null{
  const raw=String(value??"").trim();
  if(/^gid:\/\/shopify\/Customer\/[0-9]+$/.test(raw)) return raw;
  if(/^[0-9]+$/.test(raw)) return "gid://shopify/Customer/"+raw;
  return null;
}
function shopFromDestination(destination:unknown){
  const rawDestination=String(destination??"").trim();
  let url:URL;
  try{
    // Shopify's session token dest claim is commonly a bare host,
    // for example "example.myshopify.com", rather than an absolute URL.
    url=new URL(rawDestination.includes("://")?rawDestination:"https://"+rawDestination);
  }catch{throw new Response("Invalid Shopify session destination.",{status:401});}
  if(url.protocol!=="https:"||!/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/i.test(url.hostname)) throw new Response("Invalid Shopify session destination.",{status:401});
  return url.hostname.toLowerCase();
}
export async function loader({request}:LoaderFunctionArgs){
  if(request.method==="OPTIONS") return new Response(null,{status:204,headers:CORS});
  const url=new URL(request.url),surface=String(url.searchParams.get("surface")||"THEME").toUpperCase();
  if(surface!=="THEME") return jsonResponse(emptyPayload(),405);
  const {admin,session}=await authenticate.public.appProxy(request);
  if(!admin||!session?.shop) return jsonResponse(emptyPayload(),401);
  const placement=String(url.searchParams.get("placement")||"").toUpperCase();
  if(placement!=="PRODUCT"&&placement!=="CART") return jsonResponse(emptyPayload(),400);
  const encoded=url.searchParams.get("lines")||"[]";
  if(encoded.length>12000) return jsonResponse(emptyPayload(),413);
  let lines:unknown;try{lines=JSON.parse(encoded);}catch{return jsonResponse(emptyPayload(),400);}
  try{
    const result=await getPromotionalWidgetPayload({
      shop:session.shop,admin,placement,
      input:{placement,currencyCode:url.searchParams.get("currencyCode"),orderSubtotal:url.searchParams.get("orderSubtotal"),lines},
      customerGid:customerGid(url.searchParams.get("logged_in_customer_id")),
    });
    return jsonResponse(result);
  }catch(error){
    console.error("[CreditFlow] Promotional widget preview failed.",{shop:session.shop,placement,errorName:error instanceof Error?error.name:"UnknownError"});
    return jsonResponse(emptyPayload());
  }
}
export async function action({request}:ActionFunctionArgs){
  if(request.method==="OPTIONS") return new Response(null,{status:204,headers:CORS});
  if(request.method!=="POST") return jsonResponse(emptyPayload(),405);
  const url=new URL(request.url),surface=String(url.searchParams.get("surface")||"").toUpperCase();
  if(surface!=="CHECKOUT"&&surface!=="CUSTOMER_PROFILE") return jsonResponse(emptyPayload(),404);
  if(surface==="CHECKOUT"){
    const {sessionToken,cors}=await authenticate.public.checkout(request);
    const shop=shopFromDestination(sessionToken.dest),{admin}=await unauthenticated.admin(shop);
    const raw=await request.text();if(raw.length>30000) return cors(jsonResponse(emptyPayload(),413));
    let input:Record<string,unknown>;
    try{const parsed:unknown=JSON.parse(raw);if(!parsed||typeof parsed!=="object"||Array.isArray(parsed)) return cors(jsonResponse(emptyPayload(),400));input=parsed as Record<string,unknown>;}
    catch{return cors(jsonResponse(emptyPayload(),400));}
    try{
      const result=await getPromotionalWidgetPayload({shop,admin,placement:"CHECKOUT",input,customerGid:customerGid(sessionToken.sub)});
      return cors(jsonResponse(result));
    }catch(error){
      console.error("[CreditFlow] Checkout promotional widget preview failed.",{shop,errorName:error instanceof Error?error.name:"UnknownError"});
      return cors(jsonResponse(emptyPayload()));
    }
  }
  const {sessionToken,cors}=await authenticate.public.customerAccount(request);
  const shop=shopFromDestination(sessionToken.dest),{admin}=await unauthenticated.admin(shop);
  const raw=await request.text();if(raw.length>30000) return cors(jsonResponse(emptyPayload(),413));
  try{
    const result=await getPromotionalWidgetPayload({
      shop,admin,placement:"CUSTOMER_PROFILE",
      input:{placement:"CUSTOMER_PROFILE",lines:[]},customerGid:customerGid(sessionToken.sub),
    });
    return cors(jsonResponse(result));
  }catch(error){
    console.error("[CreditFlow] Customer-account promotional widget preview failed.",{shop,errorName:error instanceof Error?error.name:"UnknownError"});
    return cors(jsonResponse(emptyPayload()));
  }
}

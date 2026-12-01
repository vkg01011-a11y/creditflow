
import type {ActionFunctionArgs,HeadersFunction,LoaderFunctionArgs} from "react-router";
import {Form,useActionData,useLoaderData} from "react-router";
import {boundary} from "@shopify/shopify-app-react-router/server";
import {authenticate} from "../shopify.server";
import db from "../db.server";
import "../styles/promotional-widgets.css";
import {normalizePromotionalWidgetSettings,PROMOTIONAL_WIDGET_PLACEMENTS} from "../domain/promotional-widgets.mjs";
type WidgetRecord={id:string;name:string;placements:string[];headline:string;message:string;profileHeadline:string;profileMessage:string;style:string;accentColor:string;backgroundColor:string;textColor:string;priority:number;enabled:boolean;};
type ActionResult={success:boolean;message:string;id?:string;};
const LABELS:Record<string,string>={PRODUCT:"Product page",CART:"Cart page",CHECKOUT:"Checkout",CUSTOMER_PROFILE:"Customer account"};
export async function loader({request}:LoaderFunctionArgs){
  const {session}=await authenticate.admin(request);
  const [widgets,activeRewardRules]=await Promise.all([
    db.promotionalWidget.findMany({where:{shop:session.shop},orderBy:[{priority:"asc"},{createdAt:"asc"}]}),
    db.automationRule.count({where:{shop:session.shop,enabled:true,archivedAt:null,trigger:"ORDER_FULFILLED"}}),
  ]);
  return {widgets:widgets as WidgetRecord[],activeRewardRules};
}
export async function action({request}:ActionFunctionArgs){
  const {session}=await authenticate.admin(request),form=await request.formData(),operation=String(form.get("operation")||"");
  if(operation==="delete"){
    const id=String(form.get("id")||"").trim();
    if(!id) return Response.json({success:false,message:"Widget ID is missing."} satisfies ActionResult,{status:400});
    const result=await db.promotionalWidget.deleteMany({where:{id,shop:session.shop}});
    return Response.json({success:result.count>0,message:result.count>0?"Promotional widget deleted.":"Widget was not found for this store."} satisfies ActionResult);
  }
  try{
    const settings=normalizePromotionalWidgetSettings({
      name:form.get("name"),placements:form.getAll("placements").map(String),
      headline:form.get("headline"),message:form.get("message"),
      profileHeadline:form.get("profileHeadline"),profileMessage:form.get("profileMessage"),
      style:form.get("style"),accentColor:form.get("accentColor"),
      backgroundColor:form.get("backgroundColor"),textColor:form.get("textColor"),
      priority:form.get("priority"),enabled:form.getAll("enabled").map(String).includes("true"),
    });
    if(operation==="create"){
      const widget=await db.promotionalWidget.create({data:{shop:session.shop,...settings,enabled:false}});
      return Response.json({success:true,message:"Widget created disabled. Review its copy and placements, then enable it when ready.",id:widget.id} satisfies ActionResult);
    }
    if(operation==="update"){
      const id=String(form.get("id")||"").trim();
      if(!id) return Response.json({success:false,message:"Widget ID is missing."} satisfies ActionResult,{status:400});
      const updated=await db.promotionalWidget.updateMany({where:{id,shop:session.shop},data:settings});
      return Response.json({success:updated.count>0,message:updated.count>0?"Promotional widget settings saved.":"Widget was not found for this store."} satisfies ActionResult);
    }
    return Response.json({success:false,message:"Unsupported widget operation."} satisfies ActionResult,{status:400});
  }catch(error){
    return Response.json({success:false,message:error instanceof Error?error.message:"Promotional widget settings could not be saved."} satisfies ActionResult,{status:400});
  }
}
function PlacementChecks({values}:{values:string[]}){
  return <div className="cfpw-check-grid">{PROMOTIONAL_WIDGET_PLACEMENTS.map(placement=><label className="cfpw-check" key={placement}><input type="checkbox" name="placements" value={placement} defaultChecked={values.includes(placement)}/><span>{LABELS[placement]}</span></label>)}</div>;
}
function WidgetEditor({widget}:{widget:WidgetRecord}){
  return <section className="cfpw-widget-card">
    <div className="cfpw-widget-top"><div><div className="cfpw-eyebrow">PROMOTIONAL WIDGET</div><h3>{widget.name}</h3><p>{widget.placements.map(x=>LABELS[x]||x).join(" · ")}</p></div><span className={widget.enabled?"cfpw-status cfpw-status--on":"cfpw-status"}>{widget.enabled?"Enabled":"Disabled"}</span></div>
    <Form method="post" className="cfpw-form">
      <input type="hidden" name="operation" value="update"/><input type="hidden" name="id" value={widget.id}/><input type="hidden" name="enabled" value="false"/>
      <div className="cfpw-field-grid">
        <label className="cfpw-field"><span>Widget name</span><input name="name" defaultValue={widget.name} maxLength={80} required/></label>
        <label className="cfpw-field"><span>Display style</span><select name="style" defaultValue={widget.style}><option value="CARD">Card</option><option value="INLINE">Inline</option><option value="BANNER">Banner</option></select></label>
      </div>
      <div className="cfpw-field-grid">
        <label className="cfpw-field"><span>Product / cart / checkout headline</span><input name="headline" defaultValue={widget.headline} maxLength={120} required/></label>
        <label className="cfpw-field"><span>Priority</span><input name="priority" type="number" min="0" max="100000" defaultValue={widget.priority} required/></label>
      </div>
      <label className="cfpw-field cfpw-full"><span>Storefront message</span><textarea name="message" rows={2} maxLength={240} defaultValue={widget.message} required/><small>Use {"{{credit_amount}}"} to display the current estimate.</small></label>
      <div className="cfpw-section-label">Customer account message</div>
      <div className="cfpw-field-grid">
        <label className="cfpw-field"><span>Account headline</span><input name="profileHeadline" maxLength={120} defaultValue={widget.profileHeadline} required/></label>
        <label className="cfpw-field"><span>Account message</span><input name="profileMessage" maxLength={240} defaultValue={widget.profileMessage} required/></label>
      </div>
      <div className="cfpw-section-label">Widget colours</div>
      <div className="cfpw-color-grid">
        <label className="cfpw-field"><span>Accent</span><input type="color" name="accentColor" defaultValue={widget.accentColor}/></label>
        <label className="cfpw-field"><span>Background</span><input type="color" name="backgroundColor" defaultValue={widget.backgroundColor}/></label>
        <label className="cfpw-field"><span>Text</span><input type="color" name="textColor" defaultValue={widget.textColor}/></label>
      </div>
      <div className="cfpw-section-label">Show this widget on</div><PlacementChecks values={widget.placements}/>
      <div className="cfpw-widget-actions"><label className="cfpw-toggle"><input type="checkbox" name="enabled" value="true" defaultChecked={widget.enabled}/><span>Enable widget</span></label><button className="cfpw-button cfpw-button--primary" type="submit">Save changes</button></div>
    </Form>
    <Form method="post" className="cfpw-delete-form"><input type="hidden" name="operation" value="delete"/><input type="hidden" name="id" value={widget.id}/><button className="cfpw-button cfpw-button--quiet-danger" type="submit" onClick={event=>{if(!window.confirm("Permanently delete this promotional widget?")) event.preventDefault();}}>Delete widget</button></Form>
  </section>;
}
export default function PromotionalWidgetsPage(){
  const data=useLoaderData<typeof loader>(),actionData=useActionData<ActionResult>();
  return <s-page heading="Promotional widgets"><main className="cfpw-page">
    <header className="cfpw-intro"><div className="cfpw-intro-copy">
      <h2>Show the reward before the customer checks out.</h2>
      <p>Create multiple Store Credit widgets and choose where each one appears. Product, cart and checkout placements show an estimate from active reward rules. The customer account block can promote the next purchase.</p>
      <div className="cfpw-metrics"><div className="cfpw-metric"><strong>{data.widgets.length}</strong><span>Widgets created</span></div><div className="cfpw-metric"><strong>{data.widgets.filter(x=>x.enabled).length}</strong><span>Widgets enabled</span></div><div className="cfpw-metric"><strong>{data.activeRewardRules}</strong><span>Active fulfilment rules</span></div></div>
    </div></header>
    <div className="cfpw-note"><strong>Important:</strong> the displayed value is an estimate, not a wallet balance or a credit transaction. CreditFlow rechecks the order against your rules and issues Shopify Store Credit only after the order is fully fulfilled. Add checkout and account blocks in the relevant Shopify editor after deployment.</div>
    {actionData?<div className={actionData.success?"cfpw-result":"cfpw-result cfpw-result--error"} role="status">{actionData.message}</div>:null}
    <section className="cfpw-create"><h3>Create a promotional widget</h3><p className="cfpw-subtitle">New widgets start disabled so you can review copy and placements first.</p>
      <Form method="post" className="cfpw-form"><input type="hidden" name="operation" value="create"/><input type="hidden" name="enabled" value="false"/>
        <div className="cfpw-field-grid">
          <label className="cfpw-field"><span>Widget name</span><input name="name" placeholder="Checkout reward banner" maxLength={80} required/></label>
          <label className="cfpw-field"><span>Display style</span><select name="style" defaultValue="CARD"><option value="CARD">Card</option><option value="INLINE">Inline</option><option value="BANNER">Banner</option></select></label>
        </div>
        <div className="cfpw-field-grid">
          <label className="cfpw-field"><span>Product / cart / checkout headline</span><input name="headline" defaultValue="You can earn Store Credit" maxLength={120} required/></label>
          <label className="cfpw-field"><span>Priority</span><input name="priority" type="number" min="0" max="100000" defaultValue="100" required/></label>
        </div>
        <label className="cfpw-field cfpw-full"><span>Storefront message</span><textarea name="message" rows={2} maxLength={240} defaultValue="Complete this order to earn {{credit_amount}} in Shopify Store Credit. Credit is issued after fulfilment." required/><small>Use {"{{credit_amount}}"} to insert the current estimate.</small></label>
        <div className="cfpw-section-label">Customer account message</div>
        <div className="cfpw-field-grid">
          <label className="cfpw-field"><span>Account headline</span><input name="profileHeadline" maxLength={120} defaultValue="Your next order can earn Store Credit" required/></label>
          <label className="cfpw-field"><span>Account message</span><input name="profileMessage" maxLength={240} defaultValue="Add products to your cart to see your estimated Store Credit reward." required/></label>
        </div>
        <div className="cfpw-section-label">Widget colours</div>
        <div className="cfpw-color-grid">
          <label className="cfpw-field"><span>Accent</span><input type="color" name="accentColor" defaultValue="#5B21B6"/></label>
          <label className="cfpw-field"><span>Background</span><input type="color" name="backgroundColor" defaultValue="#F7F2FC"/></label>
          <label className="cfpw-field"><span>Text</span><input type="color" name="textColor" defaultValue="#28183B"/></label>
        </div>
        <div className="cfpw-section-label">Show this widget on</div><PlacementChecks values={["PRODUCT"]}/>
        <div className="cfpw-create-actions"><button className="cfpw-button cfpw-button--primary" type="submit">Create widget</button></div>
      </Form>
    </section>
    <div className="cfpw-section-label cfpw-list-heading">Your promotional widgets</div>
    {data.widgets.length?data.widgets.map(widget=><WidgetEditor key={widget.id} widget={widget}/>):<div className="cfpw-empty">No promotional widgets yet. Create your first widget above.</div>}
  </main></s-page>;
}
export const headers:HeadersFunction=(headersArgs)=>boundary.headers(headersArgs);

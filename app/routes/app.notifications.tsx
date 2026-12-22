import { useEffect, useMemo, useState } from "react";
import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { Link, useFetcher, useLoaderData } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import "../styles/reward-emails.css";

import { authenticate } from "../shopify.server";
import db from "../db.server";
import { getBillingStatus, getPlanSelectionUrl, hasDeveloperEmailTestAccess } from "../services/billing.server";
import {
  DEFAULTS,
  DEFAULT_ISSUED_MESSAGE,
  LEGACY_DEFAULT_ISSUED_MESSAGE,
  PREVIOUS_DEFAULT_ISSUED_MESSAGE,
  PLATFORM_DEFAULT_ISSUED_MESSAGE,
  PLATFORM_DEFAULT_REVERSAL_MESSAGE,
} from "../domain/email-template.mjs";
import { hasMerchantResendSendingKey } from "../services/resend-credentials.server";
import {
  hasExpiryReminderScheduleChanged,
  expiryScanResetFields,
  normalizeExpiryReminderDays,
} from "../domain/email-reminder-schedule.mjs";

type TemplateType = "issued" | "expiry" | "reversed";
type EmailMode = "SHOPIFY_NATIVE" | "CREDITFLOW_CUSTOM";
type Settings = {
  emailNotificationsEnabled: boolean;
  issuedEmailEnabled: boolean;
  issuedEmailMode: EmailMode;
  expiryReminderEnabled: boolean;
  reversalEmailEnabled: boolean;
  expiryReminderDays: number[];
  senderName: string;
  replyToEmail: string;
  logoUrl: string;
  accentColor: string;
  issuedSubject: string;
  issuedHeadline: string;
  issuedMessage: string;
  issuedCtaLabel: string;
  expirySubject: string;
  expiryHeadline: string;
  expiryMessage: string;
  expiryCtaLabel: string;
  reversalSubject: string;
  reversalHeadline: string;
  reversalMessage: string;
  reversalCtaLabel: string;
  footerText: string;
};
type EmailDomainRecord = {record:string;type:string;name:string;value:string;status:string;ttl:string;priority:string};
type EmailDomain = {name:string;status:string;senderEmail:string;verifiedAt:string|null;records:EmailDomainRecord[];sendingKeyReady?:boolean};
type DomainActionResponse = {success?:boolean;error?:string;message?:string;domain?:EmailDomain;pendingReplyToEmail?:string;replyToEmail?:string;replyToEmailVerifiedAt?:string|null};
type BimiCheckResult = {
  checkedAt:string;
  dmarc:{status:string;host:string;record:string|null;message:string;policy?:string;subdomainPolicy?:string;percentage?:number};
  bimi:{status:string;host:string;record:string|null;message:string};
};
type BimiSettings = {enabled:boolean;dismissed:boolean;logoUrl:string;certificateUrl:string;lastCheckedAt:string|null;lastCheck:BimiCheckResult|null};
type BimiActionResponse = {success?:boolean;error?:string;message?:string;settings?:BimiSettings;dnsRecord?:{host:string;value:string};report?:BimiCheckResult};
type ActionResponse = { success?: boolean; error?: string; message?: string; settings?: Settings };

const DEFAULT_SETTINGS: Settings = {
  emailNotificationsEnabled: true,
  issuedEmailEnabled: true,
  issuedEmailMode: "SHOPIFY_NATIVE",
  expiryReminderEnabled: false,
  reversalEmailEnabled: true,
  expiryReminderDays: [7, 1],
  senderName: "",
  replyToEmail: "",
  logoUrl: "",
  accentColor: "#6D28D9",
  issuedSubject: DEFAULTS.issuedSubject,
  issuedHeadline: DEFAULTS.issuedHeadline,
  issuedMessage: DEFAULT_ISSUED_MESSAGE,
  issuedCtaLabel: DEFAULTS.issuedCtaLabel,
  expirySubject: DEFAULTS.expirySubject,
  expiryHeadline: DEFAULTS.expiryHeadline,
  expiryMessage: DEFAULTS.expiryMessage,
  expiryCtaLabel: DEFAULTS.expiryCtaLabel,
  reversalSubject: DEFAULTS.reversalSubject,
  reversalHeadline: DEFAULTS.reversalHeadline,
  reversalMessage: DEFAULTS.reversalMessage,
  reversalCtaLabel: DEFAULTS.reversalCtaLabel,
  footerText: "",
};
const LIMITS: Record<string, number> = {
  senderName: 100, replyToEmail: 254, logoUrl: 2048,
  issuedSubject: 180, issuedHeadline: 120, issuedMessage: 500, issuedCtaLabel: 40,
  expirySubject: 180, expiryHeadline: 120, expiryMessage: 500, expiryCtaLabel: 40,
  reversalSubject: 180, reversalHeadline: 120, reversalMessage: 500, reversalCtaLabel: 40,
  footerText: 240,
};
const TEMPLATE_FIELDS: Record<TemplateType,{subject:keyof Settings;headline:keyof Settings;message:keyof Settings;cta:keyof Settings}> = {
  issued:{subject:"issuedSubject",headline:"issuedHeadline",message:"issuedMessage",cta:"issuedCtaLabel"},
  expiry:{subject:"expirySubject",headline:"expiryHeadline",message:"expiryMessage",cta:"expiryCtaLabel"},
  reversed:{subject:"reversalSubject",headline:"reversalHeadline",message:"reversalMessage",cta:"reversalCtaLabel"},
};
const PREVIEW_VALUES = {
  shop_name:"Your Store", customer_first_name:"John", credit_amount:"₹500",
  store_credit_balance:"₹1,250", remaining_amount:"₹180",
  expiry_date:"January 17, 2027 at 06:26 PM (IST)",
  reward_reason:"your recent order #1001", reversed_amount:"₹50", refund_reference:"#1001",
};

function safeText(form: FormData,key: string) {
  const value=String(form.get(key)??"").trim();
  if(value.length>(LIMITS[key]??500)) throw new Error(key+" is too long.");
  return value;
}
function validateLogoUrl(value: string) {
  if(!value) return null;
  let parsed: URL;
  try { parsed=new URL(value); } catch { throw new Error("Logo URL must be a valid HTTPS URL."); }
  if(parsed.protocol!=="https:") throw new Error("Logo URL must use HTTPS.");
  return parsed.toString();
}
function serializeSettings(stored: Awaited<ReturnType<typeof db.emailNotificationSettings.upsert>>): Settings {
  const legacyDisabled=String(stored.issuedEmailMode)==="DISABLED";
  const days=Array.isArray(stored.expiryReminderDays)
    ? stored.expiryReminderDays.map(Number).filter(day=>[1,3,7].includes(day)) : [7,1];
  return {
    emailNotificationsEnabled:stored.emailNotificationsEnabled!==false&&!legacyDisabled,
    issuedEmailEnabled:stored.issuedEmailEnabled!==false,
    issuedEmailMode:stored.issuedEmailMode==="CREDITFLOW_CUSTOM"?"CREDITFLOW_CUSTOM":"SHOPIFY_NATIVE",
    expiryReminderEnabled:stored.expiryReminderEnabled,
    reversalEmailEnabled:stored.reversalEmailEnabled!==false,
    expiryReminderDays:days,
    senderName:stored.senderName??"", replyToEmail:stored.replyToEmailVerifiedAt ? (stored.replyToEmail??"") : "", logoUrl:stored.logoUrl??"",
    accentColor:stored.accentColor,
    issuedSubject:["A little something for your next order","Your {{ credit_amount }} store credit is ready to use"].includes(stored.issuedSubject)?DEFAULTS.issuedSubject:stored.issuedSubject,
    issuedHeadline:stored.issuedHeadline==="You've got store credit!"?DEFAULTS.issuedHeadline:stored.issuedHeadline,
    issuedMessage:[LEGACY_DEFAULT_ISSUED_MESSAGE,PREVIOUS_DEFAULT_ISSUED_MESSAGE,PLATFORM_DEFAULT_ISSUED_MESSAGE].includes(stored.issuedMessage)?DEFAULT_ISSUED_MESSAGE:stored.issuedMessage,
    issuedCtaLabel:["Shop now","Shop & use my credit"].includes(stored.issuedCtaLabel)?DEFAULTS.issuedCtaLabel:stored.issuedCtaLabel,
    expirySubject:stored.expirySubject, expiryHeadline:stored.expiryHeadline,
    expiryMessage:stored.expiryMessage, expiryCtaLabel:stored.expiryCtaLabel,
    reversalSubject:stored.reversalSubject, reversalHeadline:stored.reversalHeadline,
    reversalMessage:stored.reversalMessage===PLATFORM_DEFAULT_REVERSAL_MESSAGE?DEFAULTS.reversalMessage:stored.reversalMessage,
    reversalCtaLabel:stored.reversalCtaLabel,
    footerText:stored.footerText??"",
  };
}

export const loader = async ({request}: LoaderFunctionArgs) => {
  const {admin,session}=await authenticate.admin(request);
  let billing=null;
  try { billing=await getBillingStatus(admin,session.shop); } catch { /* Keep paid email delivery fail-closed. */ }
  const developerEmailTestAccess=await hasDeveloperEmailTestAccess(admin,session.shop);
  const stored=await db.emailNotificationSettings.upsert({where:{shop:session.shop},create:{shop:session.shop},update:{}});
  const settings=serializeSettings(stored);
  if(!billing?.emailEntitled&&!developerEmailTestAccess&&settings.issuedEmailMode==="CREDITFLOW_CUSTOM") {
    settings.issuedEmailMode="SHOPIFY_NATIVE";
  }
  const emailDomain: EmailDomain | null = stored.resendDomainName ? {
    name: stored.resendDomainName,
    status: stored.resendDomainStatus ?? "pending",
    senderEmail: stored.senderEmail ?? "",
    verifiedAt: stored.resendDomainVerifiedAt?.toISOString() ?? null,
    records: Array.isArray(stored.resendDomainRecords)
      ? stored.resendDomainRecords as unknown as EmailDomainRecord[]
      : [],
    sendingKeyReady: hasMerchantResendSendingKey(session.shop, stored),
  } : null;
  const verifiedMerchantSender = emailDomain?.status === "verified" &&
    /^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/.test(emailDomain.senderEmail) &&
    emailDomain.senderEmail.toLowerCase().endsWith("@" + emailDomain.name);
  return {
    settings,
    emailDomain,
    customEmailEntitled:Boolean(billing?.emailEntitled||developerEmailTestAccess),
    developerEmailTestAccess,
    emailTrackingConfigured:Boolean(process.env.RESEND_WEBHOOK_SECRET),
    billingUrl:getPlanSelectionUrl(session.shop),
    // A verified domain is enough to enable the preview action; the API route
    // provisions its merchant-scoped key on first use when migrating existing stores.
    emailProviderConfigured:Boolean(verifiedMerchantSender),
    bimi:{
      enabled:stored.bimiEnabled===true,
      dismissed:stored.bimiDismissed===true,
      logoUrl:stored.bimiLogoUrl??"",
      certificateUrl:stored.bimiCertificateUrl??"",
      lastCheckedAt:stored.bimiLastCheckedAt?.toISOString()??null,
      lastCheck:stored.bimiLastCheckResult as unknown as BimiCheckResult|null,
    } satisfies BimiSettings,
    replyToEmailVerifiedAt:stored.replyToEmailVerifiedAt?.toISOString()??null,
    pendingReplyToEmail:stored.pendingReplyToEmail??null,
  };
};

export const action = async ({request}: ActionFunctionArgs) => {
  if(request.method!=="POST") return Response.json({error:"Method not allowed."},{status:405});
  const {admin,session}=await authenticate.admin(request);
  const form=await request.formData();
  try {
    const emailNotificationsEnabled=form.get("emailNotificationsEnabled")==="true";
    const issuedEmailEnabled=form.get("issuedEmailEnabled")==="true";
    const reversalEmailEnabled=form.get("reversalEmailEnabled")==="true";
    const issuedEmailMode=String(form.get("issuedEmailMode")??"");
    if(issuedEmailMode!=="SHOPIFY_NATIVE"&&issuedEmailMode!=="CREDITFLOW_CUSTOM") {
      throw new Error("Choose Default store email or Custom email.");
    }
    const expiryReminderEnabled=form.get("expiryReminderEnabled")==="true";
    const days=normalizeExpiryReminderDays(form.getAll("expiryReminderDays").map(Number));
    if(emailNotificationsEnabled&&issuedEmailMode==="CREDITFLOW_CUSTOM"&&expiryReminderEnabled&&days.length===0) {
      throw new Error("Choose at least one expiry reminder time.");
    }
    const replyToEmail=safeText(form,"replyToEmail");
    const currentReplyTo=await db.emailNotificationSettings.findUnique({
      where:{shop:session.shop},
      select:{replyToEmail:true,replyToEmailVerifiedAt:true},
    });
    if(replyToEmail&&(
      !currentReplyTo?.replyToEmailVerifiedAt||
      currentReplyTo.replyToEmail?.toLowerCase()!==replyToEmail.toLowerCase()
    )) {
      throw new Error("Verify control of the reply-to inbox before saving it. Use the verification code in the customer reply inbox section.");
    }
    const accentColor=String(form.get("accentColor")??"");
    if(!/^#[0-9a-f]{6}$/i.test(accentColor)) throw new Error("Choose a valid six-digit brand colour.");

    if(emailNotificationsEnabled&&issuedEmailMode==="CREDITFLOW_CUSTOM") {
      const developerEmailTestAccess=await hasDeveloperEmailTestAccess(admin,session.shop);
      const billing=await getBillingStatus(admin,session.shop,true);
      if(!billing.emailEntitled&&!developerEmailTestAccess) {
        throw new Error("Custom branded emails and expiry reminders require an eligible paid plan. View plans in Plan & usage.");
      }
      if(!process.env.RESEND_WEBHOOK_SECRET&&!developerEmailTestAccess) {
        throw new Error("Branded email delivery tracking is not configured. Contact support before enabling custom delivery.");
      }
      const existingDomain = await db.emailNotificationSettings.findUnique({
        where:{shop:session.shop},
        select:{resendDomainName:true,resendDomainStatus:true,senderEmail:true},
      });
      const verifiedMerchantSender = existingDomain?.resendDomainStatus === "verified" &&
        typeof existingDomain.senderEmail === "string" &&
        typeof existingDomain.resendDomainName === "string" &&
        existingDomain.senderEmail.toLowerCase().endsWith("@" + existingDomain.resendDomainName.toLowerCase());
      if(!verifiedMerchantSender) {
        throw new Error("To start Custom email delivery, connect your domain and finish DNS verification first. You can keep using Default store email until then.");
      }
    }

    const data={
      emailNotificationsEnabled,
      issuedEmailEnabled,
      issuedEmailMode:issuedEmailMode as Settings["issuedEmailMode"],
      // Do not discard reminder schedules when the merchant changes delivery mode.
      expiryReminderEnabled,
      reversalEmailEnabled,
      expiryReminderDays:days.length?days:[7,1],
      senderName:safeText(form,"senderName")||null,
      replyToEmail:replyToEmail||null,
      replyToEmailVerifiedAt:replyToEmail?currentReplyTo?.replyToEmailVerifiedAt??null:null,
      logoUrl:validateLogoUrl(safeText(form,"logoUrl")),
      accentColor,
      issuedSubject:safeText(form,"issuedSubject"),
      issuedHeadline:safeText(form,"issuedHeadline"),
      issuedMessage:safeText(form,"issuedMessage"),
      issuedCtaLabel:safeText(form,"issuedCtaLabel"),
      expirySubject:safeText(form,"expirySubject"),
      expiryHeadline:safeText(form,"expiryHeadline"),
      expiryMessage:safeText(form,"expiryMessage"),
      expiryCtaLabel:safeText(form,"expiryCtaLabel"),
      reversalSubject:safeText(form,"reversalSubject"),
      reversalHeadline:safeText(form,"reversalHeadline"),
      reversalMessage:safeText(form,"reversalMessage"),
      reversalCtaLabel:safeText(form,"reversalCtaLabel"),
      footerText:safeText(form,"footerText")||null,
    };
    const previous=await db.emailNotificationSettings.findUnique({
      where:{shop:session.shop},
      select:{emailNotificationsEnabled:true,issuedEmailEnabled:true,issuedEmailMode:true,expiryReminderEnabled:true,reversalEmailEnabled:true,expiryReminderDays:true},
    });
    const changed=hasExpiryReminderScheduleChanged(previous,{emailNotificationsEnabled,issuedEmailMode,expiryReminderEnabled,expiryReminderDays:days});
    const saved=await db.emailNotificationSettings.upsert({
      where:{shop:session.shop},create:{shop:session.shop,...data},
      update:{...data,...expiryScanResetFields(changed)},
    });
    return Response.json({success:true,message:"Email settings saved.",settings:serializeSettings(saved)});
  } catch(error) {
    return Response.json({error:error instanceof Error?error.message:"Unable to save email settings."},{status:400});
  }
};

function replacePreviewTokens(value:string,values:Record<string,string>) {
  return value.replace(/\{\{\s*([a-z_]+)\s*\}\}/gi,(_match,key:string)=>values[key]??"");
}
function Field({label,value,onChange,maxLength,type="text",placeholder,hint,name}:{
  label:string;value:string;onChange:(value:string)=>void;maxLength?:number;type?:string;
  placeholder?:string;hint?:string;name?:string;
}) {
  return <label className="re-field"><span>{label}</span>
    <input name={name} type={type} value={value} maxLength={maxLength} placeholder={placeholder}
      onChange={event=>onChange(event.currentTarget.value)}/>
    {hint?<small>{hint}</small>:null}
  </label>;
}
function MessageField({label,value,onChange,maxLength,hint,name}:{
  label:string;value:string;onChange:(value:string)=>void;maxLength?:number;hint?:string;name?:string;
}) {
  return <label className="re-field"><span>{label}</span>
    <textarea name={name} rows={4} value={value} maxLength={maxLength}
      onChange={event=>onChange(event.currentTarget.value)}/>
    {hint?<small>{hint}</small>:null}
  </label>;
}

function DnsCopyButton({value,label="Copy"}:{value:string;label?:string}) {
  const [copied,setCopied]=useState(false);
  return <button type="button" className="re-copy-button"
    onClick={async()=>{
      try { await navigator.clipboard.writeText(value); setCopied(true); }
      catch { setCopied(false); }
    }}>
    {copied?"Copied":label}
  </button>;
}

export default function NotificationsPage() {
  const data=useLoaderData<typeof loader>();
  const fetcher=useFetcher<ActionResponse>();
  const testFetcher=useFetcher<{error?:string;message?:string}>();
  const domainFetcher=useFetcher<DomainActionResponse>();
  const replyToFetcher=useFetcher<DomainActionResponse>();
  const bimiFetcher=useFetcher<BimiActionResponse>();
  const [showBimiSetup,setShowBimiSetup]=useState(data.bimi.enabled&&!data.bimi.dismissed);
  const [bimiDismissed,setBimiDismissed]=useState(data.bimi.dismissed);
  const [bimiConfig,setBimiConfig]=useState<BimiSettings>(data.bimi);
  const [bimiLogoUrl,setBimiLogoUrl]=useState(data.bimi.logoUrl);
  const [bimiCertificateUrl,setBimiCertificateUrl]=useState(data.bimi.certificateUrl);
  const [emailDomain,setEmailDomain]=useState<EmailDomain|null>(data.emailDomain??null);
  const [replyToDraft,setReplyToDraft]=useState(data.settings.replyToEmail??"");
  const [replyToCode,setReplyToCode]=useState("");
  const [pendingReplyToEmail,setPendingReplyToEmail]=useState(data.pendingReplyToEmail??"");
  const [replyToEmailVerifiedAt,setReplyToEmailVerifiedAt]=useState(data.replyToEmailVerifiedAt??null);
  const [settings,setSettings]=useState<Settings>(data.settings??DEFAULT_SETTINGS);
  const [savedSettings,setSavedSettings]=useState<Settings>(data.settings??DEFAULT_SETTINGS);
  const [templateType,setTemplateType]=useState<TemplateType>("issued");
  const [device,setDevice]=useState<"desktop"|"mobile">("desktop");
  const [testType,setTestType]=useState<"issued"|"expiring"|"reversed">("issued");
  const [testRecipient,setTestRecipient]=useState("");
  const [submissionId,setSubmissionId]=useState("");
  const custom=settings.issuedEmailMode==="CREDITFLOW_CUSTOM";
  const emailDomainPending=Boolean(emailDomain&&emailDomain.status!=="verified");
  const domainFetchState=domainFetcher.state;
  const submitDomain=domainFetcher.submit;
  useEffect(()=>{
    if(fetcher.data?.settings){setSettings(fetcher.data.settings);setSavedSettings(fetcher.data.settings);}
  },[fetcher.data]);
  useEffect(()=>{
    if(domainFetcher.data?.domain){setEmailDomain(domainFetcher.data.domain);}
  },[domainFetcher.data]);
  useEffect(()=>{
    if(!custom||!emailDomainPending) return;
    const interval=window.setInterval(()=>{
      if(document.visibilityState!=="visible"||domainFetchState!=="idle") return;
      const form=new FormData();
      form.set("intent","refresh");
      submitDomain(form,{method:"post",action:"/api/email-domain"});
    },60000);
    return ()=>window.clearInterval(interval);
  },[custom,emailDomainPending,domainFetchState,submitDomain]);
  useEffect(()=>{setSubmissionId(window.crypto.randomUUID());},[testFetcher.data]);

  const update=<K extends keyof Settings>(key:K,value:Settings[K])=>setSettings(current=>({...current,[key]:value}));
  useEffect(()=>{
    const result=bimiFetcher.data;
    if(result?.settings){
      setBimiDismissed(result.settings.dismissed);
      setBimiConfig(result.settings);
      setBimiLogoUrl(result.settings.logoUrl);
      setBimiCertificateUrl(result.settings.certificateUrl);
      if(result.settings.enabled){setShowBimiSetup(true);setBimiDismissed(false);}
    }
  },[bimiFetcher.data]);
  useEffect(()=>{
    const result=replyToFetcher.data;
    if(result?.pendingReplyToEmail) setPendingReplyToEmail(result.pendingReplyToEmail);
    if(result?.replyToEmail) {
      setSettings(current=>({...current,replyToEmail:result.replyToEmail??""}));
      setSavedSettings(current=>({...current,replyToEmail:result.replyToEmail??""}));
      setReplyToDraft(result.replyToEmail);
      setReplyToEmailVerifiedAt(result.replyToEmailVerifiedAt??new Date().toISOString());
      setPendingReplyToEmail("");
      setReplyToCode("");
    }
  },[replyToFetcher.data]);
  const dismissBimiSetup=()=>{
    const form=new FormData();
    form.set("intent","dismiss");
    bimiFetcher.submit(form,{method:"post",action:"/api/bimi"});
    setShowBimiSetup(false);
  };
  const requestReplyToCode=()=>{
    const form=new FormData();
    form.set("intent","send-reply-to-code");
    form.set("replyToEmail",replyToDraft);
    replyToFetcher.submit(form,{method:"post",action:"/api/email-domain"});
  };
  const verifyReplyToCode=()=>{
    const form=new FormData();
    form.set("intent","verify-reply-to-code");
    form.set("code",replyToCode);
    replyToFetcher.submit(form,{method:"post",action:"/api/email-domain"});
  };
  const dirty=JSON.stringify(settings)!==JSON.stringify(savedSettings);
  const saving=fetcher.state!=="idle";
  const bimiRecordHost=emailDomain?("default._bimi."+emailDomain.name):"";
  const bimiRecordValue=bimiConfig.enabled&&bimiConfig.logoUrl
    ? "v=BIMI1; l="+bimiConfig.logoUrl+(bimiConfig.certificateUrl?"; a="+bimiConfig.certificateUrl:"")
    : "";
  const verifiedDnsCount=emailDomain?.records.filter(record=>record.status.toLowerCase()==="verified").length??0;
  const pendingDnsCount=emailDomain?.records.filter(record=>record.status.toLowerCase()!=="verified").length??0;
  const dnsRecordsText=emailDomain?.records.map(record=>
    [record.type,record.name,record.value,record.priority?("priority "+record.priority):""].filter(Boolean).join("\t")
  ).join("\n")??"";
  const fields=TEMPLATE_FIELDS[templateType];
  const preview=useMemo(()=>({
    subject:replacePreviewTokens(String(settings[fields.subject]),PREVIEW_VALUES),
    headline:replacePreviewTokens(String(settings[fields.headline]),PREVIEW_VALUES),
    message:replacePreviewTokens(String(settings[fields.message]),PREVIEW_VALUES),
    button:String(settings[fields.cta]),
  }),[settings,fields]);
  const hiddenTypes:TemplateType[]=custom
    ? (["issued","expiry","reversed"] as TemplateType[]).filter(type=>type!==templateType)
    : ["issued","expiry","reversed"];
  const label=templateType==="issued"?"Credit issued":templateType==="expiry"?"Expiry reminder":"Refund adjustment";
  const tokens=templateType==="issued"
    ? ["{{ shop_name }}","{{ customer_first_name }}","{{ credit_amount }}","{{ store_credit_balance }}","{{ expiry_date }}","{{ reward_reason }}"]
    : templateType==="expiry"
      ? ["{{ shop_name }}","{{ customer_first_name }}","{{ remaining_amount }}","{{ expiry_date }}"]
      : ["{{ shop_name }}","{{ customer_first_name }}","{{ reversed_amount }}","{{ refund_reference }}"];
  const nativeNote=templateType==="issued"
    ? "Your store's default store-credit notification is sent. Edit its wording in your store's notification settings."
    : templateType==="expiry"
      ? "Default store notifications do not include an equivalent expiry reminder. Switch to Custom email to configure reminders."
      : "The default store-credit debit flow has no built-in customer notification. Switch to Custom email to send refund adjustment messages.";

  return (
    <s-page heading="Reward Emails">
      <main className="re-page">
        <header className="re-heading">
          <span className="re-heading-icon" aria-hidden="true">
            <svg viewBox="0 0 40 40"><rect x="5" y="8" width="30" height="24" rx="4"/><path d="m7 11 13 11 13-11"/></svg>
          </span>
          <div><h2>Reward Emails</h2><p>Send branded emails to customers when they earn store credit.</p></div>
        </header>
        <nav aria-label="Reward email pages" style={{display:"flex",gap:"8px",margin:"0 0 18px",borderBottom:"1px solid #e8ece9"}}>
          <Link to="/app/notifications" aria-current="page" style={{display:"inline-flex",padding:"10px 12px",color:"#5b35a6",textDecoration:"none",fontSize:"12px",fontWeight:650,borderBottom:"2px solid #5b35a6"}}>Email settings</Link>
          <Link to="/app/email-logs" style={{display:"inline-flex",padding:"10px 12px",color:"#69746d",textDecoration:"none",fontSize:"12px",fontWeight:650,borderBottom:"2px solid transparent"}}>Reward Email Logs</Link>
        </nav>
        {fetcher.data?.error?<div className="re-alert re-alert--error" role="alert">{fetcher.data.error}</div>:null}
        {fetcher.data?.message?<div className="re-alert re-alert--success" role="status">{fetcher.data.message}</div>:null}
        {data.developerEmailTestAccess?(
          <div className="re-dev-note" role="status">
            Developer test access is enabled for this allowlisted Shopify Partner Development store only. Customer stores remain subject to their paid plan.
            {!data.emailTrackingConfigured?<span> Resend delivery-status tracking is not configured yet; test emails can still be sent, but delivered/bounced events will not sync until the Resend webhook secret is added.</span>:null}
          </div>
        ):!data.customEmailEntitled?<div className="re-plan-note">Custom branded emails and expiry reminders require an eligible paid plan. <a href={data.billingUrl} target="_top" rel="noreferrer">View plans</a>.</div>:null}

        <div className="re-layout">
          <section className="re-config" aria-label="Email configuration">
            <div className="re-form">
              <section className="re-section">
                <div className="re-top-toggle">
                  <div><h3>Send reward emails</h3><p>Automatically email customers when they receive store credit.</p></div>
                  <label className="re-switch" aria-label="Enable reward emails">
                    <input type="checkbox" checked={settings.emailNotificationsEnabled}
                      onChange={event=>update("emailNotificationsEnabled",event.currentTarget.checked)}/>
                    <span aria-hidden="true"/>
                  </label>
                </div>
              </section>

              <section className="re-section re-mode-section">
                <label className="re-field"><span>How should reward emails be sent?</span>
                  <select value={settings.issuedEmailMode}
                    onChange={event=>update("issuedEmailMode",event.currentTarget.value as EmailMode)}>
                    <option value="CREDITFLOW_CUSTOM" disabled={!data.customEmailEntitled}>Custom email (Recommended)</option>
                    <option value="SHOPIFY_NATIVE">Default store email</option>
                  </select>
                </label>
                <div className="re-mode-note"><span className="re-info-icon" aria-hidden="true">i</span>
                  <span>{custom
                    ? "Send from your brand's own address. A consistent sender helps customers recognise your rewards and builds trust. Authenticate your domain below before custom delivery starts."
                    : "Use your store's default store-credit notification. No domain setup is needed. You can switch to Custom email at any time."}</span>
                </div>
                {!settings.emailNotificationsEnabled?<p className="re-hint">Email notifications are paused. Your selected mode and saved templates are retained.</p>:null}
              </section>
            </div>

            {custom?(
              <>
              <section className="re-section re-domain-setup" aria-label="Domain authentication">
                <div className="re-section-heading">
                  <div><h3>Authenticate your domain</h3><p>Send custom reward emails from your brand to help customers recognise your messages and trust your store.</p></div>
                </div>
                {domainFetcher.data?.error?<div className="re-alert re-alert--error" role="alert">{domainFetcher.data.error}</div>:null}
                {domainFetcher.data?.message?<div className="re-alert re-alert--success" role="status">{domainFetcher.data.message}</div>:null}
                {emailDomain?(
                  <div className="re-domain-card">
                    <div className="re-domain-summary">
                      <div>
                        <strong>{emailDomain.name}</strong>
                        <p className="re-hint">Sending subdomain</p>
                      </div>
                      <span className={"re-domain-status"+(emailDomain.status==="verified"?" re-domain-status--verified":"")}>
                        {emailDomain.status==="verified"?"Connected":"Pending"}
                      </span>
                    </div>
                    <div className="re-domain-progress">
                      <div><strong>{emailDomain.status==="verified"?"Domain connected":"DNS connection progress"}</strong>
                        <span>{verifiedDnsCount} of {emailDomain.records.length} records connected</span></div>
                      <div className="re-domain-progress-track"><span style={{width:(emailDomain.records.length?verifiedDnsCount/emailDomain.records.length*100:0)+"%"}}/></div>
                    </div>
                    <div className="re-domain-from"><span>Customer email will come from</span><strong>{emailDomain.senderEmail||("rewards@"+emailDomain.name)}</strong></div>
                    {emailDomain.status==="verified"?(
                      emailDomain.sendingKeyReady?(
                        <p className="re-domain-success">Your domain and dedicated sending key are ready. Custom reward emails will use this store&apos;s own domain-restricted credential.</p>
                      ):(
                        <p className="re-hint">Your domain is verified, but its dedicated sending key is not ready yet. Pikmora provisions this securely in the background; custom delivery remains unavailable until setup completes.</p>
                      )
                    ):(
                      <>
                        <div className="re-domain-records-heading">
                          <div>
                            <strong>{emailDomain.records.length} DNS records to configure</strong>
                            <p className="re-hint">{pendingDnsCount} pending · {verifiedDnsCount} connected. Add only records marked Pending; connected records do not need to be added again.</p>
                          </div>
                        </div>
                        <p className="re-hint">Open your domain provider&apos;s DNS settings. Status refreshes automatically every minute while this page is open. Keep existing website and mailbox records unchanged.</p>
                        <div className="re-domain-table-wrap">
                          <table className="re-domain-table">
                            <thead>
                              <tr>
                                <th>DNS record</th>
                                <th>Type</th>
                                <th>Host</th>
                                <th>Value</th>
                                <th>TTL</th>
                                <th>Priority</th>
                                <th>Status</th>
                              </tr>
                            </thead>
                            <tbody>
                              {emailDomain.records.map((record,index)=>{
                                const recordState=record.status.toLowerCase();
                                const connected=recordState==="verified";
                                const needsAttention=["failed","temporary_failure","not_found"].includes(recordState);
                                const recordType=(record.type||"DNS").trim().toUpperCase();
                                const recordPurpose=(record.record||"EMAIL").trim().toUpperCase();
                                const article=recordType==="MX"?"an":"a";
                                return (
                                  <tr key={record.record+"-"+record.name+"-"+index}>
                                    <td><strong className="re-domain-record-action">Add {article} {recordType} record for {recordPurpose}</strong></td>
                                    <td><strong>{recordType}</strong>{recordType==="MX"?<small>Namecheap: Mail Settings → Custom MX</small>:null}</td>
                                    <td><code>{record.name||"@"}</code><DnsCopyButton value={record.name||"@"} label="Copy"/></td>
                                    <td><code>{record.value||"—"}</code><DnsCopyButton value={record.value} label="Copy"/></td>
                                    <td>{record.ttl||"Automatic"}</td>
                                    <td>{record.priority||"—"}</td>
                                    <td><span className={"re-domain-record-status"+(connected?" is-connected":needsAttention?" is-error":"")}>
                                      {connected?"Connected":needsAttention?"Needs attention":"Pending"}
                                    </span></td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>
                        {emailDomain.records.some(record=>record.type.trim().toUpperCase()==="MX")?(
                          <div className="re-domain-provider-note">
                            <strong>Using Namecheap?</strong>
                            <p>For Namecheap, add TXT and CNAME records under Advanced DNS → Host Records. MX records are configured separately: scroll to Mail Settings and select Custom MX, then add a new MX row using the exact Host, Value, Priority and TTL shown above. Do not choose MXE. Keep any existing MX entries required by your current mailbox service; do not replace them. If your domain uses third-party nameservers, make these changes at the DNS provider managing those nameservers.</p>
                          </div>
                        ):null}
                        <div className="re-domain-tools">
                          <DnsCopyButton value={dnsRecordsText} label="Copy all DNS records"/>
                          <button type="button" className="re-button" disabled title="Automatic DNS changes require a secure connection to your DNS provider, which is not available yet.">Auto setup · Coming soon</button>
                        </div>
                        <p className="re-hint">Automatic setup needs a secure connection to your domain provider. Until that integration is available, copy the records above into your DNS settings. Never share your domain or mailbox password.</p>
                      </>
                    )}
                    <domainFetcher.Form method="post" action="/api/email-domain" className="re-domain-actions">
                      {emailDomain.status==="verified"?(
                        <>
                          <label className="re-field"><span>Sender address name</span>
                            <input name="senderLocalPart" defaultValue={emailDomain.senderEmail.split("@")[0]||"rewards"} maxLength={64}/>
                          </label>
                          <button type="submit" name="intent" value="save-sender" className="re-button re-button--primary" disabled={domainFetcher.state!=="idle"}>Save sender address</button>
                        </>
                      ):(
                        <button type="submit" name="intent" value="verify" className="re-button re-button--primary" disabled={domainFetcher.state!=="idle"}>
                          {domainFetcher.state!=="idle"?"Checking…":"Check DNS connection"}
                        </button>
                      )}
                      <button type="submit" name="intent" value="refresh" className="re-button" disabled={domainFetcher.state!=="idle"}>Refresh status</button>
                    </domainFetcher.Form>
                  </div>
                ):(
                  <div className="re-domain-card">
                    <div className="re-domain-step-heading"><strong>Choose your sending subdomain</strong></div>
                    <p className="re-hint">Use a dedicated subdomain such as <strong>mail.yourstore.com</strong>. Your website and existing mailbox setup stay separate.</p>
                    <domainFetcher.Form method="post" action="/api/email-domain" className="re-domain-form">
                      <label className="re-field"><span>Sending subdomain</span>
                        <input name="domain" type="text" maxLength={253} required placeholder="mail.yourstore.com"/>
                      </label>
                      <label className="re-field"><span>Sender address name</span>
                        <input name="senderLocalPart" type="text" maxLength={64} defaultValue="rewards" required/>
                      </label>
                      <button type="submit" name="intent" value="create" className="re-button re-button--primary" disabled={domainFetcher.state!=="idle"||!data.customEmailEntitled}>
                        {domainFetcher.state!=="idle"?"Preparing…":"Generate DNS setup"}
                      </button>
                    </domainFetcher.Form>
                    {!data.customEmailEntitled?<p className="re-hint">An eligible paid plan is required to connect a sending domain.</p>:null}
                  </div>
                )}
              </section>
              {emailDomain?.status==="verified"?(
                <section className="re-bimi-section" aria-label="Optional brand logo in supported inboxes">
                  <div className="re-section-heading">
                    <div>
                      <h3>Optional: brand logo in supported inboxes</h3>
                      <p>Let customers recognise your sender with your merchant logo in email apps that support BIMI.</p>
                    </div>
                    <span className="re-bimi-optional">Optional</span>
                  </div>
                  {!showBimiSetup?(
                    <div className="re-bimi-intro">
                      {bimiDismissed&&!bimiConfig.enabled?(
                        <p>BIMI setup is skipped. Custom emails continue to work normally. You can configure a brand logo whenever you are ready.</p>
                      ):(
                        <p>{bimiConfig.enabled?"Your optional BIMI settings are saved. You can manage them here at any time.":"BIMI is separate from email delivery. You can skip this completely; your verified sender address and custom reward emails will continue working normally."}</p>
                      )}
                      <div className="re-bimi-actions">
                        <button type="button" className="re-button re-button--primary" onClick={()=>setShowBimiSetup(true)}>{bimiConfig.enabled?"Manage BIMI settings":"Set up brand logo"}</button>
                        {!bimiDismissed?<button type="button" className="re-button" onClick={dismissBimiSetup}>Not now</button>:null}
                      </div>
                    </div>
                  ):(
                    <div className="re-bimi-setup">
                      <p className="re-bimi-note">BIMI is an optional inbox-branding standard. It does not create a mailbox and it is not required to send email. You can close this section and continue using Custom email at any time.</p>
                      <bimiFetcher.Form method="post" action="/api/bimi" className="re-bimi-form">
                        <input type="hidden" name="intent" value="save"/>
                        <label className="re-field">
                          <span>BIMI logo URL (SVG Tiny PS)</span>
                          <input type="url" name="logoUrl" value={bimiLogoUrl} maxLength={2048} required
                            placeholder="https://yourdomain.com/brand/logo.svg"
                            onChange={event=>setBimiLogoUrl(event.currentTarget.value)}/>
                          <small>Use a public HTTPS URL to a square, BIMI-compliant SVG Tiny PS logo. A PNG/JPG email logo cannot be used as the BIMI file. See the <a href="https://bimigroup.org/implementation-guide/" target="_blank" rel="noreferrer">BIMI logo guide</a>.</small>
                        </label>
                        <label className="re-field">
                          <span>VMC / CMC certificate URL (PEM) · optional</span>
                          <input type="url" name="certificateUrl" value={bimiCertificateUrl} maxLength={2048}
                            placeholder="https://yourdomain.com/brand/certificate.pem"
                            onChange={event=>setBimiCertificateUrl(event.currentTarget.value)}/>
                          <small>For Gmail display, a certificate authority-issued VMC or CMC is required. Other mailbox providers may have different requirements. Certificates are obtained separately from an approved issuer.</small>
                        </label>
                        {bimiFetcher.data?.error?<div className="re-alert re-alert--error" role="alert">{bimiFetcher.data.error}</div>:null}
                        {bimiFetcher.data?.message?<div className="re-alert re-alert--success" role="status">{bimiFetcher.data.message}</div>:null}
                        <div className="re-bimi-actions">
                          <button type="submit" className="re-button re-button--primary"
                            disabled={bimiFetcher.state!=="idle"||!bimiLogoUrl.trim()}>
                            {bimiFetcher.state!=="idle"?"Saving…":"Save and generate DNS record"}
                          </button>
                          <button type="button" className="re-button" onClick={dismissBimiSetup}>Not now</button>
                        </div>
                      </bimiFetcher.Form>
                      {bimiConfig.enabled&&bimiRecordValue?(
                        <div className="re-bimi-record">
                          <div>
                            <strong>Publish this TXT record</strong>
                            <p>Add it in the DNS provider managing <strong>{emailDomain.name}</strong>. Pikmora will not change DNS automatically.</p>
                          </div>
                          <label className="re-field">
                            <span>Host / name</span>
                            <div className="re-bimi-copy"><code>{bimiRecordHost}</code><DnsCopyButton value={bimiRecordHost}/></div>
                          </label>
                          <label className="re-field">
                            <span>TXT value</span>
                            <div className="re-bimi-copy"><code>{bimiRecordValue}</code><DnsCopyButton value={bimiRecordValue}/></div>
                          </label>
                          <p className="re-hint">Also confirm that <code>_dmarc.{emailDomain.name}</code> uses p=quarantine or p=reject and applies to 100% of mail. For a sending subdomain, make sure the organisational domain also enforces its subdomain policy.</p>
                          <bimiFetcher.Form method="post" action="/api/bimi" className="re-bimi-check-form">
                            <input type="hidden" name="intent" value="check"/>
                            <button type="submit" className="re-button re-button--primary" disabled={bimiFetcher.state!=="idle"}>
                              {bimiFetcher.state!=="idle"?"Checking…":"Check DNS setup"}
                            </button>
                          </bimiFetcher.Form>
                          {bimiConfig.lastCheck?(
                            <div className="re-bimi-results" aria-live="polite">
                              <div className="re-bimi-result">
                                <span className={"re-bimi-result-status "+(bimiConfig.lastCheck.dmarc.status==="pass"?"is-pass":"is-pending")}>
                                  {bimiConfig.lastCheck.dmarc.status==="pass"?"Ready":"Needs attention"}
                                </span>
                                <div><strong>DMARC enforcement</strong><p>{bimiConfig.lastCheck.dmarc.message}</p></div>
                              </div>
                              <div className="re-bimi-result">
                                <span className={"re-bimi-result-status "+(bimiConfig.lastCheck.bimi.status==="pass"?"is-pass":"is-pending")}>
                                  {bimiConfig.lastCheck.bimi.status==="pass"?"Found":"Not ready"}
                                </span>
                                <div><strong>BIMI DNS record</strong><p>{bimiConfig.lastCheck.bimi.message}</p></div>
                              </div>
                              <p className="re-hint">Last checked {bimiConfig.lastCheck.checkedAt}. Pikmora checks DNS values only; it does not validate the SVG Tiny PS file or certify a VMC/CMC. Mailbox providers make the final display decision.</p>
                            </div>
                          ):null}
                          {!bimiConfig.certificateUrl?(
                            <p className="re-bimi-certificate-note">No certificate URL is saved. Gmail will not display a BIMI logo without a valid VMC or CMC certificate. Adding BIMI remains optional.</p>
                          ):(
                            <p className="re-hint">Certificate URL saved. Pikmora does not verify the certificate issuer or trademark rights.</p>
                          )}
                        </div>
                      ):null}
                    </div>
                  )}
                </section>
              ):null}
              </>
            ):null}

            <fetcher.Form method="post" className="re-form">
              <input type="hidden" name="emailNotificationsEnabled" value={String(settings.emailNotificationsEnabled)}/>
              <input type="hidden" name="issuedEmailEnabled" value={String(settings.issuedEmailEnabled)}/>
              <input type="hidden" name="issuedEmailMode" value={settings.issuedEmailMode}/>
              <input type="hidden" name="reversalEmailEnabled" value={String(settings.reversalEmailEnabled)}/>
              <input type="hidden" name="senderName" value={settings.senderName}/>
              <input type="hidden" name="replyToEmail" value={settings.replyToEmail}/>
              <input type="hidden" name="logoUrl" value={settings.logoUrl}/>
              <input type="hidden" name="accentColor" value={settings.accentColor}/>
              <input type="hidden" name="footerText" value={settings.footerText}/>

              <section className="re-section">
                <div className="re-section-heading"><div><h3>Automated email preferences</h3><p>Choose which customer emails your store sends automatically.</p></div></div>
                <div className="re-email-preferences">
                  <div className="re-email-preference">
                    <div><strong>Credit issued</strong><p>{settings.issuedEmailMode==="CREDITFLOW_CUSTOM"?"Send your branded email when store credit is added.":"Control your store's default store-credit notification."}</p></div>
                    <label className="re-switch" aria-label="Enable credit issued email">
                      <input type="checkbox" checked={settings.issuedEmailEnabled} disabled={!settings.emailNotificationsEnabled}
                        onChange={event=>update("issuedEmailEnabled",event.currentTarget.checked)}/>
                      <span aria-hidden="true"/>
                    </label>
                  </div>
                  <div className="re-email-preference">
                    <div><strong>Expiry reminder</strong><p>Remind customers before their remaining credit expires.</p></div>
                    <label className="re-switch" aria-label="Enable expiry reminder email">
                      <input type="checkbox" checked={settings.expiryReminderEnabled} disabled={!settings.emailNotificationsEnabled||!custom}
                        onChange={event=>update("expiryReminderEnabled",event.currentTarget.checked)}/>
                      <span aria-hidden="true"/>
                    </label>
                  </div>
                  <div className="re-email-preference">
                    <div><strong>Refund adjustment</strong><p>Email customers after an automatic reward-credit reversal.</p></div>
                    <label className="re-switch" aria-label="Enable refund adjustment email">
                      <input type="checkbox" checked={settings.reversalEmailEnabled} disabled={!settings.emailNotificationsEnabled||!custom}
                        onChange={event=>update("reversalEmailEnabled",event.currentTarget.checked)}/>
                      <span aria-hidden="true"/>
                    </label>
                  </div>
                </div>
                {!settings.emailNotificationsEnabled?<p className="re-hint">All automated email types are paused by the master switch.</p>:!custom?<p className="re-hint">Expiry reminders and refund adjustments require Custom email mode. Your saved choices are retained while Default store email mode is selected.</p>:null}
                <div className="re-tabs" role="group" aria-label="Edit email template">
                  <button type="button" aria-pressed={templateType==="issued"} onClick={()=>{setTemplateType("issued");setTestType("issued");}}>Credit issued template</button>
                  <button type="button" aria-pressed={templateType==="expiry"} onClick={()=>{setTemplateType("expiry");setTestType("expiring");}}>Expiry template</button>
                  <button type="button" aria-pressed={templateType==="reversed"} onClick={()=>{setTemplateType("reversed");setTestType("reversed");}}>Refund template</button>
                </div>
              </section>

              {custom?(
                <section className="re-section" aria-label={label+" email content"}>
                  <Field label="Email subject" name={String(fields.subject)} value={String(settings[fields.subject])}
                    onChange={value=>update(fields.subject,value)} maxLength={180}/>
                  <Field label="Headline" name={String(fields.headline)} value={String(settings[fields.headline])}
                    onChange={value=>update(fields.headline,value)} maxLength={120}/>
                  <MessageField label="Email message" name={String(fields.message)} value={String(settings[fields.message])}
                    onChange={value=>update(fields.message,value)} maxLength={500}
                    hint="Available variables are filled with customer, credit and order details."/>
                  <div className="re-variables">{tokens.map(token=><code key={token}>{token}</code>)}</div>
                  <Field label="Button text" name={String(fields.cta)} value={String(settings[fields.cta])}
                    onChange={value=>update(fields.cta,value)} maxLength={40}/>

                  {templateType==="expiry"?(
                    <div className="re-reminders">
                      <div><strong>When should the reminder be sent?</strong><p className="re-hint">Only sent while the remaining credit is still available.</p></div>
                      <div className="re-days">
                        {[7,3,1].map(day=><label key={day}>
                          <input type="checkbox" checked={settings.expiryReminderDays.includes(day)}
                            disabled={!settings.emailNotificationsEnabled||!settings.expiryReminderEnabled}
                            onChange={event=>update("expiryReminderDays",event.currentTarget.checked
                              ? [...settings.expiryReminderDays,day].sort((a,b)=>b-a)
                              : settings.expiryReminderDays.filter(value=>value!==day))}/>
                          {day} days before
                        </label>)}
                      </div>
                    </div>
                  ):null}
                  {templateType==="reversed"?<div className="re-limitation">The default store-credit debit flow does not send a customer notification. This adjustment email is sent only through Custom email mode.</div>:null}
                </section>
              ):(
                <section className="re-section">
                  <div className="re-native-note">
                    <strong>{templateType==="issued"?"Default store-credit email":templateType==="expiry"?"No native expiry reminder":"No native refund-adjustment email"}</strong>
                    <p>{nativeNote}</p>
                  </div>
                </section>
              )}

              {custom?(
                <>
                  <section className="re-section">
                    <div className="re-section-heading"><div><h3>Branding</h3><p>Match the email to your store.</p></div></div>
                    <div className="re-brand-grid">
                      <Field label="Logo URL (optional)" type="url" placeholder="https://example.com/logo.png"
                        value={settings.logoUrl} onChange={value=>update("logoUrl",value)} maxLength={2048}/>
                      <label className="re-field"><span>Primary colour</span>
                        <input className="re-color" type="color" value={settings.accentColor}
                          onChange={event=>update("accentColor",event.currentTarget.value)}/>
                      </label>
                    </div>
                    <Field label="Email footer" value={settings.footerText} onChange={value=>update("footerText",value)} maxLength={240}/>
                  </section>
                  <section className="re-section">
                    <div className="re-section-heading">
                      <div><h3>Customer reply inbox</h3><p>Verify that you control the inbox before Pikmora routes customer replies to it.</p></div>
                    </div>
                    {settings.replyToEmail&&replyToEmailVerifiedAt?(
                      <p className="re-hint">Verified and currently active: <strong>{settings.replyToEmail}</strong>. This address will receive customer replies.</p>
                    ):(
                      <p className="re-hint">No custom reply inbox is verified yet. Customer replies will use the sending address until you verify an inbox here.</p>
                    )}
                    <label className="re-field"><span>Reply-to email address</span>
                      <input type="email" value={replyToDraft} maxLength={254} placeholder="support@yourstore.com"
                        onChange={event=>setReplyToDraft(event.currentTarget.value)}/>
                      <small>We will send a one-time code to this inbox. An address is not used for replies until the code is confirmed. A random or mistyped address cannot be activated without access to its inbox.</small>
                    </label>
                    <div className="re-reply-verify-actions">
                      <button type="button" className="re-button" disabled={!replyToDraft.trim()||replyToFetcher.state!=="idle"||
                        (replyToDraft.trim().toLowerCase()===settings.replyToEmail.toLowerCase()&&Boolean(replyToEmailVerifiedAt))}
                        onClick={requestReplyToCode}>
                        {replyToFetcher.state!=="idle"?"Sending code…":"Send verification code"}
                      </button>
                    </div>
                    {pendingReplyToEmail?(
                      <div className="re-reply-code">
                        <p className="re-hint">A code was sent to <strong>{pendingReplyToEmail}</strong>. Enter it below within 15 minutes.</p>
                        <label className="re-field"><span>6-digit verification code</span>
                          <input inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={replyToCode}
                            onChange={event=>setReplyToCode(event.currentTarget.value.replace(/\D/g,"").slice(0,6))}/>
                        </label>
                        <button type="button" className="re-button re-button--primary"
                          disabled={!/^\d{6}$/.test(replyToCode)||replyToFetcher.state!=="idle"}
                          onClick={verifyReplyToCode}>Verify inbox</button>
                      </div>
                    ):null}
                    {replyToFetcher.data?.error?<p className="re-test-error" role="alert">{replyToFetcher.data.error}</p>:null}
                    {replyToFetcher.data?.message?<p className="re-test-success" role="status">{replyToFetcher.data.message}</p>:null}
                    <details className="re-advanced">
                      <summary>More sender settings</summary>
                      <Field label="From display name" value={settings.senderName} onChange={value=>update("senderName",value)} maxLength={100}
                        hint="The name customers see beside your sending address in their inbox. This does not control where replies are delivered."/>
                    </details>
                  </section>
                </>
              ):null}

              {hiddenTypes.map(type=>{
                const hidden=TEMPLATE_FIELDS[type];
                return <div key={type+"-hidden"}>
                  <input type="hidden" name={String(hidden.subject)} value={String(settings[hidden.subject])}/>
                  <input type="hidden" name={String(hidden.headline)} value={String(settings[hidden.headline])}/>
                  <input type="hidden" name={String(hidden.message)} value={String(settings[hidden.message])}/>
                  <input type="hidden" name={String(hidden.cta)} value={String(settings[hidden.cta])}/>
                </div>;
              })}
              {!(custom&&templateType==="expiry")?<input type="hidden" name="expiryReminderEnabled" value={String(settings.expiryReminderEnabled)}/>:<input type="hidden" name="expiryReminderEnabled" value={String(settings.expiryReminderEnabled)}/>}
              {settings.expiryReminderDays.map(day=><input type="hidden" key={"expiry-day-"+day} name="expiryReminderDays" value={String(day)}/> )}

              <div className="re-actions">
                <span className={dirty?"re-dirty":"re-clean"}>{dirty?"● Unsaved changes":"All changes saved"}</span>
                <div>
                  <button type="button" className="re-button" onClick={()=>setSettings({...DEFAULT_SETTINGS,expiryReminderDays:[7,1]})}>Reset to default</button>
                  <button type="submit" className="re-button re-button--primary" disabled={!dirty||saving}>{saving?"Saving…":"Save changes"}</button>
                </div>
              </div>
            </fetcher.Form>

            <details className="re-test">
              <summary>Send a test email</summary>
              <p>Send a sample to an inbox you can access. Test sending never issues credit or changes customer transactions. Provider acceptance does not guarantee final delivery; an invalid or unavailable mailbox may bounce.</p>
              <testFetcher.Form method="post" action="/api/email-preview" className="re-test-grid">
                <input type="hidden" name="submissionId" value={submissionId}/>
                <label className="re-field"><span>Send to (your test inbox)</span>
                  <input type="email" name="recipient" value={testRecipient} maxLength={254} required placeholder="you@example.com"
                    onChange={event=>setTestRecipient(event.currentTarget.value)}/>
                </label>
                <label className="re-field"><span>Email type</span>
                  <select value={testType} name="type" onChange={event=>setTestType(event.currentTarget.value as typeof testType)}>
                    <option value="issued">Credit issued</option><option value="expiring">Expiry reminder</option><option value="reversed">Refund adjustment</option>
                  </select>
                </label>
                <button type="submit" className="re-button re-button--primary"
                  disabled={!custom||!settings.emailNotificationsEnabled||!data.customEmailEntitled||!data.emailProviderConfigured||!submissionId||testFetcher.state!=="idle"||dirty}>
                  {testFetcher.state!=="idle"?"Sending…":"Send test"}
                </button>
              </testFetcher.Form>
              {!data.emailProviderConfigured?<p className="re-hint">Test sending is unavailable until email delivery is configured.</p>:null}
              {!data.customEmailEntitled?<p className="re-hint">Custom email tests require an eligible paid plan. <a href={data.billingUrl} target="_top" rel="noreferrer">View plans</a>.</p>:null}
              {dirty?<p className="re-hint">Save your changes before sending a test, so the latest saved template is used.</p>:null}
              {testFetcher.data?.error?<p className="re-test-error" role="alert">{testFetcher.data.error}</p>:null}
              {testFetcher.data?.message?<p className="re-test-success" role="status">{testFetcher.data.message}</p>:null}
            </details>
          </section>

          <aside className="re-preview" aria-label="Email preview">
            <div className="re-preview-heading">
              <div><h3>Email preview</h3><p>{label}</p></div>
              <div className="re-device" role="group" aria-label="Preview device">
                <button type="button" aria-pressed={device==="desktop"} onClick={()=>setDevice("desktop")}>▣ Desktop</button>
                <button type="button" aria-pressed={device==="mobile"} onClick={()=>setDevice("mobile")}>▯ Mobile</button>
              </div>
            </div>
            <span className="re-sample">SAMPLE EMAIL · CUSTOMER, ORDER, CREDIT AND DATE VALUES ARE ILLUSTRATIVE</span>
            {custom?(
              <>
                <div className="re-subject"><strong>Subject:</strong> {preview.subject}</div>
                <div className={"re-email"+(device==="mobile"?" re-email--mobile":"")}>
                  <div className="re-email-brand">
                    {settings.logoUrl&&/^https:\/\//i.test(settings.logoUrl)?<img src={settings.logoUrl} alt="Store logo"/>:<span className="re-brand-mark">P</span>}
                    <strong>{settings.senderName||PREVIEW_VALUES.shop_name}</strong>
                  </div>
                  <div className="re-email-main">
                    <span className="re-gift" aria-hidden="true">♧</span>
                    <h4>{preview.headline}</h4>
                    <p className="re-greeting">Hi John,</p>
                    <p className="re-message">{preview.message}</p>
                    {templateType==="issued"?(
                      <>
                        <div className="re-email-summary">
                          <div><span>Store credit added</span><strong>{PREVIEW_VALUES.credit_amount}</strong></div>
                          <div><span>Current store credit balance</span><strong>{PREVIEW_VALUES.store_credit_balance}</strong></div>
                          <div><span>Use this reward by</span><strong>{PREVIEW_VALUES.expiry_date}</strong></div>
                        </div>
                      </>
                    ):null}
                    <span className="re-cta" style={{background:settings.accentColor}}>{preview.button||"Shop now"}</span>
                  </div>
                  <div className="re-email-foot">{settings.footerText||"You received this email because a reward was added to your account."}</div>
                </div>
                <p className="re-preview-note">Preview updates instantly. Live amounts, balances and expiry dates are added when the email is sent.</p>
              </>
            ):(
              <div className="re-native-preview">
                <strong>{templateType==="issued"?"Default store-credit email":templateType==="expiry"?"No native expiry reminder":"No native refund-adjustment email"}</strong>
                <p>{nativeNote}</p>
              </div>
            )}
          </aside>
        </div>
      </main>
    </s-page>
  );
}
export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);
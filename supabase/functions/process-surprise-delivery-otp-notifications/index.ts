/**
 * Rewario — internal Surprise delivery OTP notification dispatcher.
 * Processes only encrypted OTP outbox records and approved production routes.
 */
import { createSupabaseServiceRoleClient } from "../_shared/supabase.ts";
import { createTermiiSmsAdapter } from "../_shared/notification-providers/termii.ts";
import { createMetaWhatsAppAdapter } from "../_shared/notification-providers/meta-whatsapp.ts";
import { createResendEmailAdapter } from "../_shared/notification-providers/resend.ts";

type Channel = "sms" | "whatsapp" | "email";
type ProviderCode = "termii" | "meta_whatsapp" | "resend";
function env(name:string):string {
  const value=Deno.env.get(name)?.trim()??"";
  if(!value) throw new Error("OTP notification service is not configured.");
  return value;
}
function json(value:Record<string,unknown>,status=200):Response {
  return new Response(JSON.stringify(value),{status,headers:{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store","X-Content-Type-Options":"nosniff"}});
}
function secret(name:string):string {
  if(!/^[A-Z][A-Z0-9_]{2,80}$/.test(name)) throw new Error("Notification route secret reference is invalid.");
  return env(name);
}
function decodeOtp(ciphertext:string):Promise<string> {
  return (async()=>{
    const keyBytes=Uint8Array.from(atob(env("SURPRISE_DELIVERY_OTP_ENCRYPTION_KEY")),c=>c.charCodeAt(0));
    const packed=Uint8Array.from(atob(ciphertext),c=>c.charCodeAt(0));
    if(keyBytes.length!==32||packed.length<29) throw new Error("Encrypted OTP payload is invalid.");
    const key=await crypto.subtle.importKey("raw",keyBytes,{name:"AES-GCM"},false,["decrypt"]);
    const plain=await crypto.subtle.decrypt({name:"AES-GCM",iv:packed.slice(0,12)},key,packed.slice(12));
    const value=new TextDecoder().decode(plain);
    if(!/^\d{6}$/.test(value)) throw new Error("Encrypted OTP payload is invalid.");
    return value;
  })();
}
async function primaryRoute(service:ReturnType<typeof createSupabaseServiceRoleClient>,channel:Channel) {
  const route=await service.from("notification_provider_configs")
    .select("id,provider_id,secret_reference,sender_identifier,configuration")
    .eq("country_code","NG").eq("channel",channel).eq("environment","production")
    .eq("is_active",true).eq("is_primary",true).maybeSingle();
  if(route.error||!route.data) throw new Error("No active primary production notification route.");
  const provider=await service.from("notification_providers")
    .select("provider_code,is_active,is_test_mode").eq("id",route.data.provider_id).maybeSingle();
  if(provider.error||!provider.data||provider.data.is_active!==true||provider.data.is_test_mode!==false) throw new Error("The configured provider is not enabled for production.");
  return {...route.data,provider_code:provider.data.provider_code as ProviderCode};
}
async function deliver(service:ReturnType<typeof createSupabaseServiceRoleClient>,channel:Channel,to:string,otp:string,idempotencyKey:string) {
  const route=await primaryRoute(service,channel);
  const config=route.configuration??{};
  if(channel==="sms"&&route.provider_code==="termii") {
    if(route.secret_reference!=="TERMII_API_KEY"||route.sender_identifier!=="TERMII_SENDER_ID"||config.from_secret_name!=="TERMII_FROM"||config.api_base_url!=="https://api.ng.termii.com") throw new Error("Approved Termii route configuration is invalid.");
    const adapter=createTermiiSmsAdapter({apiKey:secret("TERMII_API_KEY"),senderId:secret("TERMII_SENDER_ID"),from:secret("TERMII_FROM"),apiBaseUrl:"https://api.ng.termii.com"});
    return await adapter.send({to,message:"Your Rewario delivery confirmation code is "+otp+". It expires in 10 minutes. Do not share it. Keep this message as your delivery receipt."});
  }
  if(channel==="whatsapp"&&route.provider_code==="meta_whatsapp") {
    if(route.secret_reference!=="META_WHATSAPP_ACCESS_TOKEN"||route.sender_identifier!=="META_WHATSAPP_PHONE_NUMBER_ID"||config.graph_api_version_secret_name!=="META_GRAPH_API_VERSION"||config.template_approved!==true||typeof config.approved_template_name!=="string"||typeof config.template_language_code!=="string") throw new Error("An approved Rewario delivery OTP WhatsApp template is not configured.");
    const adapter=createMetaWhatsAppAdapter({accessToken:secret("META_WHATSAPP_ACCESS_TOKEN"),phoneNumberId:secret("META_WHATSAPP_PHONE_NUMBER_ID"),graphApiVersion:secret("META_GRAPH_API_VERSION")});
    return await adapter.sendTemplate({to,templateName:config.approved_template_name,languageCode:config.template_language_code,bodyParameters:[{type:"text",text:otp},{type:"text",text:"10 minutes"}]});
  }
  if(channel==="email"&&route.provider_code==="resend") {
    if(route.secret_reference!=="RESEND_API_KEY"||route.sender_identifier!=="RESEND_FROM_EMAIL") throw new Error("Approved Resend route configuration is invalid.");
    const adapter=createResendEmailAdapter({apiKey:secret("RESEND_API_KEY"),from:secret("RESEND_FROM_EMAIL")});
    const html="<div style=\"font-family:Arial,sans-serif;line-height:1.6;color:#171114\"><h2 style=\"color:#720D25\">Your Rewario Surprise delivery code</h2><p>Your delivery agent is preparing to hand over your gift.</p><p style=\"font-size:24px;font-weight:bold;letter-spacing:5px\">"+otp+"</p><p>This code expires in 10 minutes. Do not share it with anyone. Keep this email as your delivery receipt and access proof.</p><p>— Rewario</p></div>";
    return await adapter.send({to,subject:"Your Rewario Surprise delivery code",html,text:"Your Rewario delivery confirmation code is "+otp+". It expires in 10 minutes. Do not share it. Keep this email as your delivery receipt and access proof.",idempotencyKey});
  }
  throw new Error("The selected channel has no compatible approved production provider.");
}
Deno.serve(async(request)=>{
  if(request.method!=="POST") return json({success:false,message:"Method not allowed."},405);
  const expected=env("SURPRISE_DELIVERY_OTP_WORKER_SECRET");
  const supplied=request.headers.get("x-rewario-worker-secret")??"";
  const [a,b]=await Promise.all([crypto.subtle.digest("SHA-256",new TextEncoder().encode(expected)),crypto.subtle.digest("SHA-256",new TextEncoder().encode(supplied))]);
  const aa=new Uint8Array(a),bb=new Uint8Array(b);let diff=0;for(let i=0;i<aa.length;i++)diff|=aa[i]^bb[i];
  if(diff!==0) return json({success:false,message:"Unauthorized."},401);
  const service=createSupabaseServiceRoleClient();
  const due=await service.from("surprise_delivery_otp_notifications")
    .select("id,challenge_id,channel,recipient_contact,idempotency_key,attempt_count")
    .in("delivery_status",["pending","failed"]).lte("next_attempt_at",new Date().toISOString())
    .lt("attempt_count",8).order("created_at",{ascending:true}).limit(30);
  if(due.error) return json({success:false,message:"Notification queue could not be read."},500);
  let sent=0,failed=0,skipped=0;
  for(const row of due.data??[]) {
    const claim=await service.from("surprise_delivery_otp_notifications")
      .update({delivery_status:"processing",attempt_count:row.attempt_count+1})
      .eq("id",row.id).in("delivery_status",["pending","failed"])
      .select("id").maybeSingle();
    if(claim.error||!claim.data){skipped++;continue;}
    const challenge=await service.from("surprise_delivery_otp_challenges")
      .select("otp_ciphertext,encryption_key_version,expires_at,consumed_at,invalidated_at")
      .eq("id",row.challenge_id).maybeSingle();
    if(challenge.error||!challenge.data||!challenge.data.otp_ciphertext||challenge.data.encryption_key_version!=="v1"||challenge.data.consumed_at||challenge.data.invalidated_at||Date.parse(challenge.data.expires_at)<=Date.now()) {
      await service.from("surprise_delivery_otp_notifications").update({delivery_status:"suppressed",last_error_code:"CHALLENGE_NOT_ACTIVE"}).eq("id",row.id);
      skipped++;continue;
    }
    try {
      const otp=await decodeOtp(challenge.data.otp_ciphertext);
      const result=await deliver(service,row.channel as Channel,row.recipient_contact,otp,row.idempotency_key);
      await service.from("surprise_delivery_otp_notifications").update({delivery_status:"sent",provider_reference:result.providerMessageId,sent_at:new Date().toISOString(),last_error_code:null}).eq("id",row.id);
      sent++;
    } catch(error) {
      const code=error instanceof Error&&"code" in error?String((error as {code:unknown}).code):"PROVIDER_DELIVERY_FAILED";
      await service.from("surprise_delivery_otp_notifications").update({
        delivery_status:row.attempt_count+1>=8?"failed":"pending",
        last_error_code:code.slice(0,80),
        next_attempt_at:new Date(Date.now()+Math.min(3600,30*2**row.attempt_count)*1000).toISOString()
      }).eq("id",row.id);
      failed++;
    }
  }
  return json({success:true,data:{processed:sent+failed+skipped,sent,failed,skipped}});
});

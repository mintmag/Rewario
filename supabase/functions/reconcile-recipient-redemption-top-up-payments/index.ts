/**
 * Rewario — stale recipient top-up checkout reconciliation.
 *
 * Internal worker only. It verifies each transaction directly with its
 * original provider. Pending, missing, malformed or unavailable provider
 * states are never treated as failures and never release gift reservations.
 */
import { createSupabaseServiceRoleClient } from "../_shared/supabase.ts";
import { createPaystackAdapter } from "../_shared/payment-providers/paystack.ts";
import { createFlutterwaveAdapter } from "../_shared/payment-providers/flutterwave.ts";

type Payment = {
  id:string; user_id:string; provider_id:string; amount_minor:string|number;
  currency_code:string; currency_exponent:number; status:string;
  merchant_reference:string; provider_reference:string|null;
  customer_email:string|null; payment_purpose:string;
  related_entity_type:string|null; related_entity_id:string|null;
  created_at:string;
};
type Provider = { provider_code:string };
const MIN_AGE_MINUTES=30;
const BATCH_LIMIT=25;

function json(body:Record<string,unknown>,status=200):Response {
  return new Response(JSON.stringify(body),{status,headers:{
    "content-type":"application/json; charset=utf-8","cache-control":"no-store",
    "x-content-type-options":"nosniff","referrer-policy":"no-referrer"
  }});
}
function env(name:string):string {
  const value=Deno.env.get(name)?.trim()??"";
  if(!value)throw new Error("Required internal worker configuration is missing.");
  return value;
}
async function constantTimeMatch(left:string,right:string):Promise<boolean>{
  const enc=new TextEncoder();
  const [a,b]=await Promise.all([crypto.subtle.digest("SHA-256",enc.encode(left)),crypto.subtle.digest("SHA-256",enc.encode(right))]);
  const aa=new Uint8Array(a),bb=new Uint8Array(b);let diff=0;
  for(let i=0;i<aa.length;i++)diff|=aa[i]^bb[i];
  return diff===0;
}
function safeId(value:number):string{
  if(!Number.isSafeInteger(value)||value<=0)throw new Error("Provider transaction identifier is invalid.");
  return String(value);
}
async function reconcileOne(service:ReturnType<typeof createSupabaseServiceRoleClient>,payment:Payment){
  if(payment.payment_purpose!=="redemption_top_up"||
     payment.related_entity_type!=="gift_redemption_top_up"||
     !payment.related_entity_id||!payment.provider_reference||
     payment.provider_reference!==payment.merchant_reference||
     payment.currency_code.trim()!=="NGN"||payment.currency_exponent!==2||
     !payment.customer_email)return "held_invalid_identity";

  const checkout=await service.rpc("is_payment_checkout_initialized",{
    p_payment_id:payment.id,
    p_provider_code:"paystack", // Rechecked with the actual provider below; a mismatch is held.
    p_provider_reference:payment.provider_reference
  });
  const providerResult=await service.from("payment_providers").select("provider_code").eq("id",payment.provider_id).maybeSingle();
  if(providerResult.error||!providerResult.data)return "held_provider_unavailable";
  const provider=(providerResult.data as Provider).provider_code;
  const checkoutState=provider==="paystack"?checkout:await service.rpc("is_payment_checkout_initialized",{
    p_payment_id:payment.id,p_provider_code:provider,p_provider_reference:payment.provider_reference
  });
  if(checkoutState.error||checkoutState.data!==true)return "held_checkout_not_initialized";
  if(!["paystack","flutterwave"].includes(provider))return "held_unsupported_provider";

  let status:string,amountMinor:bigint,currency:string,email:string|null,providerTransactionId:string;
  try{
    if(provider==="paystack"){
      const verified=await createPaystackAdapter().verify(payment.provider_reference);
      status=verified.status.toLowerCase();
      amountMinor=BigInt(verified.amount);
      currency=verified.currency;
      email=verified.customerEmail;
      providerTransactionId=safeId(verified.id);
    }else{
      const verified=await createFlutterwaveAdapter().verifyByReference(payment.provider_reference);
      status=verified.status.toLowerCase();
      amountMinor=verified.amountMinor;
      currency=verified.currency;
      email=verified.customerEmail;
      providerTransactionId=safeId(verified.id);
    }
  }catch{
    return "held_provider_verification_unavailable";
  }

  if(amountMinor!==BigInt(String(payment.amount_minor))||
     currency.trim().toUpperCase()!=="NGN"||
     email?.trim().toLowerCase()!==payment.customer_email.trim().toLowerCase())
    return "held_provider_identity_mismatch";

  const common={
    p_payment_transaction_id:payment.id,
    p_verified_reference:payment.provider_reference,
    p_verified_amount_minor:amountMinor.toString(),
    p_verified_currency:"NGN",
    p_verified_customer_email:email!.trim().toLowerCase(),
    p_provider_transaction_id:providerTransactionId
  };
  if(status==="success"||status==="successful"){
    const result=await service.rpc(provider==="paystack"
      ?"confirm_paystack_redemption_top_up_payment"
      :"confirm_flutterwave_redemption_top_up_payment",common);
    if(result.error) return "held_success_settlement_requires_review";
    return "settled_success";
  }
  if(["failed","cancelled","canceled","expired"].includes(status)){
    const result=await service.rpc(provider==="paystack"
      ?"fail_paystack_redemption_top_up_payment"
      :"fail_flutterwave_redemption_top_up_payment",{
        ...common,p_failure_reason:"provider_"+status
      });
    if(result.error)return "held_failure_release_requires_review";
    return "released_verified_failure";
  }
  return "held_provider_nonterminal";
}

Deno.serve(async(request)=>{
  if(request.method!=="POST")return json({success:false,message:"Method not allowed."},405);
  const expected=env("REDEMPTION_TOP_UP_RECONCILIATION_SECRET");
  const supplied=request.headers.get("x-rewario-reconciliation-secret")??"";
  if(!supplied||!await constantTimeMatch(supplied,expected))return json({success:false,message:"Unauthorized."},401);
  const raw=await request.text();
  if(raw.length>1024)return json({success:false,message:"Request body is too large."},413);
  if(raw.trim()&&raw.trim()!=="{}")return json({success:false,message:"Only an empty JSON object is accepted."},400);

  const service=createSupabaseServiceRoleClient();
  const cutoff=new Date(Date.now()-MIN_AGE_MINUTES*60_000).toISOString();
  const result=await service.from("payment_transactions")
    .select("id,user_id,provider_id,amount_minor,currency_code,currency_exponent,status,merchant_reference,provider_reference,customer_email,payment_purpose,related_entity_type,related_entity_id,created_at")
    .eq("payment_purpose","redemption_top_up")
    .in("status",["pending","processing"])
    .lt("created_at",cutoff)
    .order("created_at",{ascending:true})
    .limit(BATCH_LIMIT);
  if(result.error)return json({success:false,message:"Stale recipient payments could not be loaded."},503);
  const counts:Record<string,number>={};
  for(const row of (result.data??[]) as Payment[]){
    const outcome=await reconcileOne(service,row);
    counts[outcome]=(counts[outcome]??0)+1;
  }
  return json({success:true,checked:(result.data??[]).length,minimum_age_minutes:MIN_AGE_MINUTES,batch_limit:BATCH_LIMIT,outcomes:counts});
});

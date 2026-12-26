/**
 * Recipient-funded shortfall checkout.
 * The database switch is intentionally OFF until both provider webhooks and
 * fulfilment reconciliation are released and verified.
 */
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { createPaystackAdapter } from "../_shared/payment-providers/paystack.ts";
import { createFlutterwaveAdapter, isFlutterwaveCheckoutUrl } from "../_shared/payment-providers/flutterwave.ts";
import { isPaystackCheckoutUrl } from "../_shared/payment-validation.ts";
import { isPaymentAdapterRegistered } from "../_shared/payment-adapter-registry.ts";
import { parseJsonRequest, ValidationError } from "../_shared/validation.ts";
import { errorResponse, jsonResponse, serviceUnavailableResponse } from "../_shared/response.ts";

const POLICY: RateLimitPolicy = { name: "recipient-redemption-top-up-payment", limit: 4, windowSeconds: 900 };
const METHODS = new Set(["card","bank_transfer","bank_account","ussd","mobile_money","other"]);
type Payment = {
  id:string; user_id:string; provider_id:string; provider_config_id:string;
  amount_minor:string|number; currency_code:string; currency_exponent:number;
  payment_method:string; status:string; merchant_reference:string;
  provider_reference:string|null; customer_email:string|null;
  payment_purpose:string; related_entity_type:string|null; related_entity_id:string|null;
};

function env(name:string):string|undefined { try{return Deno.env.get(name)?.trim()||undefined;}catch{return undefined;} }
function validHttps(value:string|undefined):string|undefined {
  if(!value)return undefined;
  const u=new URL(value);
  if(u.protocol!=="https:"||u.username||u.password)throw new Error("Payment redirect configuration must be a credential-free HTTPS URL.");
  return value;
}
function channels(value:unknown):string[]|undefined {
  if(!value||typeof value!=="object"||Array.isArray(value))return undefined;
  const list=(value as Record<string,unknown>).channels;
  if(!Array.isArray(list))return undefined;
  const allowed=new Set(["card","bank","ussd","qr","mobile_money","bank_transfer"]);
  const result=[...new Set(list.filter((x):x is string=>typeof x==="string"&&allowed.has(x)))];
  return result.length?result:undefined;
}
const handler=createEdgeHandler(async(request,context)=>{
  const body=await parseJsonRequest(request,4096) as Record<string,unknown>;
  if(!body||typeof body!=="object"||Array.isArray(body)||Object.keys(body).some(k=>!["quote_id","payment_method","provider"].includes(k)))
    throw new ValidationError("The payment request contains unsupported fields.");
  const quoteId=typeof body.quote_id==="string"?body.quote_id.trim():"";
  const method=typeof body.payment_method==="string"?body.payment_method.trim():"";
  const requestedProvider=typeof body.provider==="string"?body.provider.trim().toLowerCase():null;
  if(!/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(quoteId)||!METHODS.has(method))
    throw new ValidationError("Provide an approved quote and supported payment method.");
  if(requestedProvider!==null&&!["paystack","flutterwave"].includes(requestedProvider))
    throw new ValidationError("Select Paystack or Flutterwave.");
  const key=request.headers.get("Idempotency-Key")?.trim()||"";
  if(!/^[A-Za-z0-9._:-]{16,200}$/.test(key))throw new ValidationError("A unique Idempotency-Key header is required.");

  const userClient=createSupabaseUserClient(request);
  const user=await requireAuthenticatedUser(request,userClient);
  if(!user.email||!user.email_confirmed_at)
    return errorResponse("Verify your Rewario email before paying an approved shortfall.",{status:403,code:"RECIPIENT_EMAIL_VERIFICATION_REQUIRED",requestId:context.requestId});

  const service=createSupabaseServiceRoleClient();
  const rate=createSupabaseRateLimitStore(service);
  await requireRateLimit({policy:POLICY,identifier:getRequestIpIdentifier(request)+":user:"+user.id,store:rate});
  const contextResult=await service.rpc("get_recipient_redemption_top_up_checkout_context",{p_quote_id:quoteId,p_recipient_user_id:user.id});
  if(contextResult.error||!contextResult.data)
    return errorResponse("The approved recipient quote is unavailable or expired.",{status:409,code:"RECIPIENT_TOP_UP_QUOTE_UNAVAILABLE",requestId:context.requestId});
  const quote=contextResult.data as Record<string,unknown>;
  if(quote.checkout_enabled!==true)
    return serviceUnavailableResponse("Your approval is safely recorded, but additional-payment checkout is not enabled yet. No payment has been started.",{requestId:context.requestId,cacheControl:"no-store"});
  if(quote.status!=="approved"&&quote.status!=="checkout_pending")
    throw new ValidationError("This quote is not ready for payment.");

  const redirect=validHttps(env("FLUTTERWAVE_REDIRECT_URL"));
  const paystackCallback=validHttps(env("PAYSTACK_CALLBACK_URL"));
  const countryResult=await service.from("digital_gifts").select("country_id").eq("id",String(quote.gift_id)).maybeSingle();
  if(countryResult.error||!countryResult.data)throw new Error("The gift's payment country could not be verified.");
  let configQuery=service.from("payment_provider_configs")
    .select("id,provider_id,public_config,minimum_amount_minor,maximum_amount_minor")
    .eq("country_id",countryResult.data.country_id).eq("currency_code","NGN")
    .eq("payment_method",method).eq("is_enabled",true).eq("maintenance_mode",false);
  if(requestedProvider){
    const provider=await service.from("payment_providers").select("id").eq("provider_code",requestedProvider).maybeSingle();
    if(provider.error||!provider.data)throw new ValidationError("The selected payment provider is not registered.");
    configQuery=configQuery.eq("provider_id",provider.data.id);
  }else{
    configQuery=configQuery.eq("is_primary",true);
  }
  const configResult=await configQuery.order("priority",{ascending:true}).limit(1).maybeSingle();
  if(configResult.error||!configResult.data)throw new ValidationError("No active payment route is configured for this method.");
  const providerResult=await service.from("payment_providers").select("id,provider_code,is_active,maintenance_mode,supports_collections").eq("id",configResult.data.provider_id).maybeSingle();
  if(providerResult.error||!providerResult.data||!providerResult.data.is_active||providerResult.data.maintenance_mode||!providerResult.data.supports_collections)
    throw new ValidationError("The selected payment provider is unavailable.");
  const providerCode=String(providerResult.data.provider_code);
  if(!["paystack","flutterwave"].includes(providerCode)||!isPaymentAdapterRegistered(providerCode))
    throw new ValidationError("The selected payment adapter is unavailable.");
  const amount=BigInt(String(quote.shortfall_minor));
  if(amount<=0n)throw new ValidationError("The approved shortfall is invalid.");
  if(configResult.data.minimum_amount_minor!==null&&amount<BigInt(String(configResult.data.minimum_amount_minor)))throw new ValidationError("The shortfall is below this payment method's minimum.");
  if(configResult.data.maximum_amount_minor!==null&&amount>BigInt(String(configResult.data.maximum_amount_minor)))throw new ValidationError("The shortfall exceeds this payment method's maximum.");

  const reservation=await service.rpc("reserve_recipient_redemption_top_up_payment",{
    p_quote_id:quoteId,p_recipient_user_id:user.id,p_provider_config_id:configResult.data.id,
    p_payment_method:method,p_idempotency_key:key,p_customer_email:user.email.toLowerCase()
  });
  if(reservation.error||!reservation.data)throw new Error("The recipient payment could not be reserved safely.");
  const payment=reservation.data as Payment;
  if(payment.user_id!==user.id||payment.provider_id!==providerResult.data.id||
     payment.provider_config_id!==configResult.data.id||payment.payment_method!==method||
     payment.payment_purpose!=="redemption_top_up"||
     payment.related_entity_type!=="gift_redemption_top_up"||payment.related_entity_id!==quoteId||
     String(payment.amount_minor)!==String(quote.shortfall_minor)||payment.currency_code.trim()!=="NGN"||
     payment.customer_email?.toLowerCase()!==user.email.toLowerCase())
    throw new Error("The reserved payment does not match the approved recipient quote.");

  const providerReference=payment.provider_reference||payment.merchant_reference;
  if(!payment.provider_reference){
    const upd=await service.from("payment_transactions").update({provider_reference:providerReference}).eq("id",payment.id).is("provider_reference",null).select("id").maybeSingle();
    if(upd.error||!upd.data)throw new Error("The provider reference could not be safely assigned.");
  }
  if(payment.status==="created"){
    const upd=await service.from("payment_transactions").update({status:"pending"}).eq("id",payment.id).eq("status","created").select("id").maybeSingle();
    if(upd.error||!upd.data)throw new Error("The payment could not enter its pending state.");
  }
  const token=crypto.randomUUID();
  const claimed=await service.rpc("claim_payment_checkout_initialization",{p_payment_id:payment.id,p_claim_token:token,p_lease_seconds:90});
  if(claimed.error||!claimed.data)throw new Error("The durable checkout state could not be claimed.");
  const state=(Array.isArray(claimed.data)?claimed.data[0]:claimed.data) as Record<string,unknown>;
  let checkoutUrl=typeof state.checkout_url==="string"?state.checkout_url:null;
  if(state.initialization_status==="ready"){
    const valid=providerCode==="paystack"?isPaystackCheckoutUrl(checkoutUrl):isFlutterwaveCheckoutUrl(checkoutUrl);
    if(!valid)throw new Error("The saved checkout URL failed provider validation.");
  }else if(state.initialization_status==="initializing"&&state.claim_token===token){
    try{
      if(providerCode==="paystack"){
        const checkout=await createPaystackAdapter().initialize({
          reference:String(state.provider_reference),email:user.email.toLowerCase(),amountMinor:amount,currency:"NGN",
          callbackUrl:paystackCallback,channels:channels(configResult.data.public_config),
          metadata:{rewario_payment_id:payment.id,rewario_quote_id:quoteId,rewario_reference:payment.merchant_reference}
        });
        checkoutUrl=checkout.authorizationUrl;
      }else{
        if(!redirect)throw new Error("Flutterwave redirect URL is not configured.");
        const checkout=await createFlutterwaveAdapter().initialize({
          reference:String(state.provider_reference),email:user.email.toLowerCase(),amountMinor:amount,currency:"NGN",redirectUrl:redirect,
          metadata:{rewario_payment_id:payment.id,rewario_quote_id:quoteId,rewario_reference:payment.merchant_reference}
        });
        checkoutUrl=checkout.checkoutUrl;
      }
      const saved=await service.rpc("complete_payment_checkout_initialization",{p_payment_id:payment.id,p_claim_token:token,p_checkout_url:checkoutUrl});
      if(saved.error||saved.data!==true)throw new Error("The checkout session could not be durably saved.");
    }catch{
      await service.rpc("mark_payment_checkout_initialization_unknown",{p_payment_id:payment.id,p_claim_token:token,p_error_code:"top_up_checkout_initialization_ambiguous"});
      return jsonResponse({success:false,message:"The payment provider's checkout result is uncertain. Do not retry or start another payment; contact Rewario support.",data:{payment_transaction_id:payment.id,checkout_initialization:"unknown"},requestId:context.requestId},{status:202,requestId:context.requestId});
    }
  }else{
    return jsonResponse({success:false,message:"Checkout is already being prepared or needs support reconciliation. Do not start another payment.",data:{payment_transaction_id:payment.id,checkout_initialization:state.initialization_status},requestId:context.requestId},{status:202,requestId:context.requestId});
  }
  if(!checkoutUrl)throw new Error("The provider checkout URL is unavailable.");
  return jsonResponse({success:true,message:"Your secure additional-payment checkout is ready.",data:{
    payment_transaction_id:payment.id,reference:payment.merchant_reference,amount_minor:String(payment.amount_minor),
    currency:payment.currency_code.trim(),provider:providerCode,checkout_url:checkoutUrl
  },requestId:context.requestId});
},{functionName:"create-recipient-redemption-top-up-payment",allowedMethods:["POST"]});
Deno.serve(handler);

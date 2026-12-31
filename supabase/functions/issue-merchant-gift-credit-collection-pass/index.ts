/** Issues a one-time collection code to the recipient after the merchant marks a Credits redemption ready. */
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { createSupabaseServiceRoleClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { hashMerchantGiftCollectionPass } from "../_shared/gift-credentials.ts";
import { sha256Hex } from "../_shared/security.ts";
import { parseJsonRequest, assertObject, ValidationError } from "../_shared/validation.ts";
import { badRequestResponse, successResponse } from "../_shared/response.ts";

const POLICY:RateLimitPolicy={name:"merchant-credits-collection-pass",limit:8,windowSeconds:900};
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function pepper():string{
 const value=Deno.env.get("GIFT_CREDENTIAL_HASH_PEPPER")?.trim()??"";
 if(new TextEncoder().encode(value).length<32) throw new Error("Gift credential verification is not configured.");
 return value;
}
function code():string{
 const range=100_000_000,limit=0x1_0000_0000-(0x1_0000_0000%range),sample=new Uint32Array(1);
 while(true){crypto.getRandomValues(sample);if(sample[0]<limit)return String(sample[0]%range).padStart(8,"0");}
}
const handler=createEdgeHandler(async(request,context)=>{
 const body=await parseJsonRequest(request,2048);assertObject(body);
 if(Object.keys(body).some(k=>!["gift_reference","order_id","access_token"].includes(k)))
  throw new ValidationError("The collection pass request contains unsupported fields.");
 const giftReference=typeof body.gift_reference==="string"?body.gift_reference.trim().toUpperCase():"";
 const orderId=typeof body.order_id==="string"?body.order_id.trim():"";
 const token=typeof body.access_token==="string"?body.access_token.trim():"";
 if(!/^RW[A-Z0-9]{8,98}$/.test(giftReference)||!UUID.test(orderId)||!/^[A-Za-z0-9_-]{40,64}$/.test(token))
  throw new ValidationError("A valid recipient redemption session is required.");
 const service=createSupabaseServiceRoleClient();
 await requireRateLimit({policy:POLICY,identifier:getRequestIpIdentifier(request)+":gift:"+giftReference,store:createSupabaseRateLimitStore(service)});
 const gift=await service.from("digital_gifts").select("id").eq("gift_reference",giftReference).maybeSingle();
 if(gift.error||!gift.data) return badRequestResponse("The gift redemption session could not be verified.",{requestId:context.requestId});
 const value=code(),expiresAt=new Date(Date.now()+10*60*1000).toISOString();
 const result=await service.rpc("issue_merchant_gift_credit_collection_pass_atomic",{
  p_order_id:orderId,p_gift_id:gift.data.id,p_access_token_hash:await sha256Hex(token),
  p_collection_pass_hash:await hashMerchantGiftCollectionPass(gift.data.id,orderId,value,pepper()),p_expires_at:expiresAt,
 });
 if(result.error||!result.data){
  const codeValue=(result.error as {code?:string}|null)?.code;
  if(codeValue==="42501"||codeValue==="55000") return badRequestResponse("The order is not ready for collection or your recipient session has expired. Refresh the gift and try again.",{requestId:context.requestId});
  throw new Error("The collection pass could not be issued.");
 }
 return successResponse({collection_code:value,expires_at:expiresAt,order_id:orderId},
  "Your one-time merchant collection code is ready. Show it to the merchant in person; it expires in 10 minutes.",
  {requestId:context.requestId,cacheControl:"no-store"});
},{functionName:"issue-merchant-gift-credit-collection-pass",allowedMethods:["POST"]});
Deno.serve(handler);

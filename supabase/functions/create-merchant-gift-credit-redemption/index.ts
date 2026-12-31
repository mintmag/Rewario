/** Public recipient endpoint: reserve a merchant product against an opened Rewario Credits gift. */
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { createSupabaseServiceRoleClient } from "../_shared/supabase.ts";
import { sha256Hex } from "../_shared/security.ts";
import { parseJsonRequest, assertObject, ValidationError } from "../_shared/validation.ts";
import { conflictResponse, createdResponse, notFoundResponse } from "../_shared/response.ts";

const IP_POLICY:RateLimitPolicy={name:"merchant-credits-redemption-ip",limit:20,windowSeconds:900};
const GIFT_POLICY:RateLimitPolicy={name:"merchant-credits-redemption-gift",limit:8,windowSeconds:900};
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TOKEN=/^[A-Za-z0-9_-]{40,64}$/;
const KEY=/^[A-Za-z0-9_-]{16,100}$/;

const handler=createEdgeHandler(async(request,context)=>{
 const body=await parseJsonRequest(request,2048);assertObject(body);
 if(Object.keys(body).some(k=>!["gift_reference","access_token","listing_id","city_id","amount_minor","idempotency_key"].includes(k)))
  throw new ValidationError("The merchant redemption request contains unsupported fields.");
 const giftReference=typeof body.gift_reference==="string"?body.gift_reference.trim().toUpperCase():"";
 const accessToken=typeof body.access_token==="string"?body.access_token.trim():"";
 const listingId=typeof body.listing_id==="string"?body.listing_id.trim():"";
 const cityId=typeof body.city_id==="string"?body.city_id.trim():"";
 const amount=typeof body.amount_minor==="number"?body.amount_minor:Number.NaN;
 const idempotencyKey=typeof body.idempotency_key==="string"?body.idempotency_key.trim():"";
 if(!/^RW[A-Z0-9]{8,98}$/.test(giftReference)||!TOKEN.test(accessToken)||!UUID.test(listingId)||!UUID.test(cityId)||
    !Number.isSafeInteger(amount)||amount<=0||!KEY.test(idempotencyKey))
  throw new ValidationError("Check the gift session, selected merchant product and amount.");
 const service=createSupabaseServiceRoleClient();
 const limiter=createSupabaseRateLimitStore(service),ip=getRequestIpIdentifier(request);
 await requireRateLimit({policy:IP_POLICY,identifier:ip,store:limiter});
 await requireRateLimit({policy:GIFT_POLICY,identifier:ip+":gift:"+giftReference,store:limiter});
 const gift=await service.from("digital_gifts").select("id").eq("gift_reference",giftReference).maybeSingle();
 if(gift.error) throw new Error("The gift redemption could not be checked.");
 if(!gift.data) return notFoundResponse("The gift or redemption session is unavailable.",{requestId:context.requestId});
 const result=await service.rpc("create_merchant_gift_credit_redemption_atomic",{
  p_gift_id:gift.data.id,p_access_token_hash:await sha256Hex(accessToken),
  p_listing_id:listingId,p_recipient_city_id:cityId,p_amount_minor:amount,p_idempotency_key:idempotencyKey,
 });
 if(result.error){
  const code=(result.error as {code?:string}).code;
  if(code==="55000") return conflictResponse("The selected merchant product, store or redemption session is no longer eligible. Refresh the available products and try again.",{requestId:context.requestId});
  if(code==="P0001"||code==="22023") return conflictResponse("The gift redemption request could not be accepted. Verify the gift session and available value.",{requestId:context.requestId});
  throw new Error("The merchant redemption reservation could not be recorded.");
 }
 if(!result.data) throw new Error("The merchant redemption reservation could not be recorded.");
 const data=result.data as Record<string,unknown>;
 return data.replayed===true
  ? createdResponse(data,"Your merchant redemption request is reserved. Your Rewario Credits will be deducted only after collection is confirmed.",{requestId:context.requestId})
  : createdResponse(data,"Your merchant redemption request has been sent to the merchant. Your Rewario Credits remain reserved, not spent, until collection is confirmed.",{requestId:context.requestId});
},{functionName:"create-merchant-gift-credit-redemption",allowedMethods:["POST"]});
Deno.serve(handler);

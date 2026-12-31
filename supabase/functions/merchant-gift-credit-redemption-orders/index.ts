/** Merchant tenant-scoped queue and lifecycle actions for Rewario Credits redemptions. */
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { hashMerchantGiftCollectionPass } from "../_shared/gift-credentials.ts";
import { parseJsonRequest, assertObject, requiredUuid, ValidationError } from "../_shared/validation.ts";
import { badRequestResponse, conflictResponse, successResponse } from "../_shared/response.ts";

const POLICY:RateLimitPolicy={name:"merchant-gift-credit-redemption-orders",limit:30,windowSeconds:900};
const OPERATORS=new Set(["merchant_owner","merchant_admin","store_manager"]);
const VIEWERS=new Set([...OPERATORS,"viewer"]);
function pepper():string{
 const value=Deno.env.get("GIFT_CREDENTIAL_HASH_PEPPER")?.trim()??"";
 if(new TextEncoder().encode(value).length<32) throw new Error("Gift credential verification is not configured.");
 return value;
}
async function membership(service:ReturnType<typeof createSupabaseServiceRoleClient>,merchantId:string,userId:string){
 const [m,merchant]=await Promise.all([
  service.from("marketplace_merchant_memberships").select("id,member_role,membership_status").eq("merchant_id",merchantId).eq("user_id",userId).eq("membership_status","active").maybeSingle(),
  service.from("marketplace_merchants").select("id,merchant_status,verification_status,agreement_status").eq("id",merchantId).maybeSingle(),
 ]);
 if(m.error||merchant.error) throw new Error("Merchant access could not be verified.");
 if(!m.data||!merchant.data||merchant.data.merchant_status!=="active"||merchant.data.verification_status!=="verified"||merchant.data.agreement_status!=="signed") return null;
 return m.data;
}
const handler=createEdgeHandler(async(request,context)=>{
 const user=await requireAuthenticatedUser(request,createSupabaseUserClient(request));
 const service=createSupabaseServiceRoleClient();
 await requireRateLimit({policy:POLICY,identifier:user.id+":"+getRequestIpIdentifier(request),store:createSupabaseRateLimitStore(service)});
 if(request.method==="GET"){
  const merchantId=new URL(request.url).searchParams.get("merchantId")??"";
  if(!/^[0-9a-f-]{36}$/i.test(merchantId)) return badRequestResponse("Select a valid merchant account.",{requestId:context.requestId});
  const member=await membership(service,merchantId,user.id);
  if(!member||!VIEWERS.has(String(member.member_role))) return badRequestResponse("You do not have permission to view this merchant redemption queue.",{requestId:context.requestId});
  const rows=await service.from("merchant_gift_credit_redemption_orders")
   .select("id,gift_redemption_order_id,store_id,product_id,product_name_snapshot,listing_reference_snapshot,store_name_snapshot,store_address_snapshot,currency_code,amount_minor,status,merchant_response_note,ready_for_collection_at,created_at,updated_at")
   .eq("merchant_id",merchantId).order("created_at",{ascending:false}).limit(200);
  if(rows.error) throw new Error("Merchant Credits redemption orders could not be loaded.");
  return successResponse({merchant_id:merchantId,member_role:member.member_role,can_process:OPERATORS.has(String(member.member_role)),orders:rows.data??[]},
   "Merchant Rewario Credits redemption orders loaded.",{requestId:context.requestId,cacheControl:"no-store"});
 }
 const body=await parseJsonRequest(request,2048);assertObject(body);
 if(Object.keys(body).some(k=>!["merchantId","orderId","action","note","collectionCode"].includes(k)))
  throw new ValidationError("The merchant redemption action contains unsupported fields.");
 const merchantId=requiredUuid(body,"merchantId"),orderId=requiredUuid(body,"orderId");
 const action=typeof body.action==="string"?body.action:"";
 if(!["accept","decline","mark_ready","collect"].includes(action)) throw new ValidationError("Choose a valid merchant redemption action.");
 const note=typeof body.note==="string"?body.note.trim():"";
 if(note.length>500||(action==="decline"&&note.length<5)) throw new ValidationError("A decline reason of at least five characters is required.");
 const member=await membership(service,merchantId,user.id);
 if(!member||!OPERATORS.has(String(member.member_role))) return badRequestResponse("Your merchant role cannot process Credits redemption orders.",{requestId:context.requestId});
 let passHash:string|null=null;
 if(action==="collect"){
  const code=typeof body.collectionCode==="string"?body.collectionCode.trim():"";
  if(!/^\d{8}$/.test(code)) throw new ValidationError("Enter the recipient's eight-digit collection code.");
  const row=await service.from("merchant_gift_credit_redemption_orders")
   .select("gift_redemption_order_id").eq("id",orderId).eq("merchant_id",merchantId).maybeSingle();
  if(row.error||!row.data) return badRequestResponse("The redemption order was not found for this merchant.",{requestId:context.requestId});
  const redemption=await service.from("gift_redemption_orders").select("gift_id").eq("id",row.data.gift_redemption_order_id).maybeSingle();
  if(redemption.error||!redemption.data) return badRequestResponse("The redemption voucher could not be verified.",{requestId:context.requestId});
  passHash=await hashMerchantGiftCollectionPass(redemption.data.gift_id,orderId,code,pepper());
 }
 const result=await service.rpc("merchant_transition_gift_credit_redemption_atomic",{
  p_order_id:orderId,p_merchant_id:merchantId,p_actor_user_id:user.id,
  p_action:action,p_note:note||null,p_collection_pass_hash:passHash,
 });
 if(result.error||!result.data){
  const code=(result.error as {code?:string}|null)?.code;
  if(code==="42501") return badRequestResponse("Your merchant membership does not permit this action.",{requestId:context.requestId});
  if(code==="P0002") return badRequestResponse("The redemption order was not found.",{requestId:context.requestId});
  if(code==="22023") return badRequestResponse(action==="collect"?"The recipient collection code is invalid or expired.":"The merchant redemption action is invalid.",{requestId:context.requestId});
  if(code==="55000") return conflictResponse("The redemption order cannot move to that status. Refresh the queue and check its current state.",{requestId:context.requestId});
  throw new Error("The merchant Credits redemption order could not be updated.");
 }
 return successResponse(result.data,"The merchant Credits redemption order has been updated.",{requestId:context.requestId,cacheControl:"no-store"});
},{functionName:"merchant-gift-credit-redemption-orders",allowedMethods:["GET","POST"]});
Deno.serve(handler);

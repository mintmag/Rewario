/**
 * Rewario — Super Admin review of merchant-product gift refund requests.
 * Provider flags are authoritative; this endpoint never claims a refund is
 * complete until an administrator records provider-confirmed evidence.
 */
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { requirePermission } from "../_shared/permissions.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { createAuditService } from "../_shared/audit-service.ts";
import { parseJsonRequest, assertObject, requiredUuid, ValidationError } from "../_shared/validation.ts";
import { badRequestResponse, conflictResponse, forbiddenResponse, notFoundResponse, successResponse } from "../_shared/response.ts";

const POLICY: RateLimitPolicy = { name: "admin-digital-gift-product-refunds", limit: 30, windowSeconds: 900 };
const ACTIONS = new Set(["mark_submitted","mark_processing","confirm_processed","mark_failed","return_to_review"]);

const handler = createEdgeHandler(async (request, context) => {
  const user=await requireAuthenticatedUser(request,createSupabaseUserClient(request));
  const service=createSupabaseServiceRoleClient();
  await requirePermission(user.id,"manage_payment_integrations",service,{scopeType:"global",scopeId:"*"});
  await requireRateLimit({
    policy:POLICY,
    identifier:user.id+":"+getRequestIpIdentifier(request),
    store:createSupabaseRateLimitStore(service),
  });

  if(request.method==="GET"){
    const result=await service.from("digital_gift_product_refund_requests")
      .select("id,collection_order_id,gift_id,payment_transaction_id,provider_id,provider_code,amount_minor,currency_code,request_reference,status,reason,provider_refund_id,external_refund_reference,provider_status,admin_note,reviewed_by,reviewed_at,submitted_at,processed_at,created_at")
      .order("created_at",{ascending:true}).limit(200);
    if(result.error) throw new Error("The merchant product refund queue could not be loaded.");
    const rows=result.data??[];
    const orderIds=[...new Set(rows.map(x=>x.collection_order_id))];
    const giftIds=[...new Set(rows.map(x=>x.gift_id))];
    const providerIds=[...new Set(rows.map(x=>x.provider_id))];
    const [orders,gifts,providers]=await Promise.all([
      orderIds.length?service.from("digital_gift_product_collection_orders").select("id,merchant_id,product_id,merchant_store_id,status").in("id",orderIds):Promise.resolve({data:[],error:null}),
      giftIds.length?service.from("digital_gifts").select("id,gift_reference,recipient_name").in("id",giftIds):Promise.resolve({data:[],error:null}),
      providerIds.length?service.from("payment_providers").select("id,provider_name,supports_refunds").in("id",providerIds):Promise.resolve({data:[],error:null}),
    ]);
    if(orders.error||gifts.error||providers.error) throw new Error("Refund request details could not be loaded.");
    const orderRows=orders.data??[];
    const merchantIds=[...new Set(orderRows.map(x=>x.merchant_id))];
    const productIds=[...new Set(orderRows.map(x=>x.product_id))];
    const storeIds=[...new Set(orderRows.map(x=>x.merchant_store_id))];
    const [merchants,products,stores]=await Promise.all([
      merchantIds.length?service.from("marketplace_merchants").select("id,public_display_name").in("id",merchantIds):Promise.resolve({data:[],error:null}),
      productIds.length?service.from("marketplace_products").select("id,product_name").in("id",productIds):Promise.resolve({data:[],error:null}),
      storeIds.length?service.from("marketplace_merchant_stores").select("id,store_name,address_line_1").in("id",storeIds):Promise.resolve({data:[],error:null}),
    ]);
    if(merchants.error||products.error||stores.error) throw new Error("Refund merchant and product details could not be loaded.");
    const orderMap=new Map(orderRows.map(x=>[x.id,x]));
    const giftMap=new Map((gifts.data??[]).map(x=>[x.id,x]));
    const providerMap=new Map((providers.data??[]).map(x=>[x.id,x]));
    const merchantMap=new Map((merchants.data??[]).map(x=>[x.id,x]));
    const productMap=new Map((products.data??[]).map(x=>[x.id,x]));
    const storeMap=new Map((stores.data??[]).map(x=>[x.id,x]));
    return successResponse({
      refunds:rows.map(row=>{
        const order=orderMap.get(row.collection_order_id);
        return {
          ...row,
          amount_minor:String(row.amount_minor),
          currency_code:row.currency_code.trim(),
          gift:giftMap.get(row.gift_id)??null,
          provider:providerMap.get(row.provider_id)??null,
          merchant:order?merchantMap.get(order.merchant_id)??null:null,
          product:order?productMap.get(order.product_id)??null:null,
          store:order?storeMap.get(order.merchant_store_id)??null:null,
          order_status:order?.status??null,
        };
      }),
      safety:{provider_refunds_are_not_assumed_complete:true,completion_requires_external_evidence:true},
    },"Merchant product refund queue loaded.",{requestId:context.requestId,cacheControl:"no-store"});
  }

  const body=await parseJsonRequest(request,4096);
  assertObject(body);
  if(Object.keys(body).some(key=>!["action","refundRequestId","externalReference","note"].includes(key))) {
    throw new ValidationError("The refund review request contains unsupported fields.");
  }
  const refundRequestId=requiredUuid(body,"refundRequestId");
  const action=typeof body.action==="string"?body.action:"";
  if(!ACTIONS.has(action)) throw new ValidationError("Choose a valid refund review action.");
  const note=typeof body.note==="string"?body.note.trim():"";
  const externalReference=typeof body.externalReference==="string"?body.externalReference.trim():"";
  const confirmedAmountMinor=typeof body.confirmedAmountMinor==="string"&&/^\d+$/.test(body.confirmedAmountMinor)?body.confirmedAmountMinor:null;
  if(note.length<5||note.length>500) throw new ValidationError("A review note of 5–500 characters is required.");
  if(["mark_submitted","confirm_processed"].includes(action)&&(externalReference.length<4||externalReference.length>160)) {
    throw new ValidationError("A provider refund reference or evidence reference is required.");
  }

  if(action==="confirm_processed"&&(!confirmedAmountMinor||!Number.isSafeInteger(Number(confirmedAmountMinor)))) throw new ValidationError("Enter the exact provider-confirmed refund amount in minor currency units.");

  const transition=await service.rpc("admin_transition_digital_gift_product_refund",{
    p_refund_request_id:refundRequestId,
    p_actor_user_id:user.id,
    p_action:action,
    p_external_reference:externalReference||null,
    p_note:note,
    p_confirmed_amount_minor:confirmedAmountMinor?Number(confirmedAmountMinor):null,
  });
  if(transition.error||!transition.data){
    const code=(transition.error as {code?:string}|null)?.code;
    if(code==="42501") return forbiddenResponse("You are not authorised to review payment refunds.",{requestId:context.requestId});
    if(code==="P0002") return notFoundResponse("The refund request could not be found.",{requestId:context.requestId});
    if(code==="22023") return badRequestResponse("The refund review details are invalid.",{requestId:context.requestId});
    if(code==="55000") return conflictResponse("The refund request has changed or cannot move to that status. Refresh the queue and review its current state.",{requestId:context.requestId});
    if(code==="23505") return conflictResponse("That external provider refund reference is already attached to another refund request.",{requestId:context.requestId});
    throw new Error("The refund review action could not be saved.");
  }

  const result=transition.data as Record<string,unknown>;
  const audit=createAuditService(service);
  try {
    await audit.record({
      category:"payment",
      action:"updated",
      outcome:"success",
      actor:{type:"admin",id:user.id},
      resource:{type:"payment",id:String(result.payment_transaction_id??refundRequestId)},
      description:"A permitted administrator updated a merchant-product gift refund request.",
      request:{requestId:context.requestId,correlationId:context.requestId,method:request.method,path:new URL(request.url).pathname},
      metadata:{refund_request_id:refundRequestId,action,status:result.status,external_reference:externalReference||null},
    });
  } catch { /* The immutable refund event is the source-of-truth record. */ }

  return successResponse(result,"Refund review action recorded.",{requestId:context.requestId,cacheControl:"no-store"});
},{functionName:"admin-digital-gift-product-refunds",allowedMethods:["GET","POST"]});

Deno.serve(handler);

/**
 * Rewario — merchant-side digital gift collection orders.
 * All reads and transitions are tenant-scoped to an active merchant membership.
 */
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { hashGiftCredential } from "../_shared/gift-credentials.ts";
import { createAuditService } from "../_shared/audit-service.ts";
import { parseJsonRequest, assertObject, requiredUuid, ValidationError } from "../_shared/validation.ts";
import { badRequestResponse, conflictResponse, successResponse } from "../_shared/response.ts";

const POLICY: RateLimitPolicy = { name: "merchant-gift-collection-orders", limit: 30, windowSeconds: 900 };
const ACTIONS = new Set(["accept","decline","mark_ready","collect"]);
const OPERATOR_ROLES = new Set(["merchant_owner","merchant_admin","store_manager"]);
const VIEW_ROLES = new Set(["merchant_owner","merchant_admin","store_manager","viewer"]);

function readPepper(): string {
  const value = Deno.env.get("GIFT_CREDENTIAL_HASH_PEPPER")?.trim() ?? "";
  if (new TextEncoder().encode(value).length < 32) throw new Error("Gift credential verification is not configured.");
  return value;
}

async function getMembership(service: ReturnType<typeof createSupabaseServiceRoleClient>, merchantId: string, userId: string) {
  const [membershipResult, merchantResult] = await Promise.all([
    service.from("marketplace_merchant_memberships")
      .select("id,merchant_id,user_id,member_role,membership_status")
      .eq("merchant_id",merchantId).eq("user_id",userId).eq("membership_status","active").maybeSingle(),
    service.from("marketplace_merchants")
      .select("id,merchant_status,verification_status,agreement_status")
      .eq("id",merchantId).maybeSingle(),
  ]);
  if (membershipResult.error || merchantResult.error) throw new Error("Merchant access could not be verified.");
  if (!membershipResult.data || !merchantResult.data) return null;
  const merchant=merchantResult.data;
  if (merchant.merchant_status!=="active" || merchant.verification_status!=="verified" || merchant.agreement_status!=="signed") {
    return null;
  }
  return { membership:membershipResult.data, merchant };
}

const handler = createEdgeHandler(async (request, context) => {
  const userClient=createSupabaseUserClient(request);
  const user=await requireAuthenticatedUser(request,userClient);
  const service=createSupabaseServiceRoleClient();
  await requireRateLimit({
    policy:POLICY,
    identifier:user.id+":"+getRequestIpIdentifier(request),
    store:createSupabaseRateLimitStore(service),
  });

  if(request.method==="GET"){
    const url=new URL(request.url);
    const merchantId=url.searchParams.get("merchantId")??"";
    if(!/^[0-9a-f-]{36}$/i.test(merchantId)) return badRequestResponse("Select a valid merchant account.",{requestId:context.requestId});
    const access=await getMembership(service,merchantId,user.id);
    if(!access) return badRequestResponse("You do not have active access to this merchant account.",{requestId:context.requestId});
    const {membership}=access;
    if(!VIEW_ROLES.has(String(membership.member_role))) return badRequestResponse("Your merchant role cannot view collection orders.",{requestId:context.requestId});
    const ordersResult=await service.from("digital_gift_product_collection_orders")
      .select("id,gift_id,product_id,merchant_store_id,quantity,currency_code,total_price_minor,status,created_at,merchant_response_note,ready_for_collection_at")
      .eq("merchant_id",merchantId)
      .order("created_at",{ascending:false}).limit(200);
    if(ordersResult.error) throw new Error("Merchant collection orders could not be loaded.");
    const orders=ordersResult.data??[];
    const productIds=[...new Set(orders.map((o)=>o.product_id))];
    const storeIds=[...new Set(orders.map((o)=>o.merchant_store_id))];
    const giftIds=[...new Set(orders.map((o)=>o.gift_id))];
    const [products,stores,gifts]=await Promise.all([
      productIds.length?service.from("marketplace_products").select("id,product_name").in("id",productIds):Promise.resolve({data:[],error:null}),
      storeIds.length?service.from("marketplace_merchant_stores").select("id,store_name,address_line_1,city_id").in("id",storeIds):Promise.resolve({data:[],error:null}),
      giftIds.length?service.from("digital_gifts").select("id,gift_reference,recipient_name").in("id",giftIds):Promise.resolve({data:[],error:null}),
    ]);
    if(products.error||stores.error||gifts.error) throw new Error("Merchant collection order details could not be loaded.");
    const productMap=new Map((products.data??[]).map((x)=>[x.id,x]));
    const storeMap=new Map((stores.data??[]).map((x)=>[x.id,x]));
    const giftMap=new Map((gifts.data??[]).map((x)=>[x.id,x]));
    return successResponse({
      merchant_id:merchantId,
      member_role:membership.member_role,
      can_process:OPERATOR_ROLES.has(String(membership.member_role)),
      orders:orders.map((o)=>({
        ...o,
        product:productMap.get(o.product_id)??null,
        store:storeMap.get(o.merchant_store_id)??null,
        gift:giftMap.get(o.gift_id)??null,
      })),
    },"Merchant collection orders loaded.",{requestId:context.requestId,cacheControl:"no-store"});
  }

  const body=await parseJsonRequest(request,4096);
  assertObject(body);
  if(Object.keys(body).some((key)=>!["merchantId","orderId","action","note","collectionCode"].includes(key))) {
    throw new ValidationError("The merchant collection action contains unsupported fields.");
  }
  const merchantId=requiredUuid(body,"merchantId");
  const orderId=requiredUuid(body,"orderId");
  const action=typeof body.action==="string"?body.action:"";
  if(!ACTIONS.has(action)) throw new ValidationError("Choose a valid collection-order action.");
  const note=typeof body.note==="string"?body.note.trim():"";
  if(note.length>500 || (action==="decline" && note.length<5)) throw new ValidationError("A decline reason of at least five characters is required.");
  const access=await getMembership(service,merchantId,user.id);
  if(!access) return badRequestResponse("You do not have active access to this merchant account.",{requestId:context.requestId});
  const {membership}=access;
  if(!OPERATOR_ROLES.has(String(membership.member_role))) return badRequestResponse("Your merchant role cannot process collection orders.",{requestId:context.requestId});

  let passHash:string|null=null;
  if(action==="collect"){
    const code=typeof body.collectionCode==="string"?body.collectionCode.trim():"";
    if(!/^\d{8}$/.test(code)) throw new ValidationError("Enter the recipient's eight-digit collection code.");
    const order=await service.from("digital_gift_product_collection_orders")
      .select("gift_id,merchant_id").eq("id",orderId).eq("merchant_id",merchantId).maybeSingle();
    if(order.error||!order.data) return badRequestResponse("The collection order was not found for this merchant.",{requestId:context.requestId});
    passHash=await hashGiftCredential(order.data.gift_id,"collection",code,readPepper());
  }

  const transition=await service.rpc("merchant_transition_digital_gift_collection_order",{
    p_order_id:orderId,
    p_actor_user_id:user.id,
    p_action:action,
    p_note:note||null,
    p_collection_pass_hash:passHash,
  });
  if(transition.error||!transition.data){
    const code=(transition.error as {code?:string}|null)?.code;
    if(code==="42501") return badRequestResponse("Your merchant membership does not permit this action.",{requestId:context.requestId});
    if(code==="P0002") return badRequestResponse("The collection order was not found.",{requestId:context.requestId});
    if(code==="22023") return badRequestResponse(action==="collect"?"The recipient collection code is invalid or expired.":"The merchant collection action is invalid.",{requestId:context.requestId});
    if(code==="55000") return conflictResponse("The collection order cannot move to that status. Refresh the order and check its current state.",{requestId:context.requestId});
    throw new Error("The merchant collection order could not be updated.");
  }

  const result=transition.data as Record<string,unknown>;
  // The collection-order event is committed atomically by the database RPC.
  // The central audit stream is an additional record and must not turn a
  // completed merchant action into an apparent failure if that secondary write is unavailable.
  const audit=createAuditService(service);
  try {
    await audit.record({
      category:"merchant",
      action:"updated",
      outcome:"success",
      actor:{type:"merchant",id:user.id},
      resource:{type:"order",id:orderId},
      description:"An authorised merchant team member updated a Rewario digital gift product collection order.",
      request:{requestId:context.requestId,correlationId:context.requestId,method:request.method,path:new URL(request.url).pathname},
      metadata:{merchant_id:merchantId,action,status:result.status},
    });
  } catch { /* The immutable order event remains the source-of-truth audit record. */ }
  return successResponse(result,"The collection order has been updated.",{requestId:context.requestId,cacheControl:"no-store"});
},{functionName:"merchant-gift-collection-orders",allowedMethods:["GET","POST"]});

Deno.serve(handler);

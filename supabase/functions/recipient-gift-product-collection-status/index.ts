/**
 * Rewario — refresh merchant-product collection status within a live reveal session.
 * The endpoint returns only public product/store status; no credentials are exposed.
 */
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { createSupabaseServiceRoleClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { sha256Hex } from "../_shared/security.ts";
import { parseJsonRequest, assertObject, ValidationError } from "../_shared/validation.ts";
import { badRequestResponse, successResponse } from "../_shared/response.ts";

const POLICY: RateLimitPolicy = { name: "recipient-gift-collection-status", limit: 20, windowSeconds: 900 };

const handler = createEdgeHandler(async (request, context) => {
  const body=await parseJsonRequest(request,2048);
  assertObject(body);
  if(Object.keys(body).some((key)=>!["gift_reference","access_token"].includes(key))) throw new ValidationError("The collection status request contains unsupported fields.");
  const giftReference=typeof body.gift_reference==="string"?body.gift_reference.trim().toUpperCase():"";
  const accessToken=typeof body.access_token==="string"?body.access_token.trim():"";
  if(!/^RW[A-Z0-9]{8,98}$/.test(giftReference)||!/^[A-Za-z0-9_-]{40,64}$/.test(accessToken)) {
    return badRequestResponse("A valid active gift reveal session is required.",{requestId:context.requestId});
  }
  const service=createSupabaseServiceRoleClient();
  await requireRateLimit({
    policy:POLICY,
    identifier:getRequestIpIdentifier(request)+":collection-status:"+giftReference,
    store:createSupabaseRateLimitStore(service),
  });
  const gift=await service.from("digital_gifts").select("id").eq("gift_reference",giftReference).maybeSingle();
  if(gift.error||!gift.data) return badRequestResponse("The gift collection details could not be verified.",{requestId:context.requestId});
  const session=await service.from("gift_access_sessions").select("id,revoked_at")
    .eq("gift_id",gift.data.id).eq("access_token_hash",await sha256Hex(accessToken))
    .eq("session_scope","reveal").eq("session_status","active").gt("expires_at",new Date().toISOString())
    .maybeSingle();
  if(session.error||!session.data||session.data.revoked_at) return badRequestResponse("Your reveal session has expired. Reveal the gift again to refresh its status.",{requestId:context.requestId});

  const order=await service.from("digital_gift_product_collection_orders")
    .select("id,status,product_id,merchant_store_id,quantity,currency_code,total_price_minor")
    .eq("gift_id",gift.data.id).maybeSingle();
  if(order.error||!order.data) return badRequestResponse("This gift does not have a merchant collection order.",{requestId:context.requestId});
  const [product,store]=await Promise.all([
    service.from("marketplace_products").select("product_name").eq("id",order.data.product_id).maybeSingle(),
    service.from("marketplace_merchant_stores").select("store_name,address_line_1,city_id").eq("id",order.data.merchant_store_id).maybeSingle(),
  ]);
  if(product.error||store.error||!product.data||!store.data) throw new Error("Merchant collection details could not be loaded.");
  const city=await service.from("cities").select("name").eq("id",store.data.city_id).maybeSingle();
  if(city.error) throw new Error("Merchant collection city could not be loaded.");
  return successResponse({
    order_id:order.data.id,
    status:order.data.status,
    product_name:product.data.product_name,
    store_name:store.data.store_name,
    store_address:store.data.address_line_1,
    city_name:city.data?.name??null,
    quantity:order.data.quantity,
    total_price_minor:String(order.data.total_price_minor),
    currency_code:order.data.currency_code.trim(),
    collection_code_available:order.data.status==="ready_for_collection",
  },"Your merchant collection status is current.",{requestId:context.requestId,cacheControl:"no-store"});
},{functionName:"recipient-gift-product-collection-status",allowedMethods:["POST"]});

Deno.serve(handler);

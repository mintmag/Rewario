/** Recipient discovery for current, approved merchant collection listings in a chosen city. */
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { createSupabaseServiceRoleClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { sha256Hex } from "../_shared/security.ts";
import { parseJsonRequest, assertObject, ValidationError } from "../_shared/validation.ts";
import { badRequestResponse, notFoundResponse, successResponse } from "../_shared/response.ts";

const POLICY:RateLimitPolicy={name:"merchant-credits-redemption-catalogue",limit:20,windowSeconds:900};
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TOKEN=/^[A-Za-z0-9_-]{40,64}$/;
const handler=createEdgeHandler(async(request,context)=>{
 const body=await parseJsonRequest(request,2048);assertObject(body);
 if(Object.keys(body).some(k=>!["gift_reference","access_token","city_id"].includes(k)))
  throw new ValidationError("The merchant catalogue request contains unsupported fields.");
 const giftReference=typeof body.gift_reference==="string"?body.gift_reference.trim().toUpperCase():"";
 const accessToken=typeof body.access_token==="string"?body.access_token.trim():"";
 const cityId=typeof body.city_id==="string"?body.city_id.trim():"";
 if(!/^RW[A-Z0-9]{8,98}$/.test(giftReference)||!TOKEN.test(accessToken)||!UUID.test(cityId))
  throw new ValidationError("Verify the recipient redemption session and choose a valid collection city.");
 const service=createSupabaseServiceRoleClient(),ip=getRequestIpIdentifier(request);
 await requireRateLimit({policy:POLICY,identifier:ip+":city:"+cityId,store:createSupabaseRateLimitStore(service)});
 const gift=await service.from("digital_gifts").select("id,status,currency_code,expires_at,country_id").eq("gift_reference",giftReference).maybeSingle();
 if(gift.error)throw new Error("The gift redemption session could not be checked.");
 if(!gift.data||!["opened","partially_redeemed"].includes(gift.data.status)||(gift.data.expires_at&&Date.parse(gift.data.expires_at)<=Date.now()))
  return notFoundResponse("The gift or redemption session is unavailable.",{requestId:context.requestId});
 const giftCurrency=gift.data.currency_code;
 const composition=await service.from("digital_gift_compositions").select("gift_id")
  .eq("gift_id",gift.data.id).eq("route","rewario_credits").not("credits_value_minor","is",null).maybeSingle();
 if(composition.error||!composition.data)return badRequestResponse("This gift does not support Rewario Credits merchant redemption.",{requestId:context.requestId});
 const session=await service.from("gift_access_sessions").select("id")
  .eq("gift_id",gift.data.id).eq("access_token_hash",await sha256Hex(accessToken))
  .eq("session_scope","redemption").eq("session_status","active").is("revoked_at",null)
  .gt("expires_at",new Date().toISOString()).maybeSingle();
 if(session.error||!session.data)return badRequestResponse("Your redemption session has expired. Verify the redemption secret again.",{requestId:context.requestId});
 const city=await service.from("cities").select("id,name,state_id,is_active").eq("id",cityId).eq("is_active",true).maybeSingle();
 if(city.error||!city.data)return badRequestResponse("Choose an active city where you intend to collect the product.",{requestId:context.requestId});
 const state=await service.from("states").select("id").eq("id",city.data.state_id).eq("country_id",gift.data.country_id).eq("is_active",true).maybeSingle();
 if(state.error||!state.data)return badRequestResponse("Choose a collection city in the gift's destination country.",{requestId:context.requestId});
 const stores=await service.from("marketplace_merchant_stores").select("id,merchant_id,store_name,address_line_1").eq("city_id",cityId).eq("store_status","active").limit(500);
 if(stores.error)throw new Error("Merchant store availability could not be loaded.");
 const storeIds=(stores.data??[]).map(x=>x.id),merchantIds=[...new Set((stores.data??[]).map(x=>x.merchant_id))];
 if(!storeIds.length||!merchantIds.length)return successResponse({city,products:[]},"No approved merchant collection listings are currently available in this city.",{requestId:context.requestId,cacheControl:"no-store"});
 const [merchants,listings]=await Promise.all([
  service.from("marketplace_merchants").select("id,public_display_name").in("id",merchantIds).eq("merchant_status","active").eq("verification_status","verified").eq("agreement_status","signed").limit(500),
  service.from("marketplace_merchant_product_listings").select("id,store_id,product_id,variant_id,listing_reference,retail_price_minor,currency_code,valid_until")
   .in("store_id",storeIds).eq("listing_status","published").eq("availability_status","available").eq("gift_order_supported",true)
   .contains("fulfilment_modes",["collection"]).gt("valid_until",new Date().toISOString())
   .gte("price_checked_at",new Date(Date.now()-15*60*1000).toISOString())
   .gte("availability_checked_at",new Date(Date.now()-15*60*1000).toISOString()).limit(1000),
 ]);
 if(merchants.error||listings.error)throw new Error("Current merchant product availability could not be loaded.");
 const merchantMap=new Map((merchants.data??[]).map(x=>[x.id,x]));
 const storeMap=new Map((stores.data??[]).map(x=>[x.id,x]));
 const eligible=(listings.data??[]).filter(x=>storeMap.has(x.store_id)&&merchantMap.has(storeMap.get(x.store_id)!.merchant_id));
 const productIds=[...new Set(eligible.map(x=>x.product_id))];
 const products=productIds.length?await service.from("marketplace_products").select("id,product_name,short_description,product_slug,product_status,is_gift_eligible,is_marketplace_eligible").in("id",productIds).eq("product_status","published").eq("is_gift_eligible",true).eq("is_marketplace_eligible",true).limit(1000):{data:[],error:null};
 if(products.error)throw new Error("Eligible Rewario products could not be loaded.");
 const productMap=new Map((products.data??[]).map(x=>[x.id,x]));
 const result=(eligible).filter(x=>productMap.has(x.product_id)&&x.currency_code===giftCurrency).map(x=>{
  const store=storeMap.get(x.store_id)!,merchant=merchantMap.get(store.merchant_id)!,product=productMap.get(x.product_id)!;
  return {listing_id:x.id,store_id:store.id,product_id:product.id,product_name:product.product_name,
   description:product.short_description,listing_reference:x.listing_reference,price_minor:x.retail_price_minor,
   currency_code:x.currency_code,valid_until:x.valid_until,merchant_name:merchant.public_display_name,
   store_name:store.store_name,store_address:store.address_line_1};
 });
 return successResponse({city,products:result},"Eligible merchant collection listings loaded for the selected city.",{requestId:context.requestId,cacheControl:"no-store"});
},{functionName:"list-merchant-credits-redemption-products",allowedMethods:["POST"]});
Deno.serve(handler);

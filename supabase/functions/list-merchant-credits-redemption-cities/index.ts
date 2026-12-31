/** Returns only cities that currently have approved, collection-eligible merchant listings for this gift. */
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { createSupabaseServiceRoleClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { sha256Hex } from "../_shared/security.ts";
import { parseJsonRequest, assertObject, ValidationError } from "../_shared/validation.ts";
import { badRequestResponse, notFoundResponse, successResponse } from "../_shared/response.ts";

const POLICY:RateLimitPolicy={name:"merchant-credits-redemption-cities",limit:20,windowSeconds:900};
const TOKEN=/^[A-Za-z0-9_-]{40,64}$/;
const handler=createEdgeHandler(async(request,context)=>{
 const body=await parseJsonRequest(request,2048);assertObject(body);
 if(Object.keys(body).some(k=>!["gift_reference","access_token"].includes(k)))throw new ValidationError("The city request contains unsupported fields.");
 const reference=typeof body.gift_reference==="string"?body.gift_reference.trim().toUpperCase():"";
 const token=typeof body.access_token==="string"?body.access_token.trim():"";
 if(!/^RW[A-Z0-9]{8,98}$/.test(reference)||!TOKEN.test(token))throw new ValidationError("Verify the recipient redemption session first.");
 const service=createSupabaseServiceRoleClient();
 await requireRateLimit({policy:POLICY,identifier:getRequestIpIdentifier(request)+":gift:"+reference,store:createSupabaseRateLimitStore(service)});
 const gift=await service.from("digital_gifts").select("id,status,currency_code,expires_at,country_id").eq("gift_reference",reference).maybeSingle();
 if(gift.error)throw new Error("The gift redemption session could not be checked.");
 if(!gift.data||!["opened","partially_redeemed"].includes(gift.data.status)||(gift.data.expires_at&&Date.parse(gift.data.expires_at)<=Date.now()))
  return notFoundResponse("The gift or redemption session is unavailable.",{requestId:context.requestId});
 const giftCurrency=gift.data.currency_code;
 const [session,composition]=await Promise.all([
  service.from("gift_access_sessions").select("id").eq("gift_id",gift.data.id).eq("access_token_hash",await sha256Hex(token))
   .eq("session_scope","redemption").eq("session_status","active").is("revoked_at",null).gt("expires_at",new Date().toISOString()).maybeSingle(),
  service.from("digital_gift_compositions").select("gift_id").eq("gift_id",gift.data.id).eq("route","rewario_credits").not("credits_value_minor","is",null).maybeSingle(),
 ]);
 if(session.error||!session.data)return badRequestResponse("Your redemption session has expired. Verify the redemption secret again.",{requestId:context.requestId});
 if(composition.error||!composition.data)return badRequestResponse("This gift does not support Rewario Credits merchant redemption.",{requestId:context.requestId});
 const now=new Date().toISOString(),fresh=new Date(Date.now()-15*60*1000).toISOString();
 const stores=await service.from("marketplace_merchant_stores").select("id,city_id,merchant_id").eq("store_status","active").limit(2000);
 if(stores.error)throw new Error("Merchant collection cities could not be loaded.");
 const storeIds=(stores.data??[]).map(x=>x.id),merchantIds=[...new Set((stores.data??[]).map(x=>x.merchant_id))];
 if(!storeIds.length||!merchantIds.length)return successResponse({cities:[]},"No approved merchant collection cities are available yet.",{requestId:context.requestId,cacheControl:"no-store"});
 const [merchants,listings]=await Promise.all([
  service.from("marketplace_merchants").select("id").in("id",merchantIds).eq("merchant_status","active").eq("verification_status","verified").eq("agreement_status","signed").limit(2000),
  service.from("marketplace_merchant_product_listings").select("id,store_id,product_id,currency_code")
   .in("store_id",storeIds).eq("listing_status","published").eq("availability_status","available").eq("gift_order_supported",true)
   .contains("fulfilment_modes",["collection"]).gt("valid_until",now).gte("price_checked_at",fresh).gte("availability_checked_at",fresh).limit(2000),
 ]);
 if(merchants.error||listings.error)throw new Error("Current merchant city availability could not be checked.");
 const merchantSet=new Set((merchants.data??[]).map(x=>x.id)),storeMap=new Map((stores.data??[]).map(x=>[x.id,x]));
 const eligible=(listings.data??[]).filter(x=>x.currency_code===giftCurrency&&storeMap.has(x.store_id)&&merchantSet.has(storeMap.get(x.store_id)!.merchant_id));
 const productIds=[...new Set(eligible.map(x=>x.product_id))];
 const products=productIds.length?await service.from("marketplace_products").select("id").in("id",productIds).eq("product_status","published").eq("is_gift_eligible",true).eq("is_marketplace_eligible",true).limit(2000):{data:[],error:null};
 if(products.error)throw new Error("Eligible Rewario products could not be checked.");
 const productSet=new Set((products.data??[]).map(x=>x.id));
 const cityIds=[...new Set(eligible.filter(x=>productSet.has(x.product_id)).map(x=>storeMap.get(x.store_id)!.city_id))];
 const cities=cityIds.length?await service.from("cities").select("id,name,state_id").in("id",cityIds).eq("is_active",true).order("name").limit(500):{data:[],error:null};
 if(cities.error)throw new Error("Merchant collection city names could not be loaded.");
 const stateIds=[...new Set((cities.data??[]).map(x=>x.state_id))];
 const states=stateIds.length?await service.from("states").select("id,name").in("id",stateIds).eq("country_id",gift.data.country_id).eq("is_active",true).limit(500):{data:[],error:null};
 if(states.error)throw new Error("Merchant collection state names could not be loaded.");
 const stateMap=new Map((states.data??[]).map(x=>[x.id,x.name]));
 const countryCities=(cities.data??[]).filter(x=>stateMap.has(x.state_id)).map(x=>({...x,state_name:stateMap.get(x.state_id)}));
 return successResponse({cities:countryCities},"Cities with current eligible merchant collection listings loaded.",{requestId:context.requestId,cacheControl:"no-store"});
},{functionName:"list-merchant-credits-redemption-cities",allowedMethods:["POST"]});
Deno.serve(handler);

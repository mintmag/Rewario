import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { sha256Hex } from "../_shared/security.ts";
import { parseJsonRequest, assertObject, ValidationError } from "../_shared/validation.ts";
import { badRequestResponse, forbiddenResponse, successResponse } from "../_shared/response.ts";

const POLICY:RateLimitPolicy={name:"supplier-catalogue-submit",limit:12,windowSeconds:900};
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const text=(value:unknown,max:number,required=false)=>{if(value===undefined||value===null)return required?"":null;if(typeof value!=="string"||value.length>max)throw new ValidationError("One of the catalogue fields is invalid.");const v=value.trim();if(required&&!v)throw new ValidationError("Complete all required catalogue fields.");return v||null;};
const integer=(value:unknown,min:number,max:number,optional=false)=>{if(optional&&(value===undefined||value===null||value===""))return null;const n=typeof value==="number"?value:Number(value);if(!Number.isSafeInteger(n)||n<min||n>max)throw new ValidationError("A quantity or price field is invalid.");return n;};
const handler=createEdgeHandler(async(request,context)=>{
 const user=await requireAuthenticatedUser(request,createSupabaseUserClient(request));
 const body=await parseJsonRequest(request,12000);assertObject(body);
 const allowed=["action","supplier_id","product_id","variant_id","supplier_sku","supplier_product_name","supplier_description","currency_code","supplier_price_minor","recommended_retail_price_minor","minimum_order_quantity","available_quantity","stock_status","lead_time_days","valid_until","product_name","category_id","brand_name","description","product_type","specifications","barcode","idempotency_key"];
 if(Object.keys(body).some(k=>!allowed.includes(k)))throw new ValidationError("The supplier catalogue request contains unsupported fields.");
 const action=text(body.action,24,true),supplierId=text(body.supplier_id,36,true),idempotencyKey=text(body.idempotency_key,36,true);
 if(supplierId===null||idempotencyKey===null||!UUID.test(supplierId)||!UUID.test(idempotencyKey))throw new ValidationError("Choose a valid supplier account and retry the submission.");
 const service=createSupabaseServiceRoleClient();
 await requireRateLimit({policy:POLICY,identifier:user.id+":"+getRequestIpIdentifier(request),store:createSupabaseRateLimitStore(service)});
 const membership=await service.from("supplier_members").select("member_role,membership_status,can_manage_products").eq("supplier_id",supplierId).eq("user_id",user.id).eq("membership_status","active").maybeSingle();
 if(membership.error)throw new Error("Supplier membership could not be checked.");
 if(!membership.data)return forbiddenResponse("You do not have access to this supplier account.",{requestId:context.requestId});
 if(membership.data.member_role!=="owner"&&membership.data.member_role!=="manager"&&membership.data.can_manage_products!==true)
  return forbiddenResponse("Your supplier role does not include product-management permission.",{requestId:context.requestId});
 const canonical={...body,actor_user_id:user.id,supplier_id:supplierId};
 const payloadHash=await sha256Hex(JSON.stringify(canonical));
 let result;
 if(action==="offer_existing"){
  const productId=text(body.product_id,36,true),variantId=text(body.variant_id,36);
  const currency=text(body.currency_code,3,true)?.toUpperCase()??"";
  const price=integer(body.supplier_price_minor,1,9000000000000);
  const recommended=integer(body.recommended_retail_price_minor,0,9000000000000,true);
  const minQty=integer(body.minimum_order_quantity,1,1000000);
  const available=integer(body.available_quantity,0,9000000000000,true);
  const lead=integer(body.lead_time_days,0,3650,true);
  const stock=text(body.stock_status,24,true);
  const validUntil=text(body.valid_until,40);
  if(productId===null||!UUID.test(productId)||(variantId!==null&&!UUID.test(variantId)))throw new ValidationError("Choose a valid published Rewario product and variant.");
  if(!["in_stock","low_stock","out_of_stock","preorder","made_to_order","unknown"].includes(stock??""))throw new ValidationError("Choose a valid stock position.");
  const until=validUntil?new Date(validUntil):null;if(until&&(!Number.isFinite(until.getTime())||until.getTime()<=Date.now()))throw new ValidationError("Offer validity must be a future date.");
  const {data,error}=await service.rpc("submit_supplier_catalogue_offer_atomic",{
   p_actor_user_id:user.id,p_supplier_id:supplierId,p_product_id:productId,p_variant_id:variantId,
   p_supplier_sku:text(body.supplier_sku,100),p_supplier_product_name:text(body.supplier_product_name,250),
   p_supplier_description:text(body.supplier_description,4000),p_currency_code:currency,p_supplier_price_minor:price,
   p_recommended_retail_price_minor:recommended,p_minimum_order_quantity:minQty,p_available_quantity:available,
   p_stock_status:stock,p_lead_time_days:lead,p_valid_until:until?.toISOString()??null,
   p_idempotency_key:idempotencyKey,p_payload_hash:payloadHash,p_request_id:context.requestId
  });
  if(error){if(error.code==="42501")return forbiddenResponse("Supplier product-management permission is required.",{requestId:context.requestId});if(["22023","23505"].includes(error.code??""))return badRequestResponse(error.message,{requestId:context.requestId});throw new Error("The supplier offer could not be submitted.");}
  result=data;
 }else if(action==="propose_new"){
  const categoryId=text(body.category_id,36);
  if(categoryId&&!UUID.test(categoryId))throw new ValidationError("Choose a valid product category.");
  const specifications=body.specifications??{};
  if(typeof specifications!=="object"||specifications===null||Array.isArray(specifications))throw new ValidationError("Product specifications must be structured fields.");
  const price=integer(body.supplier_price_minor,0,9000000000000,true);
  const {data,error}=await service.rpc("submit_supplier_product_proposal_atomic",{
   p_actor_user_id:user.id,p_supplier_id:supplierId,p_product_name:text(body.product_name,250,true),
   p_category_id:categoryId,p_brand_name:text(body.brand_name,150),p_description:text(body.description,4000),
   p_product_type:text(body.product_type,24,true),p_specifications:specifications,
   p_supplier_sku:text(body.supplier_sku,100),p_barcode:text(body.barcode,100),
   p_currency_code:text(body.currency_code,3)?.toUpperCase()??null,p_supplier_price_minor:price,
   p_idempotency_key:idempotencyKey,p_payload_hash:payloadHash,p_request_id:context.requestId
  });
  if(error){if(error.code==="42501")return forbiddenResponse("Supplier product-management permission is required.",{requestId:context.requestId});if(["22023","23505"].includes(error.code??""))return badRequestResponse(error.message,{requestId:context.requestId});throw new Error("The new product proposal could not be submitted.");}
  result=data;
 }else return badRequestResponse("Choose a supported catalogue submission action.",{requestId:context.requestId});
 return successResponse(result,action==="offer_existing"?"Your supplier offer has been submitted for Rewario review.":"Your new product proposal has been submitted for Rewario review.",{requestId:context.requestId});
},{functionName:"supplier-catalogue-submit",allowedMethods:["POST"]});
Deno.serve(handler);

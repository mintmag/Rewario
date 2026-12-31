import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { requireAnyPermission } from "../_shared/permissions.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { parseJsonRequest, assertObject, ValidationError } from "../_shared/validation.ts";
import { badRequestResponse, successResponse } from "../_shared/response.ts";

const POLICY:RateLimitPolicy={name:"admin-supplier-catalogue",limit:50,windowSeconds:900};
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const handler=createEdgeHandler(async(request,context)=>{
 const user=await requireAuthenticatedUser(request,createSupabaseUserClient(request));
 const service=createSupabaseServiceRoleClient();
 await requireAnyPermission(user.id,["review_suppliers"],service,{scopeType:"global",scopeId:"*"});
 await requireRateLimit({policy:POLICY,identifier:user.id+":"+getRequestIpIdentifier(request),store:createSupabaseRateLimitStore(service)});
 if(request.method==="GET"){
  const [offers,submissions,changes,categories,currencies]=await Promise.all([
   service.from("supplier_product_offers").select("id,offer_reference,supplier_id,product_id,variant_id,currency_code,supplier_price_minor,stock_status,available_quantity,minimum_order_quantity,lead_time_days,offer_status,created_at").in("offer_status",["submitted","under_review"]).order("created_at",{ascending:true}).limit(100),
   service.from("supplier_product_submissions").select("id,submission_reference,supplier_id,proposed_category_id,proposed_product_name,proposed_brand_name,proposed_product_type,proposed_currency_code,proposed_supplier_price_minor,submission_status,created_at").in("submission_status",["submitted","under_review"]).order("created_at",{ascending:true}).limit(100),
   service.from("supplier_offer_change_requests").select("id,request_reference,supplier_id,offer_id,current_snapshot,proposed_changes,request_status,created_at").in("request_status",["submitted","under_review"]).order("created_at",{ascending:true}).limit(100),
   service.from("marketplace_categories").select("id,category_name").eq("is_active",true).order("category_name").limit(150),
   service.from("currencies").select("currency_code,currency_name,minor_unit_exponent").eq("is_active",true).limit(100)
  ]);
  if(offers.error||submissions.error||changes.error||categories.error||currencies.error)throw new Error("Supplier catalogue review queue could not be loaded.");
  const supplierIds=[...new Set([...(offers.data??[]).map(x=>x.supplier_id),...(submissions.data??[]).map(x=>x.supplier_id),...(changes.data??[]).map(x=>x.supplier_id)])];
  const productIds=[...new Set((offers.data??[]).map(x=>x.product_id))];
  const offerIds=[...new Set((changes.data??[]).map(x=>x.offer_id))];
  const [suppliers,products,offerNames]=await Promise.all([
   supplierIds.length?service.from("suppliers").select("id,supplier_reference,legal_business_name,trading_name").in("id",supplierIds):{data:[],error:null},
   productIds.length?service.from("marketplace_products").select("id,product_reference,product_name,product_status").in("id",productIds):{data:[],error:null},
   offerIds.length?service.from("supplier_product_offers").select("id,offer_reference,product_id,currency_code,supplier_price_minor,stock_status").in("id",offerIds):{data:[],error:null}
  ]);
  if(suppliers.error||products.error||offerNames.error)throw new Error("Supplier catalogue review references could not be loaded.");
  return successResponse({offers:offers.data??[],submissions:submissions.data??[],change_requests:changes.data??[],suppliers:suppliers.data??[],products:products.data??[],referenced_offers:offerNames.data??[],categories:categories.data??[],currencies:currencies.data??[]},"Supplier catalogue review queue loaded.",{requestId:context.requestId,cacheControl:"no-store"});
 }
 const body=await parseJsonRequest(request,4096);assertObject(body);
 if(Object.keys(body).some(k=>!["action","target_id","decision","review_note","category_id"].includes(k)))throw new ValidationError("The supplier review request contains unsupported fields.");
 const action=typeof body.action==="string"?body.action:"",targetId=typeof body.target_id==="string"?body.target_id:"",decision=typeof body.decision==="string"?body.decision:"";
 const note=typeof body.review_note==="string"?body.review_note.trim():"";
 const categoryId=typeof body.category_id==="string"&&body.category_id?body.category_id:null;
 if(!UUID.test(targetId)||!["approve","reject"].includes(decision))throw new ValidationError("Choose a valid review target and decision.");
 if(categoryId&&!UUID.test(categoryId))throw new ValidationError("Choose a valid Rewario product category.");
 let rpc="",args:Record<string,unknown>={p_actor_user_id:user.id,p_decision:decision,p_review_note:note||null};
 if(action==="review_offer"){rpc="review_supplier_product_offer_atomic";args={...args,p_offer_id:targetId};}
 else if(action==="review_product"){rpc="review_supplier_product_submission_atomic";args={...args,p_submission_id:targetId,p_category_id:categoryId};}
 else if(action==="review_change"){rpc="review_supplier_offer_change_atomic";args={...args,p_request_id:targetId,p_request_id_text:context.requestId};}
 else return badRequestResponse("Choose a supported supplier review action.",{requestId:context.requestId});
 const {data,error}=await service.rpc(rpc,args);
 if(error){if(["22023","23505","55000","P0002"].includes(error.code??""))return badRequestResponse(error.message,{requestId:context.requestId});throw new Error("The supplier catalogue decision could not be saved.");}
 return successResponse(data,"Supplier catalogue decision recorded.",{requestId:context.requestId});
},{functionName:"admin-supplier-catalogue",allowedMethods:["GET","POST"]});
Deno.serve(handler);

import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { badRequestResponse, forbiddenResponse, successResponse } from "../_shared/response.ts";

const POLICY:RateLimitPolicy={name:"supplier-catalogue",limit:40,windowSeconds:900};
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const handler=createEdgeHandler(async(request,context)=>{
 const user=await requireAuthenticatedUser(request,createSupabaseUserClient(request));
 const service=createSupabaseServiceRoleClient();
 await requireRateLimit({policy:POLICY,identifier:user.id+":"+getRequestIpIdentifier(request),store:createSupabaseRateLimitStore(service)});
 const supplierId=new URL(request.url).searchParams.get("supplierId")??"";
 if(!UUID.test(supplierId))return badRequestResponse("Choose a valid supplier account.",{requestId:context.requestId});
 const membership=await service.from("supplier_members").select("member_role,membership_status,can_manage_products").eq("supplier_id",supplierId).eq("user_id",user.id).eq("membership_status","active").maybeSingle();
 if(membership.error)throw new Error("Supplier membership could not be checked.");
 if(!membership.data)return forbiddenResponse("You do not have access to this supplier account.",{requestId:context.requestId});
 const supplier=await service.from("suppliers").select("supplier_status,verification_status,agreement_status").eq("id",supplierId).maybeSingle();
 if(supplier.error)throw new Error("Supplier status could not be checked.");
 if(!supplier.data||supplier.data.supplier_status!=="active"||supplier.data.verification_status!=="verified"||supplier.data.agreement_status!=="signed")
  return forbiddenResponse("Catalogue submissions are available only to active, verified suppliers with a signed agreement.",{requestId:context.requestId});
 const [products,offers,submissions,categories,currencies,changeRequests]=await Promise.all([
  service.from("marketplace_products").select("id,product_reference,product_name,brand_name,product_type,product_status").eq("product_status","published").eq("is_marketplace_eligible",true).order("product_name").limit(150),
  service.from("supplier_product_offers").select("id,offer_reference,product_id,variant_id,supplier_sku,currency_code,supplier_price_minor,minimum_order_quantity,available_quantity,stock_status,lead_time_days,offer_status,valid_until,created_at,updated_at").eq("supplier_id",supplierId).order("created_at",{ascending:false}).limit(100),
  service.from("supplier_product_submissions").select("id,submission_reference,proposed_product_name,proposed_brand_name,proposed_product_type,proposed_currency_code,proposed_supplier_price_minor,submission_status,created_at,updated_at").eq("supplier_id",supplierId).order("created_at",{ascending:false}).limit(100),
  service.from("marketplace_categories").select("id,category_name").eq("is_active",true).order("category_name").limit(150),
  service.from("currencies").select("currency_code,currency_name,minor_unit_exponent").eq("is_active",true).order("currency_code").limit(100),
  service.from("supplier_offer_change_requests").select("id,request_reference,offer_id,proposed_changes,request_status,review_note,created_at,reviewed_at").eq("supplier_id",supplierId).order("created_at",{ascending:false}).limit(100),
 ]);
 if(products.error||offers.error||submissions.error||categories.error||currencies.error||changeRequests.error)throw new Error("Supplier catalogue records could not be loaded.");
 const productMap=new Map((products.data??[]).map(x=>[x.id,x]));
 const supplierOffers=(offers.data??[]).map(offer=>({...offer,product:productMap.get(offer.product_id)??null}));
 return successResponse({
  products:products.data??[],offers:supplierOffers,submissions:submissions.data??[],change_requests:changeRequests.data??[],
  categories:categories.data??[],currencies:currencies.data??[],
  capabilities:{manageProducts:membership.data.member_role==="owner"||membership.data.member_role==="manager"||membership.data.can_manage_products===true}
 },"Supplier catalogue records loaded.",{requestId:context.requestId,cacheControl:"no-store"});
},{functionName:"supplier-catalogue",allowedMethods:["GET"]});
Deno.serve(handler);

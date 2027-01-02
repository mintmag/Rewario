import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { parseJsonRequest, assertObject, ValidationError } from "../_shared/validation.ts";
import { badRequestResponse, forbiddenResponse, successResponse } from "../_shared/response.ts";

const POLICY:RateLimitPolicy={name:"supplier-finance",limit:20,windowSeconds:900};
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
async function digest(value:unknown){const bytes=new TextEncoder().encode(JSON.stringify(value));const hash=await crypto.subtle.digest("SHA-256",bytes);return [...new Uint8Array(hash)].map(x=>x.toString(16).padStart(2,"0")).join("");}
const handler=createEdgeHandler(async(request,context)=>{
 const user=await requireAuthenticatedUser(request,createSupabaseUserClient(request)),service=createSupabaseServiceRoleClient();
 await requireRateLimit({policy:POLICY,identifier:user.id+":"+getRequestIpIdentifier(request),store:createSupabaseRateLimitStore(service)});
 const url=new URL(request.url),supplierId=url.searchParams.get("supplierId")||"";
 if(!UUID.test(supplierId))return badRequestResponse("Choose a valid supplier account.",{requestId:context.requestId});
 const membership=await service.from("supplier_members").select("id,member_role,can_manage_prices,membership_status").eq("supplier_id",supplierId).eq("user_id",user.id).eq("membership_status","active").maybeSingle();
 if(membership.error)throw new Error("Supplier access could not be checked.");
 if(!membership.data)return forbiddenResponse("You do not have access to this supplier account.",{requestId:context.requestId});
 const supplier=await service.from("suppliers").select("supplier_status,verification_status,agreement_status").eq("id",supplierId).maybeSingle();
 if(supplier.error)throw new Error("Supplier status could not be checked.");
 if(!supplier.data||supplier.data.supplier_status!=="active"||supplier.data.verification_status!=="verified"||supplier.data.agreement_status!=="signed")return forbiddenResponse("Supplier finance workspace requires an active verified supplier agreement.",{requestId:context.requestId});
 if(request.method==="GET"){
  const [orders,invoices,payments]=await Promise.all([
   service.from("surprise_procurement_orders").select("id,procurement_reference,currency_code,total_cost_minor,procurement_status").eq("supplier_id",supplierId).not("procurement_status","in", "(draft,cancelled,failed)").order("created_at",{ascending:false}).limit(100),
   service.from("supplier_procurement_invoices").select("id,invoice_reference,supplier_invoice_number,procurement_order_id,invoice_date,due_date,currency_code,invoice_total_minor,invoice_status,review_note,created_at").eq("supplier_id",supplierId).order("created_at",{ascending:false}).limit(100),
   service.from("supplier_procurement_payments").select("id,payment_reference,currency_code,amount_minor,payment_method,external_reference,paid_at").eq("supplier_id",supplierId).order("paid_at",{ascending:false}).limit(100)
  ]);
  if(orders.error||invoices.error||payments.error)throw new Error("Supplier invoice and settlement records could not be loaded.");
  const documentInvoiceIds=(invoices.data||[]).map(x=>x.id);
  const documents=documentInvoiceIds.length?await service.from("supplier_procurement_invoice_documents").select("id,invoice_id,document_reference,original_file_name,file_size_bytes,document_status,uploaded_at,review_note").in("invoice_id",documentInvoiceIds).order("uploaded_at",{ascending:false}):{data:[],error:null};
  if(documents.error)throw new Error("Supplier invoice document statuses could not be loaded.");
  const supplierDocuments=(documents.data||[]).map(doc=>({...doc,review_note:doc.document_status==="rejected"?doc.review_note:null}));
  const invoiceIds=(invoices.data||[]).map(x=>x.id);
  const allocations=invoiceIds.length?await service.from("supplier_procurement_payment_allocations").select("invoice_id,amount_minor,payment_id").in("invoice_id",invoiceIds):{data:[],error:null};
  if(allocations.error)throw new Error("Supplier payment allocations could not be loaded.");
  const paid=new Map<string,bigint>();for(const a of allocations.data||[])paid.set(a.invoice_id,(paid.get(a.invoice_id)||0n)+BigInt(String(a.amount_minor)));
  return successResponse({orders:orders.data||[],documents:supplierDocuments,allocations:allocations.data||[],invoices:(invoices.data||[]).map(i=>({...i,review_note:i.invoice_status==="rejected"?i.review_note:null,paid_minor:String(paid.get(i.id)||0n),outstanding_minor:String(BigInt(String(i.invoice_total_minor))-(paid.get(i.id)||0n))})),payments:payments.data||[],canSubmit:membership.data.member_role==="owner"||membership.data.member_role==="manager"||membership.data.can_manage_prices===true},"Supplier finance records loaded.",{requestId:context.requestId,cacheControl:"no-store"});
 }
 const body=await parseJsonRequest(request,4096);assertObject(body);
 const allowed=["action","order_id","invoice_number","invoice_date","due_date","currency_code","total_minor","note","idempotency_key"];
 if(Object.keys(body).some(k=>!allowed.includes(k)))throw new ValidationError("Unsupported supplier invoice field.");
 if(body.action!=="submit_invoice"||!UUID.test(String(body.order_id||""))||!UUID.test(String(body.idempotency_key||"")))throw new ValidationError("Choose a valid purchase order and retry key.");
 const invoiceNumber=typeof body.invoice_number==="string"?body.invoice_number.trim():"";
 const invoiceDate=typeof body.invoice_date==="string"?body.invoice_date:"";
 const dueDate=body.due_date===null||body.due_date===""?null:typeof body.due_date==="string"?body.due_date:null;
 const currency=typeof body.currency_code==="string"?body.currency_code:"";
 const amount=Number(body.total_minor);
 if(invoiceNumber.length<2||invoiceNumber.length>100||!/^\d{4}-\d{2}-\d{2}$/.test(invoiceDate)||(dueDate!==null&&!/^\d{4}-\d{2}-\d{2}$/.test(dueDate))||!/^[A-Z]{3}$/.test(currency)||!Number.isSafeInteger(amount)||amount<=0)throw new ValidationError("Check the invoice number, dates, currency and total.");
 const canonical={supplierId,orderId:body.order_id,invoiceNumber,invoiceDate,dueDate,currency,totalMinor:amount,note:typeof body.note==="string"?body.note.trim():null};
 const {data,error}=await service.rpc("submit_supplier_procurement_invoice_atomic",{p_actor_user_id:user.id,p_supplier_id:supplierId,p_order_id:body.order_id,p_invoice_number:invoiceNumber,p_invoice_date:invoiceDate,p_due_date:dueDate,p_currency_code:currency,p_total_minor:amount,p_note:canonical.note,p_idempotency_key:body.idempotency_key,p_payload_hash:await digest(canonical)});
 if(error){if(["22023","23505","42501","55000"].includes(error.code||""))return badRequestResponse(error.message,{requestId:context.requestId});throw new Error("Supplier invoice could not be submitted.");}
 return successResponse(data,"Invoice submitted for Rewario finance review.",{requestId:context.requestId});
},{functionName:"supplier-finance",allowedMethods:["GET","POST"]});
Deno.serve(handler);

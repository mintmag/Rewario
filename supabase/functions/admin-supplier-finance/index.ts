import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { requireAnyPermission } from "../_shared/permissions.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { parseJsonRequest, assertObject, ValidationError } from "../_shared/validation.ts";
import { badRequestResponse, successResponse } from "../_shared/response.ts";

const POLICY:RateLimitPolicy={name:"admin-supplier-finance",limit:30,windowSeconds:900};
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
async function digest(value:unknown){const bytes=new TextEncoder().encode(JSON.stringify(value));const hash=await crypto.subtle.digest("SHA-256",bytes);return [...new Uint8Array(hash)].map(x=>x.toString(16).padStart(2,"0")).join("");}
const handler=createEdgeHandler(async(request,context)=>{
 const user=await requireAuthenticatedUser(request,createSupabaseUserClient(request));
 const service=createSupabaseServiceRoleClient();
 await requireAnyPermission(user.id,["review_suppliers"],service,{scopeType:"global",scopeId:"*"});
 await requireRateLimit({policy:POLICY,identifier:user.id+":"+getRequestIpIdentifier(request),store:createSupabaseRateLimitStore(service)});
 if(request.method==="GET"){
  const reportResult=await service.rpc("get_supplier_finance_reconciliation_report",{p_actor_user_id:user.id,p_as_of_date:new Date().toISOString().slice(0,10)});
  if(reportResult.error)throw new Error("Supplier finance reconciliation report could not be loaded.");
  const [invoices,payments,currencies]=await Promise.all([
   service.from("supplier_procurement_invoices").select("id,invoice_reference,supplier_id,procurement_order_id,supplier_invoice_number,invoice_date,due_date,currency_code,invoice_total_minor,invoice_status,invoice_note,review_note,created_at,reviewed_at").order("created_at",{ascending:false}).limit(150),
   service.from("supplier_procurement_payments").select("id,payment_reference,supplier_id,currency_code,amount_minor,payment_method,external_reference,paid_at,recorded_by,payment_note").order("paid_at",{ascending:false}).limit(150),
   service.from("currencies").select("currency_code,currency_name,minor_unit_exponent").eq("is_active",true).limit(100)
  ]);
  if(invoices.error||payments.error||currencies.error)throw new Error("Supplier finance records could not be loaded.");
  const invoiceIdsForDocs=(invoices.data||[]).map(x=>x.id);
  const documentResult=invoiceIdsForDocs.length?await service.from("supplier_procurement_invoice_documents").select("id,invoice_id,supplier_id,document_reference,original_file_name,file_size_bytes,sha256_hex,document_status,uploaded_by,uploaded_at,reviewed_by,reviewed_at,review_note,storage_object_path").in("invoice_id",invoiceIdsForDocs).order("uploaded_at",{ascending:false}).order("id",{ascending:false}).limit(300):{data:[],error:null};
  if(documentResult.error)throw new Error("Supplier invoice documents could not be loaded.");
  const paymentEvidenceResult=await service.from("supplier_procurement_payment_evidence").select("id,supplier_id,invoice_id,payment_id,evidence_reference,external_reference,amount_minor,currency_code,original_file_name,mime_type,file_size_bytes,sha256_hex,evidence_status,uploaded_by,uploaded_at,reviewed_by,reviewed_at,review_note,storage_object_path").order("uploaded_at",{ascending:false}).limit(200);
  if(paymentEvidenceResult.error)throw new Error("Supplier payment evidence could not be loaded.");
  const paymentEvidence=[];
  for(const evidence of paymentEvidenceResult.data||[]){
   const signed=await service.storage.from("rewario-supplier-payment-evidence-private").createSignedUrl(evidence.storage_object_path,60,{download:evidence.original_file_name});
   const downloadUrl=signed.error?null:signed.data?.signedUrl||null;
   if(downloadUrl){const audit=await service.from("supplier_activity_events").insert({supplier_id:evidence.supplier_id,actor_user_id:user.id,event_type:"payment_evidence_access_link_issued",target_type:"procurement_payment_evidence",target_id:evidence.id,details:{evidence_reference:evidence.evidence_reference,sha256:evidence.sha256_hex,link_lifetime_seconds:60}});if(audit.error)throw new Error("Payment evidence access could not be audited.");}
   paymentEvidence.push({...evidence,download_url:downloadUrl});
  }
  const documents=[];
  for(const doc of documentResult.data||[]){
   const signed=await service.storage.from("rewario-supplier-invoice-private").createSignedUrl(doc.storage_object_path,60,{download:doc.original_file_name});
   const downloadUrl=signed.error?null:signed.data?.signedUrl||null;
   if(downloadUrl){
    const audit=await service.from("supplier_activity_events").insert({supplier_id:doc.supplier_id,actor_user_id:user.id,event_type:"invoice_document_access_link_issued",target_type:"procurement_invoice",target_id:doc.invoice_id,details:{document_id:doc.id,document_reference:doc.document_reference,sha256:doc.sha256_hex,link_lifetime_seconds:60}});
    if(audit.error)throw new Error("Invoice document access could not be audited.");
   }
   documents.push({...doc,download_url:downloadUrl});
  }
  const supplierIds=[...new Set([...(invoices.data||[]).map(x=>x.supplier_id),...(payments.data||[]).map(x=>x.supplier_id)])];
  const invoiceIds=(invoices.data||[]).map(x=>x.id);
  const orderIds=[...new Set((invoices.data||[]).map(x=>x.procurement_order_id))];
  const [suppliers,allocations,orders]=await Promise.all([
   supplierIds.length?service.from("suppliers").select("id,supplier_reference,legal_business_name,trading_name,supplier_status,verification_status,agreement_status").in("id",supplierIds):{data:[],error:null},
   invoiceIds.length?service.from("supplier_procurement_payment_allocations").select("invoice_id,payment_id,amount_minor").in("invoice_id",invoiceIds):{data:[],error:null},
   orderIds.length?service.from("surprise_procurement_orders").select("id,procurement_reference,currency_code,total_cost_minor,procurement_status").in("id",orderIds):{data:[],error:null}
  ]);
  if(suppliers.error||allocations.error||orders.error)throw new Error("Supplier finance references could not be loaded.");
  const orderMap=new Map((orders.data||[]).map(x=>[x.id,x]));
  const paid=new Map<string,bigint>();
  for(const row of allocations.data||[])paid.set(row.invoice_id,(paid.get(row.invoice_id)||0n)+BigInt(String(row.amount_minor)));
  const supplierMap=new Map((suppliers.data||[]).map(x=>[x.id,x]));
  return successResponse({
   reconciliation_report:reportResult.data,
   payment_evidence:paymentEvidence,documents,invoices:(invoices.data||[]).map(row=>({...row,paid_minor:String(paid.get(row.id)||0n),outstanding_minor:String(BigInt(String(row.invoice_total_minor))-(paid.get(row.id)||0n)),supplier:supplierMap.get(row.supplier_id)||null,procurement_order:orderMap.get(row.procurement_order_id)||null})),
   payments:(payments.data||[]).map(row=>({...row,supplier:supplierMap.get(row.supplier_id)||null})),
   allocations:allocations.data||[],orders:orders.data||[],currencies:currencies.data||[]
  },"Supplier finance queue loaded.",{requestId:context.requestId,cacheControl:"no-store"});
 }
 const body=await parseJsonRequest(request,8192);assertObject(body);
 const action=typeof body.action==="string"?body.action:"";
 const key=typeof body.idempotency_key==="string"?body.idempotency_key:"";
 if(!UUID.test(key))throw new ValidationError("A valid idempotency key is required.");
 let rpc="",args:Record<string,unknown>={},canonical:Record<string,unknown>={action};
 if(action==="review_invoice"){
  const invoiceId=typeof body.invoice_id==="string"?body.invoice_id:"";
  const decision=typeof body.decision==="string"?body.decision:"";
  const note=typeof body.note==="string"?body.note.trim():"";
  if(!UUID.test(invoiceId)||!["approve","reject"].includes(decision))throw new ValidationError("Choose a valid invoice and review decision.");
  if(decision==="reject"&&note.length<5)throw new ValidationError("A rejection reason of at least five characters is required.");
  if(note.length>2000)throw new ValidationError("Review note is too long.");
  canonical={action,invoiceId,decision,note:note||null};
  rpc="review_supplier_procurement_invoice_atomic";
  args={p_actor_user_id:user.id,p_invoice_id:invoiceId,p_decision:decision,p_note:note||null,p_idempotency_key:key,p_payload_hash:await digest(canonical)};
 }else if(action==="record_payment"){
  const supplierId=typeof body.supplier_id==="string"?body.supplier_id:"";
  const invoiceId=typeof body.invoice_id==="string"?body.invoice_id:"";
  const amount=typeof body.amount_minor==="string"?body.amount_minor:String(body.amount_minor??"");
  const currency=typeof body.currency_code==="string"?body.currency_code:"";
  const method=typeof body.method==="string"?body.method:"";
  const reference=typeof body.external_reference==="string"?body.external_reference.trim():"";
  const paidAt=typeof body.paid_at==="string"?body.paid_at:"";
  const note=typeof body.note==="string"?body.note.trim():"";
  if(!UUID.test(supplierId)||!UUID.test(invoiceId)||!/^([1-9][0-9]{0,12})$/.test(amount)||! /^[A-Z]{3}$/.test(currency)||!["bank_transfer","cash","other"].includes(method)||reference.length<3||reference.length>120||!Number.isFinite(Date.parse(paidAt))||note.length>2000)throw new ValidationError("Check the supplier, invoice, amount, currency, payment method, external reference and paid date.");
  canonical={action,supplierId,invoiceId,amount,currency,method,reference,paidAt,note:note||null};
  rpc="record_supplier_procurement_payment_atomic";
  args={p_actor_user_id:user.id,p_supplier_id:supplierId,p_invoice_id:invoiceId,p_amount_minor:amount,p_currency_code:currency,p_method:method,p_external_reference:reference,p_paid_at:paidAt,p_note:note||null,p_idempotency_key:key,p_payload_hash:await digest(canonical)};
 }else return badRequestResponse("Choose a supported supplier finance action.",{requestId:context.requestId});
 const {data,error}=await service.rpc(rpc,args);
 if(error){
  if(["22023","23505","42501","55000","P0002"].includes(error.code||""))return badRequestResponse(error.message,{requestId:context.requestId});
  throw new Error("The supplier finance action could not be completed.");
 }
 return successResponse(data,action==="review_invoice"?"Invoice decision recorded.":"External supplier payment recorded and allocated.",{requestId:context.requestId});
},{functionName:"admin-supplier-finance",allowedMethods:["GET","POST"]});
Deno.serve(handler);

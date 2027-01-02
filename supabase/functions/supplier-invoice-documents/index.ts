import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { requireAnyPermission } from "../_shared/permissions.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { parseJsonRequest, assertObject, ValidationError } from "../_shared/validation.ts";
import { badRequestResponse, forbiddenResponse, successResponse } from "../_shared/response.ts";

const BUCKET="rewario-supplier-invoice-private",MAX_BYTES=10*1024*1024;
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const POLICY:RateLimitPolicy={name:"supplier-invoice-documents",limit:20,windowSeconds:900};
function cleanName(value:string){let name=value;try{name=decodeURIComponent(name)}catch{name="invoice.pdf"}return name.normalize("NFKC").replace(/[\u0000-\u001f\u007f/\\]/g,"_").replace(/\s+/g," ").trim().slice(0,180)||"invoice.pdf";}
async function readPdf(request:Request){if(!request.body)throw new Error("A PDF file is required.");const reader=request.body.getReader(),chunks:Uint8Array[]=[];let total=0;try{while(true){const part=await reader.read();if(part.done)break;total+=part.value.byteLength;if(total>MAX_BYTES){await reader.cancel();throw new Error("The invoice PDF exceeds the 10 MB limit.");}chunks.push(part.value)}}finally{reader.releaseLock()}if(total<8)throw new Error("The invoice PDF is empty or invalid.");const bytes=new Uint8Array(total);let offset=0;for(const c of chunks){bytes.set(c,offset);offset+=c.byteLength;}if(new TextDecoder().decode(bytes.subarray(0,5))!=="%PDF-")throw new Error("The uploaded file is not a valid PDF.");return bytes;}
async function hash(bytes:Uint8Array){const input=new ArrayBuffer(bytes.byteLength);new Uint8Array(input).set(bytes);const digest=await crypto.subtle.digest("SHA-256",input);return [...new Uint8Array(digest)].map(x=>x.toString(16).padStart(2,"0")).join("");}
const handler=createEdgeHandler(async(request,context)=>{
 const user=await requireAuthenticatedUser(request,createSupabaseUserClient(request)),service=createSupabaseServiceRoleClient();
 await requireRateLimit({policy:POLICY,identifier:user.id+":"+getRequestIpIdentifier(request),store:createSupabaseRateLimitStore(service)});
 const url=new URL(request.url);
 if(request.method==="GET"){
  await requireAnyPermission(user.id,["review_suppliers"],service,{scopeType:"global",scopeId:"*"});
  const invoiceId=url.searchParams.get("invoiceId")||"";
  if(!UUID.test(invoiceId))return badRequestResponse("A valid invoice ID is required.",{requestId:context.requestId});
  const rows=await service.from("supplier_procurement_invoice_documents").select("id,document_reference,original_file_name,file_size_bytes,sha256_hex,document_status,uploaded_by,uploaded_at,reviewed_by,reviewed_at,review_note,storage_object_path").eq("invoice_id",invoiceId).order("uploaded_at",{ascending:false}).limit(20);
  if(rows.error)throw new Error("Invoice documents could not be loaded.");
  const documents=[];
  for(const row of rows.data||[]){const signed=await service.storage.from(BUCKET).createSignedUrl(row.storage_object_path,60,{download:row.original_file_name});documents.push({...row,download_url:signed.error?null:signed.data?.signedUrl||null});}
  return successResponse({documents,download_link_lifetime_seconds:60},"Private invoice documents loaded.",{requestId:context.requestId,cacheControl:"no-store"});
 }
 if(request.method!=="POST")return badRequestResponse("Unsupported request method.",{requestId:context.requestId});
 const action=request.headers.get("X-Rewario-Action")||"";
 if(action==="upload"){
  const supplierId=request.headers.get("X-Supplier-Id")||"",invoiceId=request.headers.get("X-Invoice-Id")||"";
  if(!UUID.test(supplierId)||!UUID.test(invoiceId))return badRequestResponse("Choose a valid supplier invoice.",{requestId:context.requestId});
  const membership=await service.from("supplier_members").select("id,member_role,can_manage_prices").eq("supplier_id",supplierId).eq("user_id",user.id).eq("membership_status","active").maybeSingle();
  if(membership.error)throw new Error("Supplier membership could not be checked.");
  if(!membership.data||!(["owner","manager"].includes(membership.data.member_role)||membership.data.can_manage_prices===true))return forbiddenResponse("You do not have permission to submit supplier invoices.",{requestId:context.requestId});
  const invoice=await service.from("supplier_procurement_invoices").select("id,invoice_status").eq("id",invoiceId).eq("supplier_id",supplierId).maybeSingle();
  if(invoice.error)throw new Error("Invoice status could not be checked.");
  if(!invoice.data||!["submitted","under_review"].includes(invoice.data.invoice_status))return badRequestResponse("This invoice is no longer accepting supporting documents.",{requestId:context.requestId});
  if((request.headers.get("Content-Type")||"").split(";")[0].trim().toLowerCase()!=="application/pdf")return badRequestResponse("Only PDF invoices are accepted.",{requestId:context.requestId});
  let bytes:Uint8Array;try{bytes=await readPdf(request)}catch(error){return badRequestResponse(error instanceof Error?error.message:"The PDF could not be read.",{requestId:context.requestId});}
  const fileHash=await hash(bytes),fileName=cleanName(request.headers.get("X-File-Name")||"invoice.pdf");
  const objectPath="supplier-invoices/"+supplierId+"/"+invoiceId+"/"+crypto.randomUUID();
  const storage=service.storage.from(BUCKET),uploaded=await storage.upload(objectPath,bytes,{contentType:"application/pdf",cacheControl:"0",upsert:false});
  if(uploaded.error)throw new Error("The invoice PDF could not be stored privately.");
  const registered=await service.rpc("register_supplier_invoice_document",{p_actor_user_id:user.id,p_supplier_id:supplierId,p_invoice_id:invoiceId,p_file_name:fileName,p_file_size_bytes:bytes.byteLength,p_sha256_hex:fileHash,p_storage_object_path:objectPath});
  if(registered.error){await storage.remove([objectPath]);if(["22023","42501","55000"].includes(registered.error.code||""))return badRequestResponse(registered.error.message,{requestId:context.requestId});throw new Error("The private PDF was stored but its document record could not be finalised.");}
  return successResponse({document_id:registered.data,sha256:fileHash,status:"pending_review"},"Invoice PDF uploaded securely and queued for finance verification.",{requestId:context.requestId,status:201,cacheControl:"no-store"});
 }
 if(action==="review"){
  await requireAnyPermission(user.id,["review_suppliers"],service,{scopeType:"global",scopeId:"*"});
  const body=await parseJsonRequest(request,4096);assertObject(body);
  const id=typeof body.document_id==="string"?body.document_id:"",decision=typeof body.decision==="string"?body.decision:"",note=typeof body.note==="string"?body.note.trim():"";
  if(!UUID.test(id)||!["verify","reject"].includes(decision)||(decision==="reject"&&note.length<5)||note.length>2000)throw new ValidationError("Check the document review decision and note.");
  const result=await service.rpc("review_supplier_invoice_document_atomic",{p_actor_user_id:user.id,p_document_id:id,p_decision:decision,p_note:note||null});
  if(result.error){if(["22023","42501","55000","P0002"].includes(result.error.code||""))return badRequestResponse(result.error.message,{requestId:context.requestId});throw new Error("Invoice document review could not be recorded.");}
  return successResponse(result.data,"Invoice document review recorded.",{requestId:context.requestId,cacheControl:"no-store"});
 }
 return badRequestResponse("Choose a supported invoice document action.",{requestId:context.requestId});
},{functionName:"supplier-invoice-documents",allowedMethods:["GET","POST"]});
Deno.serve(handler);

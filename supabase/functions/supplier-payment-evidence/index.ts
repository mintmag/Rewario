import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { requireAnyPermission } from "../_shared/permissions.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { parseJsonRequest, assertObject, ValidationError } from "../_shared/validation.ts";
import { badRequestResponse, successResponse } from "../_shared/response.ts";

const BUCKET="rewario-supplier-payment-evidence-private",MAX_BYTES=10*1024*1024;
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MIME=new Set(["application/pdf","image/jpeg","image/png","image/webp"]);
const POLICY:RateLimitPolicy={name:"supplier-payment-evidence",limit:20,windowSeconds:900};
function cleanName(value:string){let name=value;try{name=decodeURIComponent(name)}catch{name="payment-evidence"}return name.normalize("NFKC").replace(/[\u0000-\u001f\u007f/\\]/g,"_").replace(/\s+/g," ").trim().slice(0,180)||"payment-evidence";}
async function readBytes(request:Request,mime:string){if(!request.body)throw new Error("A payment evidence file is required.");const reader=request.body.getReader(),chunks:Uint8Array[]=[];let total=0;try{while(true){const part=await reader.read();if(part.done)break;total+=part.value.byteLength;if(total>MAX_BYTES){await reader.cancel();throw new Error("Payment evidence exceeds the 10 MB limit.");}chunks.push(part.value)}}finally{reader.releaseLock()}if(total<8)throw new Error("The payment evidence file is empty or invalid.");const bytes=new Uint8Array(total);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}const head=new TextDecoder().decode(bytes.subarray(0,16));const valid=mime==="application/pdf"?head.startsWith("%PDF-"):mime==="image/jpeg"?bytes[0]===0xff&&bytes[1]===0xd8&&bytes[2]===0xff:mime==="image/png"?bytes[0]===0x89&&bytes[1]===0x50&&bytes[2]===0x4e&&bytes[3]===0x47&&bytes[4]===0x0d&&bytes[5]===0x0a&&bytes[6]===0x1a&&bytes[7]===0x0a:head.startsWith("RIFF")&&head.slice(8,12)==="WEBP";if(!valid)throw new Error("The file signature does not match its declared file type.");return bytes;}
async function hash(bytes:Uint8Array){const input=new ArrayBuffer(bytes.byteLength);new Uint8Array(input).set(bytes);const digest=await crypto.subtle.digest("SHA-256",input);return [...new Uint8Array(digest)].map(x=>x.toString(16).padStart(2,"0")).join("");}
const handler=createEdgeHandler(async(request,context)=>{
 const user=await requireAuthenticatedUser(request,createSupabaseUserClient(request)),service=createSupabaseServiceRoleClient();
 await requireAnyPermission(user.id,["review_suppliers"],service,{scopeType:"global",scopeId:"*"});
 await requireRateLimit({policy:POLICY,identifier:user.id+":"+getRequestIpIdentifier(request),store:createSupabaseRateLimitStore(service)});
 if(request.method==="GET"){
  const invoiceId=new URL(request.url).searchParams.get("invoiceId")||"";
  if(invoiceId&&!UUID.test(invoiceId))return badRequestResponse("A valid invoice ID is required.",{requestId:context.requestId});
  let query=service.from("supplier_procurement_payment_evidence").select("id,supplier_id,invoice_id,payment_id,evidence_reference,external_reference,amount_minor,currency_code,original_file_name,mime_type,file_size_bytes,sha256_hex,evidence_status,uploaded_by,uploaded_at,reviewed_by,reviewed_at,review_note,storage_object_path").order("uploaded_at",{ascending:false}).limit(200);
  if(invoiceId)query=query.eq("invoice_id",invoiceId);
  const rows=await query;if(rows.error)throw new Error("Supplier payment evidence could not be loaded.");
  const evidence=[];
  for(const row of rows.data||[]){const signed=await service.storage.from(BUCKET).createSignedUrl(row.storage_object_path,60,{download:row.original_file_name});const url=signed.error?null:signed.data?.signedUrl||null;if(url){const audit=await service.from("supplier_activity_events").insert({supplier_id:row.supplier_id,actor_user_id:user.id,event_type:"payment_evidence_access_link_issued",target_type:"procurement_payment_evidence",target_id:row.id,details:{evidence_reference:row.evidence_reference,sha256:row.sha256_hex,link_lifetime_seconds:60}});if(audit.error)throw new Error("Payment evidence access could not be audited.");}evidence.push({...row,download_url:url});}
  return successResponse({evidence,download_link_lifetime_seconds:60},"Private supplier payment evidence loaded.",{requestId:context.requestId,cacheControl:"no-store"});
 }
 if(request.method!=="POST")return badRequestResponse("Unsupported request method.",{requestId:context.requestId});
 const action=request.headers.get("X-Rewario-Action")||"";
 if(action==="upload"){
  const supplierId=request.headers.get("X-Supplier-Id")||"",invoiceId=request.headers.get("X-Invoice-Id")||"";
  const reference=request.headers.get("X-External-Reference")||"",amount=request.headers.get("X-Amount-Minor")||"";
  const mime=(request.headers.get("Content-Type")||"").split(";")[0].trim().toLowerCase();
  if(!UUID.test(supplierId)||!UUID.test(invoiceId)||reference.trim().length<3||reference.trim().length>120||! /^[1-9][0-9]{0,12}$/.test(amount)||!MIME.has(mime))return badRequestResponse("Check the supplier, invoice, payment reference, amount and file type.",{requestId:context.requestId});
  let bytes:Uint8Array;try{bytes=await readBytes(request,mime)}catch(error){return badRequestResponse(error instanceof Error?error.message:"The evidence file could not be read.",{requestId:context.requestId});}
  const fileName=cleanName(request.headers.get("X-File-Name")||"payment-evidence"),sha=await hash(bytes);
  const objectPath="supplier-payments/"+supplierId+"/"+invoiceId+"/"+crypto.randomUUID(),storage=service.storage.from(BUCKET);
  const uploaded=await storage.upload(objectPath,bytes,{contentType:mime,cacheControl:"0",upsert:false});if(uploaded.error)throw new Error("Payment evidence could not be stored privately.");
  const registered=await service.rpc("register_supplier_payment_evidence",{p_actor_user_id:user.id,p_supplier_id:supplierId,p_invoice_id:invoiceId,p_external_reference:reference.trim(),p_amount_minor:amount,p_file_name:fileName,p_mime_type:mime,p_file_size_bytes:bytes.byteLength,p_sha256_hex:sha,p_storage_object_path:objectPath});
  if(registered.error){await storage.remove([objectPath]);if(["22023","42501","55000","23505"].includes(registered.error.code||""))return badRequestResponse(registered.error.message,{requestId:context.requestId});throw new Error("Payment evidence could not be registered.");}
  return successResponse({evidence_id:registered.data,sha256:sha,status:"pending_review"},"Payment evidence uploaded and queued for independent verification.",{requestId:context.requestId,status:201,cacheControl:"no-store"});
 }
 if(action==="review"){
  const body=await parseJsonRequest(request,4096);assertObject(body);
  const id=typeof body.evidence_id==="string"?body.evidence_id:"",decision=typeof body.decision==="string"?body.decision:"",note=typeof body.note==="string"?body.note.trim():"";
  if(!UUID.test(id)||!["verify","reject"].includes(decision)||(decision==="reject"&&note.length<5)||note.length>2000)throw new ValidationError("Check the payment evidence review decision and note.");
  const result=await service.rpc("review_supplier_payment_evidence_atomic",{p_actor_user_id:user.id,p_evidence_id:id,p_decision:decision,p_note:note||null});
  if(result.error){if(["22023","42501","55000","P0002"].includes(result.error.code||""))return badRequestResponse(result.error.message,{requestId:context.requestId});throw new Error("Payment evidence review could not be recorded.");}
  return successResponse(result.data,"Payment evidence review recorded.",{requestId:context.requestId,cacheControl:"no-store"});
 }
 return badRequestResponse("Choose a supported payment evidence action.",{requestId:context.requestId});
},{functionName:"supplier-payment-evidence",allowedMethods:["GET","POST"]});
Deno.serve(handler);

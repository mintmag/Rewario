/** Staff-only short-lived release of an integrity-verified physical-card PDF. */
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { requirePermission } from "../_shared/permissions.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { parseJsonRequest, ValidationError } from "../_shared/validation.ts";
import { conflictResponse, jsonResponse } from "../_shared/response.ts";

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const BUCKET="rewario-physical-card-production-private";

const handler=createEdgeHandler(async(request,context)=>{
  const userClient=createSupabaseUserClient(request);
  const user=await requireAuthenticatedUser(request,userClient);
  const service=createSupabaseServiceRoleClient();
  await requirePermission(user.id,"release_physical_card_print_file",service,{scopeType:"global",scopeId:"*"});

  const body=await parseJsonRequest(request,2048);
  if(!body||Object.keys(body).some(key=>key!=="artifact_id")||
    typeof body.artifact_id!=="string"||!UUID.test(body.artifact_id)){
    throw new ValidationError("The print release request is invalid.",[
      {path:"artifact_id",message:"Provide a valid production artifact identifier."}
    ]);
  }

  const authorised=await service.rpc("authorise_physical_card_print_file_release",{
    p_staff_user_id:user.id,p_artifact_id:body.artifact_id,p_request_id:context.requestId
  });
  if(authorised.error){
    if(["40001","42501","P0002","55000"].includes(authorised.error.code??"")){
      return conflictResponse("Print release is blocked. Re-run integrity verification and the pre-print gate, then resolve any current order or approval issue.",{requestId:context.requestId});
    }
    throw new Error("The physical-card print release could not be authorised.");
  }
  const data=authorised.data as {release_event_id:string;storage_bucket:string;storage_object_path:string;pdf_sha256:string};
  if(data.storage_bucket!==BUCKET||typeof data.storage_object_path!=="string"||
    data.storage_object_path.includes("..")||data.storage_object_path.startsWith("/")){
    throw new Error("The authorised print artifact path is invalid.");
  }
  const signed=await service.storage.from(BUCKET).createSignedUrl(data.storage_object_path,60,{
    download:"rewario-physical-card-"+body.artifact_id+".pdf"
  });
  if(signed.error||!signed.data?.signedUrl)throw new Error("A secure short-lived print link could not be created.");
  const recorded=await service.from("surprise_print_file_release_events")
    .update({release_status:"url_issued"})
    .eq("id",data.release_event_id).eq("staff_user_id",user.id).eq("release_status","authorised")
    .select("id").maybeSingle();
  if(recorded.error||!recorded.data){
    throw new Error("The print link was created but its audit confirmation failed. Do not use the link; request a fresh release.");
  }
  return jsonResponse({
    success:true,
    message:"Authorised print PDF released. The private link expires in 60 seconds.",
    data:{artifact_id:body.artifact_id,pdf_sha256:data.pdf_sha256,download_url:signed.data.signedUrl,expires_in_seconds:60},
    printer_dispatch:false
  },{requestId:context.requestId,cacheControl:"no-store"});
},{functionName:"release-physical-card-print-file",allowedMethods:["POST"]});

Deno.serve(handler);

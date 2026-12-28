/**
 * Rewario delivery dispatch controls for authorised operations administrators.
 * Lists only packed, dispatch-ready parcels and approved dispatch resources.
 */
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { requirePermission } from "../_shared/permissions.ts";
import { createSupabaseUserClient, createSupabaseServiceRoleClient } from "../_shared/supabase.ts";
import { badRequestResponse, successResponse } from "../_shared/response.ts";

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const handler=createEdgeHandler(async(request,context)=>{
 const userClient=createSupabaseUserClient(request);
 const user=await requireAuthenticatedUser(request,userClient);
 const service=createSupabaseServiceRoleClient();
 await requirePermission(user.id,"manage_delivery",service,{scopeType:"global",scopeId:"*"});
 if(request.method==="GET"){
  const [parcels,providers,agents,jobs]=await Promise.all([
   service.from("surprise_delivery_parcels").select("id,parcel_reference,parcel_status,fulfilment:surprise_fulfilments!inner(id,fulfilment_reference,fulfilment_status,surprise_orders!inner(order_reference))").in("parcel_status",["packed","ready_for_collection"]).limit(100),
   service.from("surprise_delivery_providers").select("id,provider_reference,legal_name,provider_type").eq("approval_status","approved").eq("dispatch_enabled",true).limit(100),
   service.from("surprise_delivery_agents").select("id,agent_reference,display_name,provider_id").eq("approval_status","approved").limit(200),
   service.from("surprise_delivery_jobs").select("parcel_id")
  ]);
  if(parcels.error||providers.error||agents.error||jobs.error) throw new Error("Dispatch resources could not be loaded.");
  const assigned=new Set((jobs.data??[]).map((x:Record<string,unknown>)=>x.parcel_id));
  const available=(parcels.data??[]).filter((p:Record<string,unknown>)=>!assigned.has(p.id)).map((p:Record<string,unknown>)=>{
   const f=Array.isArray(p.fulfilment)?p.fulfilment[0]:p.fulfilment;
   const fr=(f&&typeof f==="object"?f:{}) as Record<string,unknown>;
   const o=Array.isArray(fr.surprise_orders)?fr.surprise_orders[0]:fr.surprise_orders;
   const or=(o&&typeof o==="object"?o:{}) as Record<string,unknown>;
   return {id:p.id,parcel_reference:p.parcel_reference,parcel_status:p.parcel_status,fulfilment_id:fr.id,fulfilment_reference:fr.fulfilment_reference,fulfilment_status:fr.fulfilment_status,order_reference:or.order_reference};
  }).filter((p:Record<string,unknown>)=>p.fulfilment_status==="ready_for_dispatch");
  return successResponse({
   parcels:available,
   providers:providers.data??[],
   agents:agents.data??[],
   jobs:[],
  },"Dispatch resources loaded.",{requestId:context.requestId,cacheControl:"no-store"});
 }
 let body:Record<string,unknown>;
 try{body=await request.json()}catch{return badRequestResponse("A valid dispatch assignment is required.",{requestId:context.requestId})}
 const parcelId=body.parcel_id,providerId=body.provider_id,agentId=body.agent_id;
 if(typeof parcelId!=="string"||!UUID.test(parcelId)||typeof providerId!=="string"||!UUID.test(providerId)||typeof agentId!=="string"||!UUID.test(agentId)){
  return badRequestResponse("Select a valid parcel, approved provider and approved agent.",{requestId:context.requestId});
 }
 const [parcel,provider,agent,existing]=await Promise.all([
  service.from("surprise_delivery_parcels").select("id,parcel_reference,parcel_status,fulfilment:surprise_fulfilments!inner(id,fulfilment_reference,fulfilment_status)").eq("id",parcelId).maybeSingle(),
  service.from("surprise_delivery_providers").select("id,provider_reference,approval_status,dispatch_enabled").eq("id",providerId).maybeSingle(),
  service.from("surprise_delivery_agents").select("id,agent_reference,provider_id,approval_status").eq("id",agentId).maybeSingle(),
  service.from("surprise_delivery_jobs").select("id").eq("parcel_id",parcelId).maybeSingle()
 ]);
 if(parcel.error||!parcel.data||provider.error||!provider.data||agent.error||!agent.data) return new Response(JSON.stringify({success:false,message:"The selected dispatch resources could not be verified."}),{status:400,headers:{"Content-Type":"application/json","Cache-Control":"no-store"}});
 const f=Array.isArray(parcel.data.fulfilment)?parcel.data.fulfilment[0]:parcel.data.fulfilment;
 const fulfilment=(f&&typeof f==="object"?f:{}) as Record<string,unknown>;
 if(existing.data) return new Response(JSON.stringify({success:false,message:"This parcel already has a delivery assignment."}),{status:409,headers:{"Content-Type":"application/json","Cache-Control":"no-store"}});
 if(parcel.data.parcel_status!=="packed"&&parcel.data.parcel_status!=="ready_for_collection" ||
    fulfilment.fulfilment_status!=="ready_for_dispatch" ||
    provider.data.approval_status!=="approved"||provider.data.dispatch_enabled!==true||
    agent.data.approval_status!=="approved"||agent.data.provider_id!==providerId){
  return new Response(JSON.stringify({success:false,message:"The parcel or selected delivery resources are not eligible for dispatch."}),{status:409,headers:{"Content-Type":"application/json","Cache-Control":"no-store"}});
 }
 const reference="RW-DLV-"+crypto.randomUUID().replaceAll("-","").slice(0,12).toUpperCase();
 const idempotencyKey=crypto.randomUUID();
 const inserted=await service.from("surprise_delivery_jobs").insert({
  job_reference:reference,parcel_id:parcelId,provider_id:providerId,agent_id:agentId,
  job_status:"assigned",assigned_by:user.id,idempotency_key:idempotencyKey
 }).select("id,job_reference").single();
 if(inserted.error||!inserted.data) throw new Error("The delivery assignment could not be saved.");
 const event=await service.from("surprise_delivery_job_events").insert({
  job_id:inserted.data.id,event_code:"assigned",previous_status:null,new_status:"assigned",
  actor_user_id:user.id,actor_type:"admin",idempotency_key:crypto.randomUUID(),
  event_metadata:{provider_reference:provider.data.provider_reference,agent_reference:agent.data.agent_reference,parcel_reference:parcel.data.parcel_reference}
 });
 if(event.error){
  await service.from("surprise_delivery_jobs").delete().eq("id",inserted.data.id);
  throw new Error("The assignment audit record could not be saved. No dispatch assignment was retained.");
 }
 return successResponse({job_reference:inserted.data.job_reference,message:"Delivery assignment created. The agent must accept custody before the parcel is considered collected."},"Delivery assigned.",{requestId:context.requestId,cacheControl:"no-store"});
},{functionName:"admin-surprise-delivery-dispatch",allowedMethods:["GET","POST"]});
Deno.serve(handler);

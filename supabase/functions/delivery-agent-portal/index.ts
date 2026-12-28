/**
 * Rewario delivery-agent workspace.
 * Agents can read only their own assignments and advance custody/transit
 * states. Recipient delivery confirmation is intentionally unavailable
 * until the OTP notification and verification worker is enabled.
 */
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { requirePermission } from "../_shared/permissions.ts";
import { createSupabaseUserClient, createSupabaseServiceRoleClient } from "../_shared/supabase.ts";
import { badRequestResponse, successResponse } from "../_shared/response.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ACTIONS = {
  accept: { from: "assigned", to: "accepted", event: "accepted" },
  pickup: { from: "accepted", to: "picked_up", event: "custody_received" },
  in_transit: { from: "picked_up", to: "in_transit", event: "in_transit" },
  out_for_delivery: { from: "in_transit", to: "out_for_delivery", event: "out_for_delivery" },
} as const;

const handler = createEdgeHandler(async (request, context) => {
  const userClient = createSupabaseUserClient(request);
  const user = await requireAuthenticatedUser(request, userClient);
  const service = createSupabaseServiceRoleClient();
  await requirePermission(user.id, "perform_delivery_job", service, { scopeType: "global", scopeId: "*" });

  const agentResult = await service.from("surprise_delivery_agents")
    .select("id,agent_reference,approval_status,provider_id")
    .eq("user_id", user.id)
    .maybeSingle();
  if (agentResult.error || !agentResult.data || agentResult.data.approval_status !== "approved") {
    return new Response(JSON.stringify({ success:false, message:"This delivery-agent account is not approved for dispatch." }), {
      status:403, headers:{"Content-Type":"application/json","Cache-Control":"no-store"}
    });
  }
  const agent = agentResult.data;
  const providerResult = await service.from("surprise_delivery_providers")
    .select("approval_status,dispatch_enabled")
    .eq("id", agent.provider_id)
    .maybeSingle();
  if (providerResult.error || !providerResult.data ||
      providerResult.data.approval_status !== "approved" || providerResult.data.dispatch_enabled !== true) {
    return new Response(JSON.stringify({ success:false, message:"Your delivery provider is not currently enabled for dispatch." }), {
      status:403, headers:{"Content-Type":"application/json","Cache-Control":"no-store"}
    });
  }

  if (request.method === "GET") {
    const result = await service.from("surprise_delivery_jobs")
      .select("id,job_reference,job_status,assigned_at,accepted_at,custody_received_at,out_for_delivery_at,parcel:surprise_delivery_parcels!inner(parcel_reference,fulfilment:surprise_fulfilments!inner(fulfilment_reference,surprise_order_id,surprise_orders!inner(order_reference)))")
      .eq("agent_id", agent.id)
      .not("job_status", "in", '("delivered","delivery_failed","returned","cancelled")')
      .order("assigned_at", { ascending:false })
      .limit(50);
    if (result.error) throw new Error("Assigned deliveries could not be loaded.");
    const jobs = (result.data ?? []).map((row: Record<string, unknown>) => {
      const parcel = Array.isArray(row.parcel) ? row.parcel[0] : row.parcel;
      const parcelRecord = (parcel && typeof parcel === "object" ? parcel : {}) as Record<string, unknown>;
      const fulfilment = Array.isArray(parcelRecord.fulfilment) ? parcelRecord.fulfilment[0] : parcelRecord.fulfilment;
      const fulfilmentRecord = (fulfilment && typeof fulfilment === "object" ? fulfilment : {}) as Record<string, unknown>;
      const order = Array.isArray(fulfilmentRecord.surprise_orders) ? fulfilmentRecord.surprise_orders[0] : fulfilmentRecord.surprise_orders;
      const orderRecord = (order && typeof order === "object" ? order : {}) as Record<string, unknown>;
      return {
        id: row.id, job_reference: row.job_reference, job_status: row.job_status,
        assigned_at: row.assigned_at, accepted_at: row.accepted_at,
        custody_received_at: row.custody_received_at, out_for_delivery_at: row.out_for_delivery_at,
        parcel_reference: parcelRecord.parcel_reference ?? null,
        fulfilment_reference: fulfilmentRecord.fulfilment_reference ?? null,
        order_reference: orderRecord.order_reference ?? null,
      };
    });
    return successResponse({ jobs }, "Assigned deliveries loaded.", {requestId:context.requestId,cacheControl:"no-store"});
  }

  let body: Record<string, unknown>;
  try { body = await request.json(); } catch {
    return badRequestResponse("A valid delivery action is required.", {requestId:context.requestId});
  }
  const jobId = body.job_id;
  const action = body.action;
  if (typeof jobId !== "string" || !UUID.test(jobId) ||
      typeof action !== "string" || !Object.hasOwn(ACTIONS, action)) {
    if (action === "confirm_delivery") {
      return new Response(JSON.stringify({success:false,message:"Recipient delivery OTP verification is not enabled yet. The gift cannot be marked fulfilled until that verification service is connected."}), {
        status:409,headers:{"Content-Type":"application/json","Cache-Control":"no-store"}
      });
    }
    return badRequestResponse("The delivery action is invalid.", {requestId:context.requestId});
  }
  const transition = ACTIONS[action as keyof typeof ACTIONS];
  const current = await service.from("surprise_delivery_jobs")
    .select("id,job_reference,job_status,parcel_id")
    .eq("id", jobId).eq("agent_id", agent.id).maybeSingle();
  if (current.error || !current.data) {
    return new Response(JSON.stringify({success:false,message:"This delivery is not assigned to your account."}), {
      status:404,headers:{"Content-Type":"application/json","Cache-Control":"no-store"}
    });
  }
  if (current.data.job_status !== transition.from) {
    return new Response(JSON.stringify({success:false,message:"This delivery has changed status. Refresh your queue before trying again."}), {
      status:409,headers:{"Content-Type":"application/json","Cache-Control":"no-store"}
    });
  }
  const now = new Date().toISOString();
  const patch: Record<string, unknown> = { job_status:transition.to, updated_at:now };
  if (action === "accept") patch.accepted_at = now;
  if (action === "pickup") patch.custody_received_at = now;
  if (action === "out_for_delivery") patch.out_for_delivery_at = now;

  const update = await service.from("surprise_delivery_jobs").update(patch)
    .eq("id", jobId).eq("agent_id", agent.id).eq("job_status", transition.from).select("id").maybeSingle();
  if (update.error || !update.data) {
    return new Response(JSON.stringify({success:false,message:"The delivery status could not be safely updated. Refresh and try again."}), {
      status:409,headers:{"Content-Type":"application/json","Cache-Control":"no-store"}
    });
  }

  const event = await service.from("surprise_delivery_job_events").insert({
    job_id:jobId,event_code:transition.event,previous_status:transition.from,new_status:transition.to,
    actor_user_id:user.id,actor_type:"delivery_agent",idempotency_key:crypto.randomUUID(),
    event_metadata:{agent_reference:agent.agent_reference}
  });
  if (event.error) {
    // Do not silently claim an audited transition when the audit write failed.
    await service.from("surprise_delivery_jobs").update({job_status:transition.from,updated_at:new Date().toISOString()})
      .eq("id",jobId).eq("agent_id",agent.id).eq("job_status",transition.to);
    throw new Error("The delivery action could not be recorded. Please refresh and try again.");
  }

  if (action === "pickup" || action === "in_transit" || action === "out_for_delivery") {
    const parcelStatus = action === "pickup" ? "collected" : action === "in_transit" ? "in_transit" : "out_for_delivery";
    const parcelUpdate = await service.from("surprise_delivery_parcels")
      .update({parcel_status:parcelStatus,updated_at:now}).eq("id",current.data.parcel_id);
    if (parcelUpdate.error) throw new Error("The job was recorded, but its parcel status could not be synchronized. Operations has been alerted.");
  }

  return successResponse({job_id:jobId,job_status:transition.to,message:
    action === "pickup" ? "Parcel custody recorded. This is not recipient delivery confirmation." :
    action === "accept" ? "Delivery assignment accepted." :
    action === "in_transit" ? "Transit started." : "Delivery marked out for delivery."},
    "Delivery job updated.", {requestId:context.requestId,cacheControl:"no-store"});
}, {functionName:"delivery-agent-portal",allowedMethods:["GET","POST"]});

Deno.serve(handler);

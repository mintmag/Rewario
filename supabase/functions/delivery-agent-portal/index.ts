/**
 * Rewario delivery-agent workspace.
 * Agents can read only their own assignments and advance custody/transit
 * states. Recipient delivery confirmation is intentionally unavailable
 * until the OTP notification and verification worker is enabled.
 */
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { requirePermission } from "../_shared/permissions.ts";
import { createSupabaseUserClient, createSupabaseServiceRoleClient, getSupabaseEnvironment } from "../_shared/supabase.ts";
import { badRequestResponse, successResponse } from "../_shared/response.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const OTP_TTL_SECONDS = 10 * 60;
function requiredSecret(name: string): string {
  const value = Deno.env.get(name)?.trim() ?? "";
  if (!value) throw new Error("Recipient delivery verification is not configured.");
  return value;
}
function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}
async function prepareDeliveryOtp(service: ReturnType<typeof createSupabaseServiceRoleClient>, jobId: string) {
  const job = await service.from("surprise_delivery_jobs").select("id,parcel_id,job_status").eq("id",jobId).maybeSingle();
  if (job.error || !job.data || job.data.job_status !== "out_for_delivery") throw new Error("The parcel is not in the out-for-delivery state required for recipient verification.");
  const parcel = await service.from("surprise_delivery_parcels").select("id,fulfilment_id").eq("id",job.data.parcel_id).maybeSingle();
  if (parcel.error || !parcel.data) throw new Error("The parcel record could not be verified.");
  const fulfilment = await service.from("surprise_fulfilments").select("id,surprise_order_id").eq("id",parcel.data.fulfilment_id).maybeSingle();
  if (fulfilment.error || !fulfilment.data) throw new Error("The Surprise order could not be verified.");
  const order = await service.from("surprise_orders").select("id,order_reference,recipient_phone,recipient_whatsapp,recipient_email,payment_status,order_type").eq("id",fulfilment.data.surprise_order_id).maybeSingle();
  if (order.error || !order.data || order.data.payment_status !== "paid" || !["card_only","product_plus_card"].includes(order.data.order_type)) {
    throw new Error("The recipient delivery details are not eligible for verification.");
  }
  const phone = String(order.data.recipient_phone ?? "").replace(/[^0-9]/g,"");
  const normalisedPhone = phone.startsWith("0") ? "234" + phone.slice(1) : phone;
  if (!/^234[0-9]{10}$/.test(normalisedPhone)) throw new Error("The recipient phone number is invalid.");
  const whatsappRaw = String(order.data.recipient_whatsapp ?? order.data.recipient_phone ?? "").replace(/[^0-9]/g,"");
  const whatsappDigits = whatsappRaw.startsWith("0") ? "234" + whatsappRaw.slice(1) : whatsappRaw;
  if (!/^234[0-9]{10}$/.test(whatsappDigits)) throw new Error("The recipient WhatsApp number is invalid.");
  const pepper = requiredSecret("SURPRISE_DELIVERY_OTP_PEPPER");
  if (new TextEncoder().encode(pepper).length < 32) throw new Error("Recipient delivery verification is not configured.");
  const keyText = requiredSecret("SURPRISE_DELIVERY_OTP_ENCRYPTION_KEY");
  const keyBytes = Uint8Array.from(atob(keyText), character => character.charCodeAt(0));
  if (keyBytes.length !== 32) throw new Error("Recipient delivery verification is not configured.");
  const random = crypto.getRandomValues(new Uint32Array(1))[0] % 1000000;
  const otp = String(random).padStart(6,"0");
  const challengeId = crypto.randomUUID();
  const hashBuffer = await crypto.subtle.digest("SHA-256",new TextEncoder().encode(pepper+":"+challengeId+":"+otp));
  const otpHash = Array.from(new Uint8Array(hashBuffer)).map(x=>x.toString(16).padStart(2,"0")).join("");
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cryptoKey = await crypto.subtle.importKey("raw",keyBytes,{name:"AES-GCM"},false,["encrypt"]);
  const encrypted = await crypto.subtle.encrypt({name:"AES-GCM",iv},cryptoKey,new TextEncoder().encode(otp));
  const ciphertext = bytesToBase64(new Uint8Array([...iv,...new Uint8Array(encrypted)]));
  const now = new Date().toISOString();
  const invalidated = await service.from("surprise_delivery_otp_challenges").update({invalidated_at:now}).eq("job_id",jobId).is("consumed_at",null).is("invalidated_at",null);
  if (invalidated.error) throw new Error("An earlier recipient verification code could not be closed.");
  const inserted = await service.from("surprise_delivery_otp_challenges").insert({
    id:challengeId,job_id:jobId,recipient_phone_e164:"+"+normalisedPhone,
    recipient_email:order.data.recipient_email || null,otp_hash:otpHash,otp_ciphertext:ciphertext,
    encryption_key_version:"v1",expires_at:new Date(Date.now()+OTP_TTL_SECONDS*1000).toISOString()
  });
  if (inserted.error) throw new Error("The recipient verification code could not be prepared.");
  const notifications = [
    {channel:"sms",recipient_contact:"+"+normalisedPhone,idempotency_key:crypto.randomUUID()},
    {channel:"whatsapp",recipient_contact:"+"+whatsappDigits,idempotency_key:crypto.randomUUID()},
    ...(order.data.recipient_email ? [{channel:"email",recipient_contact:String(order.data.recipient_email),idempotency_key:crypto.randomUUID()}] : [])
  ];
  const queued = await service.from("surprise_delivery_otp_notifications").insert(notifications.map(item=>({...item,challenge_id:challengeId})));
  if (queued.error) throw new Error("The recipient verification notifications could not be queued.");
  let dispatchInvoked = false;
  try {
    const environment = getSupabaseEnvironment();
    const workerSecret = requiredSecret("SURPRISE_DELIVERY_OTP_WORKER_SECRET");
    const response = await fetch(environment.url + "/functions/v1/process-surprise-delivery-otp-notifications", {
      method:"POST",
      headers:{
        "Authorization":"Bearer "+environment.serviceRoleKey,
        "apikey":environment.serviceRoleKey,
        "x-rewario-worker-secret":workerSecret,
        "Content-Type":"application/json"
      },
      body:"{}",
      cache:"no-store",
      signal:AbortSignal.timeout(45_000)
    });
    dispatchInvoked = response.ok;
  } catch {
    // The durable outbox remains queued if immediate dispatch is unavailable.
  }
  return {challenge_id:challengeId,order_reference:order.data.order_reference,channels:notifications.map(x=>x.channel),dispatch_invoked:dispatchInvoked};
}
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
      typeof action !== "string" || (action !== "resend_otp" && !Object.hasOwn(ACTIONS, action))) {
    if (action === "confirm_delivery") {
      return new Response(JSON.stringify({success:false,message:"Recipient delivery OTP verification is not enabled yet. The gift cannot be marked fulfilled until that verification service is connected."}), {
        status:409,headers:{"Content-Type":"application/json","Cache-Control":"no-store"}
      });
    }
    return badRequestResponse("The delivery action is invalid.", {requestId:context.requestId});
  }
  if (action === "resend_otp") {
    const current = await service.from("surprise_delivery_jobs").select("id,job_status").eq("id",jobId).eq("agent_id",agent.id).maybeSingle();
    if (current.error || !current.data || current.data.job_status !== "out_for_delivery") {
      return new Response(JSON.stringify({success:false,message:"Recipient verification is not available for this delivery status."}), {status:409,headers:{"Content-Type":"application/json","Cache-Control":"no-store"}});
    }
    try {
      const queued = await prepareDeliveryOtp(service,jobId);
      return successResponse({job_id:jobId,recipient_verification:{status:"queued",order_reference:queued.order_reference,channels:queued.channels},message:"A fresh recipient verification code has been sent. The previous code is no longer valid."},"Recipient verification code reissued.",{requestId:context.requestId,cacheControl:"no-store"});
    } catch {
      return new Response(JSON.stringify({success:false,message:"A new recipient verification code could not be sent. Contact Rewario operations before completing delivery."}), {status:503,headers:{"Content-Type":"application/json","Cache-Control":"no-store"}});
    }
  }
  const idempotencyKey = crypto.randomUUID();
  const advanced = await service.rpc("advance_surprise_delivery_job", {
    p_job_id: jobId,
    p_agent_id: agent.id,
    p_actor_user_id: user.id,
    p_action: action,
    p_idempotency_key: idempotencyKey,
  });
  if (advanced.error || typeof advanced.data !== "string") {
    return new Response(JSON.stringify({success:false,message:
      advanced.error?.code === "40001"
        ? "This delivery has changed status. Refresh your queue before trying again."
        : "The delivery action could not be safely recorded. Refresh and try again."
    }), {status:409,headers:{"Content-Type":"application/json","Cache-Control":"no-store"}});
  }
  let otpQueue: {challenge_id:string;order_reference:string;channels:string[]} | null = null;
  let otpQueueError = false;
  if (action === "out_for_delivery") {
    try { otpQueue = await prepareDeliveryOtp(service,jobId); }
    catch { otpQueueError = true; }
  }
  return successResponse({job_id:jobId,job_status:advanced.data,
    ...(otpQueue ? {recipient_verification:{status:"queued",order_reference:otpQueue.order_reference,channels:otpQueue.channels}} : {}),
    message:
    action === "out_for_delivery"
      ? otpQueue
        ? "Delivery is now out for delivery. Recipient verification messages have been queued for the handover. The OTP is private to the recipient; do not ask them to share it before physical delivery."
        : "Delivery is marked out for delivery, but recipient verification could not be queued. Do not complete delivery; contact Rewario operations."
      : action === "accept" ? "Delivery assignment accepted." :
      action === "pickup" ? "Parcel custody recorded." : "Transit started.",
    ...(otpQueueError ? {recipient_verification_attention:true} : {})},
    "Delivery job updated.", {requestId:context.requestId,cacheControl:"no-store"});
}, {functionName:"delivery-agent-portal",allowedMethods:["GET","POST"]});

Deno.serve(handler);

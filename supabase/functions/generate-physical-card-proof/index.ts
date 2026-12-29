/**
 * Private physical-card proof generation.
 * Creates a review-only SVG proof sheet and immutable revision row.
 * It never approves, queues or dispatches a print job.
 */
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { requirePermission } from "../_shared/permissions.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient, getSupabaseEnvironment } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { parseJsonRequest, ValidationError } from "../_shared/validation.ts";
import { createdResponse, conflictResponse } from "../_shared/response.ts";
import { buildPhysicalCardProofGeometry, type PhysicalCardPrintSpecification } from "../_shared/physical-card-proof.ts";
import { createImmutablePhysicalCardProofRevision } from "../_shared/physical-card-proof-record.ts";

const BUCKET = "rewario-physical-card-proofs-private";
const POLICY: RateLimitPolicy = { name: "generate-physical-card-proof", limit: 10, windowSeconds: 900 };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_BODY = 18 * 1024;
const MAX_PROOF_BYTES = 8 * 1024 * 1024;

async function sha256(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await crypto.subtle.digest("SHA-256", copy.buffer);
  return Array.from(new Uint8Array(digest), (v) => v.toString(16).padStart(2, "0")).join("");
}
async function thankYouToken(orderId: string, accessReference: string, version: number): Promise<string> {
  const secret = Deno.env.get("SURPRISE_THANK_YOU_TOKEN_SECRET")?.trim() ?? "";
  if (new TextEncoder().encode(secret).length < 32) throw new Error("Physical-card recipient access is not configured.");
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(orderId + ":" + accessReference + ":" + version)));
  let binary = "";
  for (const byte of signature) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}
function escapeXml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}
function dataUri(bytes: Uint8Array, mime: string): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, Math.min(i + 0x8000, bytes.length)));
  return "data:" + mime + ";base64," + btoa(binary);
}
function proofSheet(cardSvgs: string[], geometry: ReturnType<typeof buildPhysicalCardProofGeometry>, reference: string, revision: number): string {
  if (cardSvgs.length !== 3) throw new Error("All three signature-card faces are required.");
  const w = geometry.canvasWidthPx, h = geometry.canvasHeightPx;
  const trim = geometry.trimBoxPx, safe = geometry.safeBoxPx;
  const gap = Math.max(48, Math.round(w * 0.08));
  const header = 120, footer = 90;
  const sheetWidth = w + 100, sheetHeight = h * 3 + gap * 2 + header + footer;
  const x = 50;
  const panels = cardSvgs.map((svg, index) => {
    const bytes = new TextEncoder().encode(svg);
    const encoded = dataUri(bytes, "image/svg+xml");
    const y = header + index * (h + gap);
    const label = ["FRONT", "INSIDE", "BACK"][index];
    return `<text x="50" y="${y - 24}" font-family="Arial,sans-serif" font-size="16" font-weight="700" fill="#400615">${label}</text>
      <image href="${encoded}" x="${x + trim.x}" y="${y + trim.y}" width="${trim.width}" height="${trim.height}" preserveAspectRatio="xMidYMid meet"/>
      <path d="M ${x - 24} ${y + trim.y} h 18 M ${x + trim.x + trim.width + 6} ${y + trim.y} h 18 M ${x - 24} ${y + trim.y + trim.height} h 18 M ${x + trim.x + trim.width + 6} ${y + trim.y + trim.height} h 18 M ${x + trim.x} ${y - 24} v 18 M ${x + trim.x + trim.width} ${y - 24} v 18 M ${x + trim.x} ${y + trim.y + trim.height + 6} v 18 M ${x + trim.x + trim.width} ${y + trim.y + trim.height + 6} v 18" fill="none" stroke="#B88635" stroke-width="2"/>
      <rect x="${x + safe.x}" y="${y + safe.y}" width="${safe.width}" height="${safe.height}" fill="none" stroke="#087A43" stroke-width="2" stroke-dasharray="10 8"/>
      <rect x="${x + trim.x}" y="${y + trim.y}" width="${trim.width}" height="${trim.height}" fill="none" stroke="#B88635" stroke-width="2" stroke-dasharray="8 6"/>`;
  }).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${sheetWidth}" height="${sheetHeight}" viewBox="0 0 ${sheetWidth} ${sheetHeight}">
  <rect width="100%" height="100%" fill="#F5F0E7"/>
  <text x="50" y="48" font-family="Arial,sans-serif" font-size="22" font-weight="700" fill="#400615">REWARIO — PRIVATE CARD PROOF</text>
  <text x="50" y="82" font-family="Arial,sans-serif" font-size="13" fill="#51483F">${escapeXml(reference)} · Revision ${revision} · Review only — not approved for printing</text>
  ${panels}
  <text x="50" y="${sheetHeight - 42}" font-family="Arial,sans-serif" font-size="12" fill="#51483F">Gold: trim/crop guide · Green: safe area · Proof sheet only; not production artwork.</text>
  </svg>`;
}
async function ensurePrivateBucket(service: ReturnType<typeof createSupabaseServiceRoleClient>) {
  const listed = await service.storage.listBuckets();
  if (listed.error) throw new Error("Private proof storage could not be checked.");
  const existing = listed.data.find((bucket) => bucket.name === BUCKET);
  if (existing) {
    if (existing.public === true) throw new Error("Physical-card proof storage must remain private.");
    return;
  }
  const created = await service.storage.createBucket(BUCKET, { public: false, fileSizeLimit: MAX_PROOF_BYTES, allowedMimeTypes: ["image/svg+xml"] });
  if (created.error && !/already exists|duplicate/i.test(created.error.message)) throw new Error("Private proof storage is not available.");
}

const handler = createEdgeHandler(async (request, context) => {
  const userClient = createSupabaseUserClient(request);
  const user = await requireAuthenticatedUser(request, userClient);
  const service = createSupabaseServiceRoleClient();
  await requirePermission(user.id, "manage_physical_card_catalogue", service, { scopeType: "global", scopeId: "*" });
  await requireRateLimit({ policy: POLICY, identifier: user.id + ":" + getRequestIpIdentifier(request), store: createSupabaseRateLimitStore(service) });

  const body = await parseJsonRequest(request, MAX_BODY);
  if (!body || Object.keys(body).some((key) => !["print_job_id", "message", "sender_display_name", "recipient_display_name", "portrait_media_id"].includes(key)) ||
      typeof body.print_job_id !== "string" || !UUID.test(body.print_job_id)) {
    throw new ValidationError("A valid physical-card print job is required.", [{ path: "print_job_id", message: "Provide a valid print-job reference." }]);
  }
  const textField = (key: string, max: number): string | null => {
    const value = body[key];
    if (value === undefined || value === null || value === "") return null;
    if (typeof value !== "string" || value.length > max) throw new ValidationError("Proof content is invalid.", [{ path: key, message: "This field exceeds its permitted length." }]);
    return value;
  };

  const jobResult = await service.from("surprise_print_jobs")
    .select("id,print_job_reference,order_id,job_status,approval_status,quantity,specification:surprise_print_specifications!inner(id,card_width_mm,card_height_mm,bleed_required,safe_margin_mm,is_active,production_ready),order:surprise_orders!inner(id,order_status,payment_status,includes_physical_card)")
    .eq("id", body.print_job_id).maybeSingle();
  const job = jobResult.data as any;
  if (jobResult.error) throw new Error("The print job could not be checked.");
  if (!job || !job.specification?.is_active || job.specification?.production_ready !== true ||
      job.order?.payment_status !== "paid" || job.order?.includes_physical_card !== true ||
      ["cancelled", "refund_pending", "refunded", "payment_failed"].includes(job.order?.order_status)) {
    return conflictResponse("This paid physical-card job is not eligible for proof generation.", { requestId: context.requestId });
  }
  if (["queued", "printing", "printed", "qc_pending", "qc_passed", "cancelled"].includes(job.job_status)) {
    return conflictResponse("This print job has progressed beyond proof generation.", { requestId: context.requestId });
  }

  const specification: PhysicalCardPrintSpecification = {
    widthMm: Number(job.specification.card_width_mm),
    heightMm: Number(job.specification.card_height_mm),
    bleedRequired: job.specification.bleed_required === true,
    safeMarginMm: Number(job.specification.safe_margin_mm),
    dpi: 300,
  };
  const geometry = buildPhysicalCardProofGeometry(specification);
  if (geometry.canvasWidthPx > 6000 || geometry.canvasHeightPx > 6000) throw new ValidationError("This card size exceeds the safe proof-preview dimensions.", [{ path: "print_job_id", message: "Use a supported physical print size." }]);
  const revisions = await service.from("surprise_print_revisions").select("revision_number")
    .eq("print_job_id", job.id).order("revision_number", { ascending: false }).limit(1);
  if (revisions.error) throw new Error("The current proof revision could not be checked.");
  const revisionNumber = Number(revisions.data?.[0]?.revision_number ?? 0) + 1;
  if (!Number.isSafeInteger(revisionNumber) || revisionNumber < 1) throw new Error("The next proof revision number is invalid.");

  const publicOrigin = Deno.env.get("REWARIO_PUBLIC_ORIGIN")?.trim() ?? "";
  const rendererSecret = Deno.env.get("REWARIO_CARD_RENDERER_SECRET")?.trim() ?? "";
  if (rendererSecret.length < 32) throw new Error("The trusted card renderer is not configured.");
  const origin = new URL(publicOrigin);
  if (origin.protocol !== "https:" || origin.username || origin.password || origin.pathname !== "/" || origin.search || origin.hash) {
    throw new Error("The trusted card artwork origin is invalid.");
  }
  const portraitMediaId = body.portrait_media_id;
  if (portraitMediaId !== undefined && portraitMediaId !== null && (typeof portraitMediaId !== "string" || !UUID.test(portraitMediaId))) {
    throw new ValidationError("The optional portrait reference is invalid.", [{ path: "portrait_media_id", message: "Provide a valid approved portrait reference." }]);
  }

  const fulfilmentResult = await service.from("surprise_fulfilments")
    .select("id,surprise_order_id")
    .eq("surprise_order_id", job.order_id)
    .maybeSingle();
  if (fulfilmentResult.error || !fulfilmentResult.data) throw new Error("The Surprise fulfilment record is not ready for recipient access.");
  let access = await service.from("surprise_thank_you_access")
    .select("id,access_reference,token_version,access_token_hash,revoked_at")
    .eq("surprise_order_id", job.order_id)
    .maybeSingle();
  if (access.error) throw new Error("Recipient card access could not be checked.");
  if (!access.data) {
    const accessReference = "RWTH" + crypto.randomUUID().replace(/-/g, "").slice(0, 16).toUpperCase();
    const version = 1;
    const token = await thankYouToken(job.order_id, accessReference, version);
    const tokenHash = await sha256(new TextEncoder().encode(token));
    const insertedAccess = await service.from("surprise_thank_you_access").insert({
      surprise_order_id: job.order_id,
      fulfilment_id: fulfilmentResult.data.id,
      access_reference: accessReference,
      access_token_hash: tokenHash,
      token_version: version,
    }).select("id,access_reference,token_version,access_token_hash,revoked_at").single();
    if (insertedAccess.error || !insertedAccess.data) {
      access = await service.from("surprise_thank_you_access")
        .select("id,access_reference,token_version,access_token_hash,revoked_at")
        .eq("surprise_order_id", job.order_id).maybeSingle();
      if (access.error || !access.data) throw new Error("Recipient card access could not be created.");
    } else {
      access = { data: insertedAccess.data, error: null } as typeof access;
    }
  }
  if (!access.data || access.data.revoked_at) throw new Error("Recipient card access has been revoked and cannot be printed.");
  const thankYouAccessToken = await thankYouToken(job.order_id, access.data.access_reference, access.data.token_version);
  const expectedTokenHash = await sha256(new TextEncoder().encode(thankYouAccessToken));
  if (expectedTokenHash !== access.data.access_token_hash) throw new Error("Recipient card access integrity could not be verified.");
  const thankYouUrl = new URL("/recipient/thank-you.html", origin.origin);
  thankYouUrl.searchParams.set("ref", access.data.access_reference);
  // Keep the bearer secret in the URL fragment so it is not sent in HTTP requests or referrers.
  thankYouUrl.hash = new URLSearchParams({ token: thankYouAccessToken }).toString();

  const renderSecret = rendererSecret;
  const renderSide = async (side: "front" | "inside" | "back") => {
    const renderBody: Record<string, unknown> = {
      side, message: side === "inside" ? textField("message", 5000) : null,
      sender_display_name: textField("sender_display_name", 120),
      recipient_display_name: textField("recipient_display_name", 120),
    };
    if (side === "back") renderBody.thank_you_url = thankYouUrl.toString();
    if (side === "inside" && portraitMediaId) {
      renderBody.media_id = portraitMediaId;
      renderBody.context_type = "physical_surprise";
      renderBody.context_id = job.order_id;
      renderBody.access_purpose = "physical_print_proof";
    }
    const response = await fetch(origin.origin + "/functions/v1/render-signature-card", {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(25_000),
      headers: { "Content-Type": "application/json", "x-rewario-card-renderer": renderSecret },
      body: JSON.stringify(renderBody),
    });
    if (!response.ok || !(response.headers.get("content-type") ?? "").includes("image/svg+xml")) throw new Error("The trusted signature-card renderer could not create the proof artwork.");
    const svg = await response.text();
    if (svg.length > 7_000_000 || !svg.trimStart().startsWith("<svg") || /<script\b|<foreignObject\b|<!DOCTYPE|javascript:/i.test(svg)) throw new Error("The rendered card artwork failed proof safety checks.");
    return svg;
  };

  const [front, inside, back] = await Promise.all([renderSide("front"), renderSide("inside"), renderSide("back")]);
  const artworkSha256 = await sha256(new TextEncoder().encode(front + "\n" + inside + "\n" + back));
  // The proof sheet is a review artefact, not a printer production file.
  const sheet = proofSheet([front, inside, back], geometry, job.print_job_reference, revisionNumber);
  const bytes = new TextEncoder().encode(sheet);
  if (bytes.byteLength > MAX_PROOF_BYTES) throw new Error("The private proof exceeds its storage limit.");
  const renderedProofSha256 = await sha256(bytes);
  const generatedAt = new Date().toISOString();
  const storagePath = job.id + "/revision-" + revisionNumber + "-" + renderedProofSha256.slice(0, 16) + ".svg";

  await ensurePrivateBucket(service);
  const uploaded = await service.storage.from(BUCKET).upload(storagePath, bytes, {
    contentType: "image/svg+xml", cacheControl: "0", upsert: false,
  });
  if (uploaded.error) {
    if (/already exists|duplicate/i.test(uploaded.error.message)) throw new Error("This proof revision already exists; refresh the job before retrying.");
    throw new Error("The private proof could not be stored.");
  }

  const revision = await createImmutablePhysicalCardProofRevision({
    printJobId: job.id,
    revisionNumber,
    specification,
    content: {
      side: "inside", message: textField("message", 5000),
      senderDisplayName: textField("sender_display_name", 120),
      recipientDisplayName: textField("recipient_display_name", 120),
      portraitRequired: Boolean(portraitMediaId),
      portraitApproved: Boolean(portraitMediaId),
      portraitSanitised: Boolean(portraitMediaId),
    },
    artworkSha256, renderedProofSha256,
    privateArtifactReference: storagePath, generatedAt,
  });
  const inserted = await service.from("surprise_print_revisions").insert({
    print_job_id: job.id, revision_number: revisionNumber,
    design_snapshot: { schema_version: 1, geometry, artwork_sha256: artworkSha256, rendered_proof_sha256: renderedProofSha256 },
    personalisation_snapshot: { sender_display_name: revision.content.senderDisplayName, recipient_display_name: revision.content.recipientDisplayName, portrait_included: Boolean(portraitMediaId) },
    message_snapshot: revision.content.message,
    sender_display_name_snapshot: revision.content.senderDisplayName,
    recipient_display_name_snapshot: revision.content.recipientDisplayName,
    preview_file_reference: storagePath, content_hash: revision.revisionSha256,
    revision_status: "submitted", submitted_at: generatedAt,
  });
  if (inserted.error) {
    await service.storage.from(BUCKET).remove([storagePath]);
    if (inserted.error.code === "23505") throw new Error("Another proof revision was created concurrently. Refresh and generate a new revision.");
    throw new Error("The proof was stored but its revision record could not be saved.");
  }
  if (job.job_status === "draft" || job.job_status === "awaiting_approval") {
    const updated = await service.from("surprise_print_jobs").update({
      job_status: "awaiting_approval", approval_status: "pending",
    }).eq("id", job.id).in("job_status", ["draft", "awaiting_approval"]);
    if (updated.error) throw new Error("The proof revision was saved, but the print job status needs reconciliation.");
  }
  return createdResponse({
    print_job_reference: job.print_job_reference,
    revision_number: revisionNumber,
    revision_sha256: revision.revisionSha256,
    proof_sha256: renderedProofSha256,
    artifact: { storage_bucket: BUCKET, private: true, path: storagePath, content_type: "image/svg+xml" },
    approval_status: "pending",
    print_dispatch_enabled: false,
  }, "Private physical-card proof generated and submitted for review. It is not approved for printing.", {
    requestId: context.requestId, cacheControl: "no-store",
  });
}, { functionName: "generate-physical-card-proof", allowedMethods: ["POST"] });

Deno.serve(handler);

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
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (v) => v.toString(16).padStart(2, "0")).join("");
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
  if (cardSvgs.length !== 3) throw new Error("Front, inside and back card artwork are required.");
  const [frontSvg, insideSvg, backSvg] = cardSvgs;
  const trim = geometry.trimBoxPx, safe = geometry.safeBoxPx;
  const bleedX = trim.x, bleedY = trim.y;
  const spreadWidth = trim.width * 2 + bleedX * 2;
  const spreadHeight = trim.height + bleedY * 2;
  if (spreadWidth > 12_000 || spreadHeight > 8_000) throw new Error("The two-spread proof exceeds its safe preview dimensions.");
  const gap = Math.max(64, Math.round(spreadHeight * 0.06));
  const header = 120, footer = 90, x = 50;
  const sheetWidth = spreadWidth + 100;
  const sheetHeight = header + spreadHeight * 2 + gap + footer;
  const outsideY = header;
  const insideY = header + spreadHeight + gap;
  const encoded = (svg: string) => dataUri(new TextEncoder().encode(svg), "image/svg+xml");
  const front = encoded(frontSvg), inside = encoded(insideSvg), back = encoded(backSvg);

  const spreadGuides = (y: number) => {
    const trimX = x + bleedX, trimY = y + bleedY;
    const foldX = trimX + trim.width;
    const leftSafeX = x + safe.x, rightSafeX = x + trim.width + safe.x;
    const safeY = y + safe.y;
    const mark = 20;
    return `
      <path d="M ${trimX - mark} ${trimY} h ${mark - 5} M ${trimX - mark} ${trimY + trim.height} h ${mark - 5}
        M ${trimX + trim.width * 2 + mark - 15} ${trimY} h ${mark - 5} M ${trimX + trim.width * 2 + mark - 15} ${trimY + trim.height} h ${mark - 5}
        M ${trimX} ${trimY - mark} v ${mark - 5} M ${trimX + trim.width * 2} ${trimY - mark} v ${mark - 5}
        M ${trimX} ${trimY + trim.height + 5} v ${mark - 5} M ${trimX + trim.width * 2} ${trimY + trim.height + 5} v ${mark - 5}
        M ${foldX} ${trimY - 10} v ${trim.height + 20}" fill="none" stroke="#B88635" stroke-width="2"/>
      <rect x="${leftSafeX}" y="${safeY}" width="${safe.width}" height="${safe.height}" fill="none" stroke="#087A43" stroke-width="2" stroke-dasharray="10 8"/>
      <rect x="${rightSafeX}" y="${safeY}" width="${safe.width}" height="${safe.height}" fill="none" stroke="#087A43" stroke-width="2" stroke-dasharray="10 8"/>
      <path d="M ${foldX} ${trimY} v ${trim.height}" stroke="#8B1734" stroke-width="2" stroke-dasharray="5 8" opacity=".8"/>
    `;
  };

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${sheetWidth}" height="${sheetHeight}" viewBox="0 0 ${sheetWidth} ${sheetHeight}">
    <rect width="100%" height="100%" fill="#F5F0E7"/>
    <text x="50" y="48" font-family="Arial,sans-serif" font-size="22" font-weight="700" fill="#400615">REWARIO — PRIVATE CARD PROOF</text>
    <text x="50" y="82" font-family="Arial,sans-serif" font-size="13" fill="#51483F">${escapeXml(reference)} · Revision ${revision} · Review only — not approved for printing</text>

    <text x="50" y="${outsideY - 24}" font-family="Arial,sans-serif" font-size="16" font-weight="700" fill="#400615">OUTSIDE SPREAD — BACK LEFT / FRONT RIGHT</text>
    <rect x="${x}" y="${outsideY}" width="${spreadWidth}" height="${spreadHeight}" fill="#FFFDF7"/>
    <image href="${back}" x="${x + trim.x}" y="${outsideY + trim.y}" width="${trim.width}" height="${trim.height}" preserveAspectRatio="none"/>
    <image href="${front}" x="${x + trim.x + trim.width}" y="${outsideY + trim.y}" width="${trim.width}" height="${trim.height}" preserveAspectRatio="none"/>
    ${spreadGuides(outsideY)}

    <text x="50" y="${insideY - 24}" font-family="Arial,sans-serif" font-size="16" font-weight="700" fill="#400615">INSIDE SPREAD — RECIPIENT LEFT / SENDER RIGHT</text>
    <rect x="${x}" y="${insideY}" width="${spreadWidth}" height="${spreadHeight}" fill="#FFFDF7"/>
    <image href="${inside}" x="${x + trim.x}" y="${insideY + trim.y}" width="${trim.width * 2}" height="${trim.height}" preserveAspectRatio="none"/>
    ${spreadGuides(insideY)}

    <text x="50" y="${sheetHeight - 42}" font-family="Arial,sans-serif" font-size="12" fill="#51483F">Gold: trim/crop guides · Green: safe areas · Burgundy: centre fold · Review proof only, not a production PDF.</text>
  </svg>`;
}
async function ensurePrivateBucket(service: ReturnType<typeof createSupabaseServiceRoleClient>) {
  const listed = await service.storage.listBuckets();
  if (listed.error) throw new Error("Private proof storage could not be checked.");
  if (listed.data.some((bucket) => bucket.name === BUCKET)) return;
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
  if (!body || Object.keys(body).some((key) => !["print_job_id", "message", "dedication", "sender_display_name", "recipient_display_name", "portrait_media_id"].includes(key)) ||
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
    .select("id,print_job_reference,order_id,job_status,approval_status,quantity,specification:surprise_print_specifications!inner(id,card_width_mm,card_height_mm,bleed_required,safe_margin_mm,is_active,production_ready),order:surprise_orders!inner(id,order_status,payment_status,includes_physical_card,card_message,card_sender_display_name,card_recipient_display_name,card_personalisation_snapshot)")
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

  const orderPersonalisation = job.order?.card_personalisation_snapshot &&
    typeof job.order.card_personalisation_snapshot === "object" &&
    !Array.isArray(job.order.card_personalisation_snapshot)
    ? job.order.card_personalisation_snapshot as Record<string, unknown> : {};
  const proofMessage = textField("message", 5000) ??
    (typeof job.order.card_message === "string" ? job.order.card_message : "");
  const proofDedication = textField("dedication", 500) ??
    (typeof orderPersonalisation.card_dedication === "string" ? orderPersonalisation.card_dedication : null);
  const proofSenderName = textField("sender_display_name", 120) ??
    (typeof job.order.card_sender_display_name === "string" ? job.order.card_sender_display_name : null);
  const proofRecipientName = textField("recipient_display_name", 120) ??
    (typeof job.order.card_recipient_display_name === "string" ? job.order.card_recipient_display_name : null);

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
  let portraitMediaId = body.portrait_media_id;
  if (portraitMediaId !== undefined && portraitMediaId !== null && (typeof portraitMediaId !== "string" || !UUID.test(portraitMediaId))) {
    throw new ValidationError("The optional portrait reference is invalid.", [{ path: "portrait_media_id", message: "Provide a valid approved portrait reference." }]);
  }
  if (!portraitMediaId) {
    const portraitAttachment = await service.from("media_attachments")
      .select("media_id")
      .eq("context_type", "physical_surprise")
      .eq("context_id", job.order_id)
      .eq("attachment_role", "recipient_portrait")
      .eq("is_active", true)
      .maybeSingle();
    if (portraitAttachment.error) throw new Error("The saved recipient portrait attachment could not be checked.");
    portraitMediaId = portraitAttachment.data?.media_id ?? null;
  }

  const renderSecret = rendererSecret;
  const savedDesign = job.order?.card_personalisation_snapshot?.card_design;
  const rendererCardDesign = savedDesign && typeof savedDesign === "object" ? {
    theme: savedDesign.theme,
    palette: savedDesign.palette,
    elements: savedDesign.elements,
    heart_placement: savedDesign.heartPlacement ?? savedDesign.heart_placement,
    flower_placement: savedDesign.flowerPlacement ?? savedDesign.flower_placement ?? "balanced",
    heart_count: savedDesign.heartCount ?? savedDesign.heart_count,
    rose_count: savedDesign.roseCount ?? savedDesign.rose_count,
    rose_scale: savedDesign.roseScale ?? savedDesign.rose_scale,
  } : null;

  const renderSide = async (side: "front" | "inside" | "back") => {
    const renderBody: Record<string, unknown> = {
      side, message: side === "inside" ? proofMessage : null,
      dedication: side === "inside" ? proofDedication : null,
      sender_display_name: proofSenderName,
      recipient_display_name: proofRecipientName,
      card_design: side === "front" || side === "inside" ? rendererCardDesign : null,
    };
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
      side: "inside", message: proofMessage,
      dedication: proofDedication,
      senderDisplayName: proofSenderName,
      recipientDisplayName: proofRecipientName,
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
    personalisation_snapshot: { sender_display_name: revision.content.senderDisplayName, recipient_display_name: revision.content.recipientDisplayName, dedication: revision.content.dedication, portrait_included: Boolean(portraitMediaId) },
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

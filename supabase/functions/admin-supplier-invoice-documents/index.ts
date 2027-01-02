import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { getUserAuthorization, requireAnyPermission, requirePermission } from "../_shared/permissions.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { badRequestResponse, successResponse } from "../_shared/response.ts";

const BUCKET = "rewario-supplier-invoices-private";
const MAX_FILE_BYTES = 10 * 1024 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const POLICY: RateLimitPolicy = { name: "admin-supplier-invoice-documents", limit: 30, windowSeconds: 900 };

function firstRecord(value: unknown): Record<string, unknown> | null {
  if (Array.isArray(value)) return value[0] && typeof value[0] === "object" ? value[0] as Record<string, unknown> : null;
  return value && typeof value === "object" ? value as Record<string, unknown> : null;
}
function safeFileName(value: string | null): string {
  let decoded = value ?? "";
  try { decoded = decodeURIComponent(decoded); } catch { decoded = ""; }
  return decoded.normalize("NFKC").replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/[\/\\]/g, "_").replace(/\s+/g, " ").trim().slice(0, 180);
}
async function sha256(bytes: Uint8Array): Promise<string> {
  const input = new ArrayBuffer(bytes.byteLength); new Uint8Array(input).set(bytes);
  const digest = await crypto.subtle.digest("SHA-256", input);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
async function readBounded(request: Request): Promise<Uint8Array> {
  if (!request.body) throw new Error("A PDF file body is required.");
  const reader = request.body.getReader(), chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const part = await reader.read(); if (part.done) break;
      total += part.value.byteLength;
      if (total > MAX_FILE_BYTES) { await reader.cancel(); throw new Error("The invoice PDF exceeds the 10 MB limit."); }
      chunks.push(part.value);
    }
  } finally { reader.releaseLock(); }
  if (!total) throw new Error("The invoice PDF is empty.");
  const output = new Uint8Array(total); let offset = 0;
  for (const chunk of chunks) { output.set(chunk, offset); offset += chunk.byteLength; }
  return output;
}
function isPdf(bytes: Uint8Array): boolean {
  return bytes.length >= 8 && new TextDecoder().decode(bytes.subarray(0, 5)) === "%PDF-";
}
async function verifyInvoiceDocumentIntegrity(
  service: ReturnType<typeof createSupabaseServiceRoleClient>,
  invoiceId: string,
): Promise<boolean> {
  const invoice = await service.from("supplier_invoices")
    .select("private_storage_object_path,file_size_bytes,sha256_hex")
    .eq("id", invoiceId).maybeSingle();
  if (invoice.error) throw new Error("Invoice document metadata could not be verified.");
  if (!invoice.data) return false;
  const stored = await service.storage.from(BUCKET).download(invoice.data.private_storage_object_path);
  if (stored.error || !stored.data) return false;
  const bytes = new Uint8Array(await stored.data.arrayBuffer());
  return bytes.length === Number(invoice.data.file_size_bytes) &&
    isPdf(bytes) && await sha256(bytes) === invoice.data.sha256_hex;
}
async function actorContext(request: Request) {
  const userClient = createSupabaseUserClient(request);
  const user = await requireAuthenticatedUser(request, userClient);
  const service = createSupabaseServiceRoleClient();
  await requireRateLimit({
    policy: POLICY, identifier: user.id + ":" + getRequestIpIdentifier(request),
    store: createSupabaseRateLimitStore(service),
  });
  const authorization = await getUserAuthorization(user.id, service, { scopeType: "global", scopeId: "*" });
  const roleSnapshot = authorization.isSuperAdmin ? "super_admin" : authorization.roles.map((role) => role.roleKey).sort().join(",") || "delegated_supplier_finance";
  return { user, service, authorization, roleSnapshot };
}

const handler = createEdgeHandler(async (request, context) => {
  const { user, service, authorization, roleSnapshot } = await actorContext(request);
  const url = new URL(request.url);

  if (request.method === "GET") {
    await requireAnyPermission(user.id, [
      "manage_supplier_finance", "review_supplier_invoices", "approve_supplier_invoices",
    ], service, { scopeType: "global", scopeId: "*" });
    const supplierId = url.searchParams.get("supplierId") ?? "";
    const orderId = url.searchParams.get("orderId") ?? "";
    if ((supplierId && !UUID.test(supplierId)) || (orderId && !UUID.test(orderId))) {
      return badRequestResponse("The supplier or purchase-order filter is invalid.", { requestId: context.requestId });
    }
    let query = service.from("supplier_invoices")
      .select("id,supplier_id,procurement_order_id,invoice_number,invoice_date,currency_code,amount_minor,invoice_status,original_file_name,file_size_bytes,uploaded_by_user_id,verified_by_admin_user_id,verified_at,verification_note,approved_by_admin_user_id,approved_at,approval_note,private_storage_object_path,created_at,updated_at")
      .order("created_at", { ascending: false }).limit(100);
    if (supplierId) query = query.eq("supplier_id", supplierId);
    if (orderId) query = query.eq("procurement_order_id", orderId);
    const result = await query;
    if (result.error) throw new Error("Supplier invoices could not be loaded.");
    const orderIds = [...new Set((result.data ?? []).map((item) => item.procurement_order_id))];
    const orderResult = orderIds.length
      ? await service.from("surprise_procurement_orders")
        .select("id,procurement_reference,procurement_status,currency_code,total_cost_minor")
        .in("id", orderIds)
      : { data: [], error: null };
    if (orderResult.error) throw new Error("Purchase-order verification details could not be loaded.");
    const ordersById = new Map((orderResult.data ?? []).map((order) => [order.id, order] as const));
    const invoices = [];
    for (const item of result.data ?? []) {
      const order = ordersById.get(item.procurement_order_id);
      const signed = await service.storage.from(BUCKET).createSignedUrl(
        item.private_storage_object_path, 60, { download: item.original_file_name },
      );
      invoices.push({
        id: item.id, supplierId: item.supplier_id, procurementOrderId: item.procurement_order_id,
        purchaseOrder: order ? {
          reference: order.procurement_reference,
          status: order.procurement_status,
          currency: order.currency_code,
          totalCostMinor: String(order.total_cost_minor),
        } : null,
        invoiceNumber: item.invoice_number, invoiceDate: item.invoice_date, currency: item.currency_code,
        amountMinor: String(item.amount_minor), status: item.invoice_status, fileName: item.original_file_name,
        fileSizeBytes: Number(item.file_size_bytes), uploadedBy: item.uploaded_by_user_id,
        verifiedBy: item.verified_by_admin_user_id, verifiedAt: item.verified_at, verificationNote: item.verification_note,
        approvedBy: item.approved_by_admin_user_id, approvedAt: item.approved_at, approvalNote: item.approval_note,
        createdAt: item.created_at, updatedAt: item.updated_at,
        downloadUrl: signed.error ? null : signed.data?.signedUrl ?? null,
      });
    }
    return successResponse({
      invoices, downloadLinkLifetimeSeconds: 60,
      capabilities: {
        upload: authorization.isSuperAdmin || authorization.permissions.includes("manage_supplier_finance"),
        review: authorization.isSuperAdmin || authorization.permissions.includes("review_supplier_invoices"),
        approve: authorization.isSuperAdmin || authorization.permissions.includes("approve_supplier_invoices"),
      },
    }, "Private supplier invoices loaded.", { requestId: context.requestId, cacheControl: "no-store" });
  }

  const action = request.headers.get("X-Rewario-Action") ?? "";
  if (action === "upload") {
    await requirePermission(user.id, "manage_supplier_finance", service, { scopeType: "global", scopeId: "*" });
    const supplierId = request.headers.get("X-Supplier-Id") ?? "";
    const orderId = request.headers.get("X-Procurement-Order-Id") ?? "";
    const invoiceNumber = (request.headers.get("X-Invoice-Number") ?? "").trim();
    const invoiceDate = request.headers.get("X-Invoice-Date") ?? "";
    const currency = (request.headers.get("X-Invoice-Currency") ?? "").toUpperCase();
    const amountMinor = request.headers.get("X-Invoice-Amount-Minor") ?? "";
    const fileName = safeFileName(request.headers.get("X-File-Name"));
    const idempotencyKey = request.headers.get("Idempotency-Key") ?? "";
    if (!UUID.test(supplierId) || !UUID.test(orderId) || !UUID.test(idempotencyKey) ||
      !invoiceNumber || invoiceNumber.length > 100 || !DATE.test(invoiceDate) ||
      Number.isNaN(Date.parse(invoiceDate + "T00:00:00Z")) ||
      !/^[A-Z]{3}$/.test(currency) || !/^[1-9]\d{0,14}$/.test(amountMinor) ||
      !fileName || (request.headers.get("Content-Type") ?? "").split(";")[0].trim().toLowerCase() !== "application/pdf") {
      return badRequestResponse("The supplier invoice upload details are invalid.", { requestId: context.requestId });
    }
    let bytes: Uint8Array;
    try { bytes = await readBounded(request); }
    catch (error) { return badRequestResponse(error instanceof Error ? error.message : "The invoice PDF could not be read.", { requestId: context.requestId }); }
    if (!isPdf(bytes)) return badRequestResponse("The uploaded file is not a valid PDF document.", { requestId: context.requestId });

    const fileHash = await sha256(bytes);
    const normalized = { supplierId, orderId, invoiceNumber, invoiceDate, currency, amountMinor, fileName, fileSizeBytes: bytes.length, sha256: fileHash };
    const payloadHash = await sha256(new TextEncoder().encode(JSON.stringify(normalized)));
    const proposedPath = "supplier-invoices/" + supplierId + "/" + crypto.randomUUID();
    const sessionResult = await service.rpc("create_supplier_invoice_upload_session", {
      p_actor_user_id: user.id, p_idempotency_key: idempotencyKey, p_payload_hash: payloadHash,
      p_supplier_id: supplierId, p_procurement_order_id: orderId, p_invoice_number: invoiceNumber,
      p_invoice_date: invoiceDate, p_currency_code: currency, p_amount_minor: amountMinor,
      p_file_name: fileName, p_file_size_bytes: bytes.length, p_sha256_hex: fileHash, p_storage_path: proposedPath,
    });
    if (sessionResult.error) {
      if (sessionResult.error.code === "23505") return new Response(JSON.stringify({
        success: false, message: "An invoice with this supplier invoice number is already being registered.", request_id: context.requestId,
      }), { status: 409, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
      if (sessionResult.error.code === "22023") return badRequestResponse(
        "The purchase order or invoice details are invalid. Use a new idempotency key for a changed upload.",
        { requestId: context.requestId },
      );
      throw new Error("A secure supplier invoice upload session could not be created.");
    }
    const session = firstRecord(sessionResult.data);
    if (!session || typeof session.upload_session_id !== "string" ||
      typeof session.storage_object_path !== "string" || typeof session.session_status !== "string") {
      throw new Error("The supplier invoice upload session returned an invalid response.");
    }
    if (session.session_status === "completed" && typeof session.invoice_id === "string") {
      return successResponse({ invoiceId: session.invoice_id, status: "completed", replayed: true },
        "Previously completed invoice upload returned safely.", { requestId: context.requestId, cacheControl: "no-store" });
    }
    if (session.session_status !== "pending") return new Response(JSON.stringify({
      success: false, message: "This invoice upload session has expired. Start a fresh upload with a new request key.", request_id: context.requestId,
    }), { status: 409, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
    const storage = service.storage.from(BUCKET);
    const uploaded = await storage.upload(session.storage_object_path, bytes, {
      contentType: "application/pdf", cacheControl: "0", upsert: false,
    });
    if (uploaded.error) {
      const existing = await storage.download(session.storage_object_path);
      if (existing.error || !existing.data) throw new Error("The supplier invoice PDF could not be stored securely.");
      const existingBytes = new Uint8Array(await existing.data.arrayBuffer());
      if (existingBytes.length !== bytes.length || await sha256(existingBytes) !== fileHash) {
        throw new Error("An existing private invoice object does not match this upload.");
      }
    }
    const complete = await service.rpc("complete_supplier_invoice_upload", {
      p_actor_user_id: user.id, p_actor_role_snapshot: roleSnapshot, p_upload_session_id: session.upload_session_id, p_record_admin_audit: true, p_request_id: context.requestId,
    });
    if (complete.error) {
      throw new Error("The invoice PDF is stored privately, but its register record is not confirmed. Retry with the same Idempotency-Key; the file has not been deleted.");
    }
    const record = firstRecord(complete.data);
    if (!record || typeof record.invoice_id !== "string") throw new Error("Supplier invoice completion returned an invalid result.");
    return successResponse({ invoiceId: record.invoice_id, status: record.invoice_status, replayed: record.created !== true },
      record.created === true ? "Supplier invoice uploaded to private storage and registered." : "Existing supplier invoice returned safely.",
      { requestId: context.requestId, cacheControl: "no-store", status: record.created === true ? 201 : 200 });
  }

  if (action === "review") {
    await requirePermission(user.id, "review_supplier_invoices", service, { scopeType: "global", scopeId: "*" });
    let body: Record<string, unknown>;
    try {
      const raw = await request.text();
      if (new TextEncoder().encode(raw).length > 4096) return badRequestResponse("The invoice review request is too large.", { requestId: context.requestId });
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error();
      body = parsed as Record<string, unknown>;
    } catch { return badRequestResponse("A valid invoice review request is required.", { requestId: context.requestId }); }
    if (Object.keys(body).some((key) => !["invoiceId","decision","note"].includes(key)) ||
      typeof body.invoiceId !== "string" || !UUID.test(body.invoiceId) ||
      (body.decision !== "verified" && body.decision !== "rejected") ||
      (body.note !== undefined && body.note !== null && (typeof body.note !== "string" || body.note.length > 1000 ||
        /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(body.note)))) {
      return badRequestResponse("The invoice review fields are invalid.", { requestId: context.requestId });
    }
    if (!await verifyInvoiceDocumentIntegrity(service, body.invoiceId)) {
      return new Response(JSON.stringify({
        success: false, message: "The private invoice PDF is missing or no longer matches its recorded SHA-256. Review is blocked.", request_id: context.requestId,
      }), { status: 409, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
    }
    const result = await service.rpc("review_supplier_invoice_atomic", {
      p_reviewer_user_id: user.id, p_admin_role_snapshot: roleSnapshot, p_invoice_id: body.invoiceId, p_decision: body.decision,
      p_note: body.note ?? null, p_request_id: context.requestId,
    });
    if (result.error) {
      if (result.error.code === "42501") return new Response(JSON.stringify({
        success: false, message: "This invoice cannot be reviewed by this administrator.", request_id: context.requestId,
      }), { status: 403, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
      if (result.error.code === "55000") return new Response(JSON.stringify({
        success: false, message: "This invoice has already been reviewed or is no longer reviewable.", request_id: context.requestId,
      }), { status: 409, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
      throw new Error("The supplier invoice review could not be recorded.");
    }
    return successResponse(firstRecord(result.data), "Supplier invoice review recorded.", { requestId: context.requestId, cacheControl: "no-store" });
  }

  if (action === "approve") {
    await requirePermission(user.id, "approve_supplier_invoices", service, { scopeType: "global", scopeId: "*" });
    let body: Record<string, unknown>;
    try {
      const raw = await request.text();
      if (new TextEncoder().encode(raw).length > 4096) return badRequestResponse("The invoice approval request is too large.", { requestId: context.requestId });
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error();
      body = parsed as Record<string, unknown>;
    } catch { return badRequestResponse("A valid invoice approval request is required.", { requestId: context.requestId }); }
    if (Object.keys(body).some((key) => !["invoiceId","note"].includes(key)) ||
      typeof body.invoiceId !== "string" || !UUID.test(body.invoiceId) ||
      (body.note !== undefined && body.note !== null && (typeof body.note !== "string" || body.note.length > 1000 ||
        /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(body.note)))) {
      return badRequestResponse("The invoice approval fields are invalid.", { requestId: context.requestId });
    }
    if (!await verifyInvoiceDocumentIntegrity(service, body.invoiceId)) {
      return new Response(JSON.stringify({
        success: false, message: "The private invoice PDF is missing or no longer matches its recorded SHA-256. Approval is blocked.", request_id: context.requestId,
      }), { status: 409, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
    }
    const result = await service.rpc("approve_supplier_invoice_atomic", {
      p_approver_user_id: user.id, p_admin_role_snapshot: roleSnapshot, p_invoice_id: body.invoiceId,
      p_note: body.note ?? null, p_request_id: context.requestId,
    });
    if (result.error) {
      if (result.error.code === "42501") return new Response(JSON.stringify({
        success: false, message: "Only an independently verified invoice may be approved by a different authorised administrator.", request_id: context.requestId,
      }), { status: 403, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
      throw new Error("The supplier invoice could not be approved.");
    }
    return successResponse(firstRecord(result.data), "Verified supplier invoice approved for accounts payable.", {
      requestId: context.requestId, cacheControl: "no-store",
    });
  }

  return badRequestResponse("Unsupported supplier invoice action.", { requestId: context.requestId });
}, { functionName: "admin-supplier-invoice-documents", allowedMethods: ["GET","POST"] });

Deno.serve(handler);

import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { badRequestResponse, forbiddenResponse, successResponse } from "../_shared/response.ts";

const BUCKET = "rewario-supplier-invoices-private";
const MAX_FILE_BYTES = 10 * 1024 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const POLICY: RateLimitPolicy = { name: "supplier-invoice-documents", limit: 12, windowSeconds: 900 };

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

const handler = createEdgeHandler(async (request, context) => {
  const user = await requireAuthenticatedUser(request, createSupabaseUserClient(request));
  const service = createSupabaseServiceRoleClient();
  await requireRateLimit({
    policy: POLICY, identifier: user.id + ":" + getRequestIpIdentifier(request),
    store: createSupabaseRateLimitStore(service),
  });

  if (request.method === "GET") {
    const supplierId = new URL(request.url).searchParams.get("supplierId") ?? "";
    if (!UUID.test(supplierId)) return badRequestResponse("Choose a valid supplier account.", { requestId: context.requestId });
    const membership = await service.from("supplier_members")
      .select("member_role").eq("supplier_id", supplierId).eq("user_id", user.id)
      .eq("membership_status", "active").maybeSingle();
    if (membership.error) throw new Error("Supplier invoice access could not be checked.");
    if (!membership.data || !["owner","manager"].includes(membership.data.member_role)) {
      return forbiddenResponse("Only an active supplier owner or manager may view supplier invoice status.", { requestId: context.requestId });
    }
    const result = await service.from("supplier_invoices")
      .select("id,procurement_order_id,invoice_number,invoice_date,currency_code,amount_minor,invoice_status,verified_at,approved_at,created_at")
      .eq("supplier_id", supplierId).order("created_at", { ascending: false }).limit(100);
    if (result.error) throw new Error("Supplier invoice status could not be loaded.");
    return successResponse({
      invoices: (result.data ?? []).map((item) => ({
        id: item.id, procurementOrderId: item.procurement_order_id, invoiceNumber: item.invoice_number,
        invoiceDate: item.invoice_date, currency: item.currency_code, amountMinor: String(item.amount_minor),
        status: item.invoice_status, verifiedAt: item.verified_at, approvedAt: item.approved_at, createdAt: item.created_at,
      })),
    }, "Supplier invoice status loaded.", { requestId: context.requestId, cacheControl: "no-store" });
  }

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

  const membership = await service.from("supplier_members")
    .select("id,member_role,membership_status")
    .eq("supplier_id", supplierId).eq("user_id", user.id).eq("membership_status", "active")
    .maybeSingle();
  if (membership.error) throw new Error("Supplier membership could not be checked.");
  if (!membership.data || !["owner","manager"].includes(membership.data.member_role)) {
    return forbiddenResponse("Only an active supplier owner or manager may submit invoices for this supplier account.", {
      requestId: context.requestId,
    });
  }

  const supplier = await service.from("suppliers")
    .select("supplier_status,verification_status,agreement_status")
    .eq("id", supplierId).maybeSingle();
  if (supplier.error) throw new Error("Supplier eligibility could not be checked.");
  if (!supplier.data || supplier.data.supplier_status !== "active" ||
    supplier.data.verification_status !== "verified" || supplier.data.agreement_status !== "signed") {
    return forbiddenResponse("Invoice submission is available only to active, verified suppliers with a current signed agreement.", {
      requestId: context.requestId,
    });
  }

  let bytes: Uint8Array;
  try { bytes = await readBounded(request); }
  catch (error) {
    return badRequestResponse(error instanceof Error ? error.message : "The invoice PDF could not be read.", { requestId: context.requestId });
  }
  if (!isPdf(bytes)) return badRequestResponse("The uploaded file is not a valid PDF document.", { requestId: context.requestId });

  const fileHash = await sha256(bytes);
  const normalized = {
    supplierId, orderId, invoiceNumber, invoiceDate, currency, amountMinor,
    fileName, fileSizeBytes: bytes.length, sha256: fileHash,
  };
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
      success: false, message: "An invoice with this number is already being submitted for this supplier.", request_id: context.requestId,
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
    return successResponse({ invoiceId: session.invoice_id, status: "submitted", replayed: true },
      "Previously submitted supplier invoice returned safely.", { requestId: context.requestId, cacheControl: "no-store" });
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
    p_actor_user_id: user.id, p_actor_role_snapshot: "supplier_" + membership.data.member_role,
    p_upload_session_id: session.upload_session_id, p_record_admin_audit: false, p_request_id: context.requestId,
  });
  if (complete.error) {
    throw new Error("The invoice PDF is stored privately, but its register record is not confirmed. Retry with the same Idempotency-Key; the file has not been deleted.");
  }
  const record = firstRecord(complete.data);
  if (!record || typeof record.invoice_id !== "string") throw new Error("Supplier invoice completion returned an invalid result.");
  return successResponse({
    invoiceId: record.invoice_id, status: record.invoice_status, replayed: record.created !== true,
  }, record.created === true ? "Invoice securely submitted to Rewario for independent verification." : "Existing supplier invoice returned safely.", {
    requestId: context.requestId, cacheControl: "no-store", status: record.created === true ? 201 : 200,
  });
}, { functionName: "supplier-invoice-documents", allowedMethods: ["GET","POST"] });

Deno.serve(handler);

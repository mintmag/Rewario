/**
 * Read-only Rewario Surprises administrative operations queue.
 * Never returns recipient contact/address data, card messages, private notes,
 * supplier relationships, payment-provider references or media metadata.
 */
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { requirePermission } from "../_shared/permissions.ts";
import { createSupabaseUserClient, createSupabaseServiceRoleClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { badRequestResponse, successResponse } from "../_shared/response.ts";

const LIMIT_POLICY: RateLimitPolicy = {
  name: "admin-surprise-orders-read-only",
  limit: 60,
  windowSeconds: 900,
};
const ORDER_STATUSES = new Set([
  "draft", "payment_pending", "paid", "stock_confirmed", "procurement_required",
  "procurement", "card_design_approved", "printing", "packaging",
  "ready_for_dispatch", "dispatched", "delivered", "delivery_failed",
  "returned", "cancelled", "payment_failed", "refund_pending", "refunded",
]);
const PAYMENT_STATUSES = new Set([
  "unpaid", "pending", "paid", "failed", "partially_refunded", "refunded",
]);

const handler = createEdgeHandler(async (request, context) => {
  const userClient = createSupabaseUserClient(request);
  const user = await requireAuthenticatedUser(request, userClient);
  const service = createSupabaseServiceRoleClient();

  await requirePermission(user.id, "view_admin_dashboard", service, {
    scopeType: "global",
    scopeId: "*",
  });
  await requireRateLimit({
    policy: LIMIT_POLICY,
    identifier: user.id + ":" + getRequestIpIdentifier(request),
    store: createSupabaseRateLimitStore(service),
  });

  const url = new URL(request.url);
  const rawLimit = url.searchParams.get("limit") ?? "25";
  const rawOffset = url.searchParams.get("offset") ?? "0";
  const status = url.searchParams.get("status") ?? "all";
  const paymentStatus = url.searchParams.get("payment_status") ?? "all";
  const limit = Number(rawLimit);
  const offset = Number(rawOffset);

  if (!/^\d{1,2}$/.test(rawLimit) || !Number.isSafeInteger(limit) || limit < 1 || limit > 50 ||
      !/^\d{1,7}$/.test(rawOffset) || !Number.isSafeInteger(offset) || offset < 0 ||
      (status !== "all" && !ORDER_STATUSES.has(status)) ||
      (paymentStatus !== "all" && !PAYMENT_STATUSES.has(paymentStatus))) {
    return badRequestResponse("The requested Rewario Surprises filter or page is invalid.", {
      requestId: context.requestId,
    });
  }

  let query = service.from("surprise_orders")
    .select("id,order_reference,order_type,order_status,payment_status,includes_physical_card,currency_code,product_subtotal_minor,card_price_minor,printing_fee_minor,packaging_fee_minor,procurement_fee_minor,delivery_fee_minor,service_fee_minor,other_fee_minor,discount_minor,tax_minor,total_amount_minor,paid_at,procurement_started_at,printing_started_at,packaging_started_at,dispatched_at,delivered_at,cancelled_at,created_at,updated_at", { count: "exact" })
    .eq("country_code", "NG")
    .order("created_at", { ascending: false })
    .range(offset, offset + limit - 1);

  if (status !== "all") query = query.eq("order_status", status);
  if (paymentStatus !== "all") query = query.eq("payment_status", paymentStatus);

  const result = await query;
  if (result.error) throw new Error("Rewario Surprises orders could not be loaded.");

  const orders = result.data ?? [];
  const orderIds = orders.map((order) => order.id);
  const printJobsResult = orderIds.length
    ? await service.from("surprise_print_jobs")
      .select("id,order_id,print_job_reference,job_status,approval_status")
      .in("order_id", orderIds)
    : { data: [], error: null };
  if (printJobsResult.error) throw new Error("Physical-card print jobs could not be loaded.");
  const printJobs = printJobsResult.data ?? [];
  const printJobIds = printJobs.map((job) => job.id);
  const revisionsResult = printJobIds.length
    ? await service.from("surprise_print_revisions")
      .select("print_job_id,revision_number,content_hash,revision_status,sender_review_status,submitted_at")
      .in("print_job_id", printJobIds)
      .order("revision_number", { ascending: false })
    : { data: [], error: null };
  if (revisionsResult.error) throw new Error("Physical-card proof revisions could not be loaded.");
  const latestRevisionByJob = new Map<string, Record<string, unknown>>();
  for (const revision of revisionsResult.data ?? []) {
    if (!latestRevisionByJob.has(revision.print_job_id)) latestRevisionByJob.set(revision.print_job_id, revision);
  }
  const printJobByOrder = new Map(printJobs.map((job) => [job.order_id, job]));

  const rows = (result.data ?? []).map((order) => ({
    order_reference: order.order_reference,
    order_type: order.order_type,
    order_status: order.order_status,
    payment_status: order.payment_status,
    includes_physical_card: order.includes_physical_card === true,
    print_job: (() => {
      const job = printJobByOrder.get(order.id);
      if (!job) return null;
      const revision = latestRevisionByJob.get(job.id);
      return {
        id: job.id,
        print_job_reference: job.print_job_reference,
        job_status: job.job_status,
        approval_status: job.approval_status,
        latest_revision: revision ? {
          revision_number: revision.revision_number,
          content_hash: revision.content_hash,
          revision_status: revision.revision_status,
          sender_review_status: revision.sender_review_status,
          submitted_at: revision.submitted_at,
        } : null,
      };
    })(),
    currency_code: order.currency_code,
    product_subtotal_minor: order.product_subtotal_minor,
    card_price_minor: order.card_price_minor,
    printing_fee_minor: order.printing_fee_minor,
    packaging_fee_minor: order.packaging_fee_minor,
    procurement_fee_minor: order.procurement_fee_minor,
    delivery_fee_minor: order.delivery_fee_minor,
    service_fee_minor: order.service_fee_minor,
    other_fee_minor: order.other_fee_minor,
    discount_minor: order.discount_minor,
    tax_minor: order.tax_minor,
    total_amount_minor: order.total_amount_minor,
    paid_at: order.paid_at,
    procurement_started_at: order.procurement_started_at,
    printing_started_at: order.printing_started_at,
    packaging_started_at: order.packaging_started_at,
    dispatched_at: order.dispatched_at,
    delivered_at: order.delivered_at,
    cancelled_at: order.cancelled_at,
    created_at: order.created_at,
    updated_at: order.updated_at,
  }));

  return successResponse({
    orders: rows,
    page: {
      limit,
      offset,
      total: result.count ?? 0,
      has_more: offset + rows.length < (result.count ?? 0),
    },
    filters: { status, payment_status: paymentStatus, country_code: "NG" },
  }, "Rewario Surprises operations queue loaded.", {
    requestId: context.requestId,
    cacheControl: "no-store",
  });
}, { functionName: "admin-surprise-orders", allowedMethods: ["GET"] });

Deno.serve(handler);

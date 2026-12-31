import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { createAuditService } from "../_shared/audit-service.ts";
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { getUserAuthorization, PermissionError } from "../_shared/permissions.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getUserRateLimitIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { assertObject, parseJsonRequest, ValidationError } from "../_shared/validation.ts";
import { createdResponse } from "../_shared/response.ts";
import { buildDigitalCardCatalogueRows, DIGITAL_CARD_CATEGORIES } from "../_shared/digital-card-catalogue.ts";

const RATE_LIMIT: RateLimitPolicy = { name: "admin-seed-digital-card-catalogue", limit: 2, windowSeconds: 3600 };

const handler = createEdgeHandler(async (request, context) => {
  const userClient = createSupabaseUserClient(request);
  const user = await requireAuthenticatedUser(request, userClient);
  const body = await parseJsonRequest(request, 1024);
  assertObject(body);
  if (Object.keys(body).length !== 0) {
    throw new ValidationError("The catalogue seed operation does not accept customer-supplied design data.");
  }

  const service = createSupabaseServiceRoleClient();
  const authorization = await getUserAuthorization(user.id, service, {
    scopeType: "global",
    scopeId: "*",
  });
  if (!authorization.isSuperAdmin) {
    throw new PermissionError(
      "Only the global Rewario Super Admin can initialise the master card collection.",
      "SUPER_ADMIN_REQUIRED",
    );
  }

  await requireRateLimit({
    policy: RATE_LIMIT,
    identifier: getUserRateLimitIdentifier(user.id),
    store: createSupabaseRateLimitStore(service),
  });

  const categoryResult = await service.from("gift_design_categories")
    .select("id,category_code,category_name,is_active")
    .in("category_code", [...DIGITAL_CARD_CATEGORIES])
    .eq("is_active", true);
  if (categoryResult.error || !categoryResult.data) {
    throw new Error("The active Rewario card categories could not be verified.");
  }

  const rows = buildDigitalCardCatalogueRows(categoryResult.data as Array<{
    id: string;
    category_code: string;
    category_name: string;
    is_active: boolean;
  }>);

  const seedResult = await service.from("gift_card_designs")
    .upsert(rows, { onConflict: "design_code", ignoreDuplicates: true })
    .select("id");
  if (seedResult.error) {
    throw new Error("The Rewario digital card collection could not be initialised.");
  }
  const verification = await service.from("gift_card_designs")
    .select("id,design_code")
    .in("design_code", rows.map((row) => row.design_code));
  if (verification.error || !Array.isArray(verification.data) || verification.data.length !== 320) {
    throw new Error("The 320-design Rewario digital card collection could not be verified completely.");
  }

  const audit = createAuditService(service);
  await audit.record({
    category: "catalogue",
    action: "digital_card_catalogue_seeded",
    outcome: "success",
    actor: { type: "admin", id: user.id },
    resource: { type: "gift_card_catalogue", id: "digital-gift-card-catalogue-v1", name: "Rewario Digital Card Collection" },
    description: "Global Super Admin initialised the 320-design digital card collection.",
    request: {
      requestId: context.requestId,
      correlationId: context.requestId,
      method: request.method,
      path: new URL(request.url).pathname,
    },
    metadata: { design_count: 320, category_count: DIGITAL_CARD_CATEGORIES.length, contexts: ["digital_gift"] },
  });

  return createdResponse({
    design_count: 320,
    category_count: DIGITAL_CARD_CATEGORIES.length,
    newly_created: Array.isArray(seedResult.data) ? seedResult.data.length : 0,
    verified_total: verification.data.length,
    catalogue_version: "digital-gift-card-catalogue-v1",
  }, "The Rewario digital card collection is ready.", { requestId: context.requestId });
}, { functionName: "admin-seed-digital-card-catalogue", allowedMethods: ["POST"] });

Deno.serve(handler);

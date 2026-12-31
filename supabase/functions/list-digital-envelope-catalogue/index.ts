/**
 * Rewario — Authenticated digital envelope catalogue.
 *
 * Only published, active digital-gift envelopes are returned. Private
 * storage object paths remain server-side; customers receive short-lived
 * signed URLs for approved active assets only.
 */
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { getUserAuthorization, PermissionError } from "../_shared/permissions.ts";
import { resolveDigitalEnvelopeCatalogueSelection } from "../_shared/digital-envelope-catalogue.ts";
import {
  getUserRateLimitIdentifier,
  requireRateLimit,
  type RateLimitPolicy,
} from "../_shared/rate-limit.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import {
  createSupabaseServiceRoleClient,
  createSupabaseUserClient,
} from "../_shared/supabase.ts";
import {
  serviceUnavailableResponse,
  successResponse,
} from "../_shared/response.ts";

const RATE_LIMIT: RateLimitPolicy = {
  name: "digital-envelope-catalogue",
  limit: 40,
  windowSeconds: 900,
};
const SIGNED_URL_TTL_SECONDS = 600;

interface AssetRow {
  asset_role: string;
  storage_bucket: string;
  storage_path: string;
  mime_type: string;
  is_active: boolean;
  is_required: boolean;
}

interface DesignRow {
  id: string;
  design_code: string;
  design_name: string;
  design_description: string | null;
  design_version: number;
  publication_status: string;
  is_active: boolean;
  supported_contexts: string[];
  available_from: string | null;
  available_until: string | null;
  renderer_config: unknown;
  display_order: number;
  is_featured: boolean;
  assets: AssetRow[];
}

const handler = createEdgeHandler(async (request, context) => {
  const userClient = createSupabaseUserClient(request);
  const user = await requireAuthenticatedUser(request, userClient);
  const service = createSupabaseServiceRoleClient();
  const authorization = await getUserAuthorization(user.id, service, {
    scopeType: "global",
    scopeId: "*",
  });
  if (!authorization.isSuperAdmin) {
    throw new PermissionError(
      "The standard Rewario envelope is fixed. Envelope catalogue previews are restricted to the global Super Admin.",
      "SUPER_ADMIN_REQUIRED",
    );
  }

  await requireRateLimit({
    policy: RATE_LIMIT,
    identifier: getUserRateLimitIdentifier(user.id),
    store: createSupabaseRateLimitStore(service),
  });

  const now = new Date().toISOString();
  const result = await service
    .from("digital_envelope_designs")
    .select("id,design_code,design_name,design_description,design_version,publication_status,is_active,supported_contexts,available_from,available_until,renderer_config,display_order,is_featured,assets:digital_envelope_design_assets(asset_role,storage_bucket,storage_path,mime_type,is_active,is_required)")
    .contains("supported_contexts", ["digital_gift"])
    .eq("publication_status", "published")
    .eq("is_active", true)
    .or(`available_from.is.null,available_from.lte.${now}`)
    .or(`available_until.is.null,available_until.gt.${now}`)
    .order("display_order", { ascending: true })
    .limit(60);

  if (result.error || !result.data) {
    return serviceUnavailableResponse(
      "The digital envelope collection is temporarily unavailable. Please try again.",
      { requestId: context.requestId, cacheControl: "no-store" },
    );
  }

  const designs = [];
  for (const row of result.data as unknown as DesignRow[]) {
    try {
      const selection = resolveDigitalEnvelopeCatalogueSelection(row);
      const approvedAssets = selection.snapshot.assets;
      const signedAssets = [];
      for (const asset of approvedAssets) {
        const signed = await service.storage
          .from(asset.storageBucket)
          .createSignedUrl(asset.storagePath, SIGNED_URL_TTL_SECONDS);
        if (signed.error || !signed.data?.signedUrl) {
          throw new Error("An approved envelope asset could not be signed.");
        }
        signedAssets.push({
          role: asset.role,
          url: signed.data.signedUrl,
          expires_in_seconds: SIGNED_URL_TTL_SECONDS,
          mime_type: asset.mimeType,
        });
      }

      designs.push({
        id: selection.designId,
        code: selection.designCode,
        name: selection.designName,
        description: row.design_description,
        version: selection.designVersion,
        featured: row.is_featured === true,
        display_order: Number.isFinite(row.display_order) ? row.display_order : 0,
        renderer: selection.snapshot.rendererConfig,
        assets: signedAssets,
      });
    } catch {
      // A malformed design or an asset-signing failure excludes that design.
      // It never causes storage paths or partial/untrusted records to leak.
      continue;
    }
  }

  return successResponse({
    currency: "NGN",
    catalogue_version: "digital-envelope-catalogue-v1",
    signed_url_ttl_seconds: SIGNED_URL_TTL_SECONDS,
    designs,
  }, "Digital envelope collection loaded.", {
    requestId: context.requestId,
    cacheControl: "no-store",
  });
}, { functionName: "list-digital-envelope-catalogue", allowedMethods: ["GET"] });

Deno.serve(handler);

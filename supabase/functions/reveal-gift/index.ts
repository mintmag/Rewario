/**
 * Rewario — Public recipient gift reveal.
 * Verifies the reveal PIN with keyed HMAC and creates a short-lived,
 * reveal-only session. The redemption secret is never accepted here.
 */
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { createSupabaseServiceRoleClient } from "../_shared/supabase.ts";
import { parseGiftRevealInput } from "../_shared/gift-reveal.ts";
import { hashGiftCredential } from "../_shared/gift-credentials.ts";
import { DIGITAL_ENVELOPE_ASSET_ROLES, parseDigitalEnvelopeRendererConfig } from "../_shared/gift-envelope.ts";
import { constantTimeEqualHex, generateSecureUrlToken, sha256Hex } from "../_shared/security.ts";
import { parseJsonRequest } from "../_shared/validation.ts";
import { notFoundResponse, serviceUnavailableResponse, successResponse } from "../_shared/response.ts";

const IP_RATE_LIMIT: RateLimitPolicy = { name: "gift-reveal-ip", limit: 30, windowSeconds: 900 };
const REFERENCE_RATE_LIMIT: RateLimitPolicy = { name: "gift-reveal-reference", limit: 5, windowSeconds: 900 };
const REVEAL_SESSION_SECONDS = 14 * 60;

interface GiftRevealRow {
  id: string;
  gift_reference: string;
  reveal_pin_hash: string;
  sender_message: string;
  recipient_name: string | null;
  sender_display_mode: string;
  sender_display_name: string | null;
  company_name: string | null;
  company_logo_url: string | null;
  original_value_minor: string | number;
  remaining_value_minor: string | number;
  currency_code: string;
  currency_exponent: number;
  expires_at: string | null;
  design_snapshot: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function createPublicEnvelopeSnapshot(
  service: ReturnType<typeof createSupabaseServiceRoleClient>,
  designSnapshot: unknown,
): Promise<Record<string, unknown> | null> {
  if (!isRecord(designSnapshot) || !isRecord(designSnapshot.digital_envelope)) return null;
  const snapshot = designSnapshot.digital_envelope;
  if (snapshot.snapshotSchemaVersion !== 1 ||
      typeof snapshot.designId !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(snapshot.designId) ||
      typeof snapshot.designCode !== "string" || snapshot.designCode.length > 64 ||
      typeof snapshot.designName !== "string" || snapshot.designName.length > 120 ||
      !Number.isInteger(snapshot.designVersion) || Number(snapshot.designVersion) < 1 ||
      typeof snapshot.capturedAt !== "string" || !Number.isFinite(Date.parse(snapshot.capturedAt)) ||
      !Array.isArray(snapshot.assets) || snapshot.assets.length < 1 || snapshot.assets.length > 20) {
    return null;
  }
  let renderer: ReturnType<typeof parseDigitalEnvelopeRendererConfig>;
  try { renderer = parseDigitalEnvelopeRendererConfig(snapshot.rendererConfig); } catch { return null; }
  const assets: Array<Record<string, string>> = [];
  for (const raw of snapshot.assets) {
    if (!isRecord(raw) ||
        !DIGITAL_ENVELOPE_ASSET_ROLES.includes(raw.role as typeof DIGITAL_ENVELOPE_ASSET_ROLES[number]) ||
        typeof raw.storageBucket !== "string" || !/^[a-z0-9][a-z0-9._-]{0,62}$/.test(raw.storageBucket) ||
        typeof raw.storagePath !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,511}$/.test(raw.storagePath) ||
        typeof raw.mimeType !== "string" || !["image/png","image/jpeg","image/webp","image/svg+xml"].includes(raw.mimeType)) {
      return null;
    }
    const signed = await service.storage.from(raw.storageBucket).createSignedUrl(raw.storagePath, 600);
    if (signed.error || !signed.data?.signedUrl) return null;
    assets.push({ role: raw.role as string, url: signed.data.signedUrl, mime_type: raw.mimeType });
  }
  return {
    design_code: snapshot.designCode,
    design_name: snapshot.designName,
    design_version: snapshot.designVersion,
    renderer,
    assets,
  };
}


async function createPublicCardDesignSnapshot(
  service: ReturnType<typeof createSupabaseServiceRoleClient>,
  value: unknown,
): Promise<Record<string, unknown> | null> {
  if (!isRecord(value)) return null;
  if (isRecord(value.catalogue_card_design)) {
    const design = value.catalogue_card_design;
    const bucket = design.preview_bucket;
    const path = design.preview_storage_path;
    if (typeof design.id !== "string" ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(design.id) ||
        typeof design.code !== "string" || design.code.length > 80 ||
        typeof design.name !== "string" || design.name.length > 120 ||
        !Number.isInteger(design.version) || Number(design.version) < 1 ||
        !["portrait", "landscape", "square", "custom"].includes(String(design.aspect_ratio)) ||
        typeof bucket !== "string" || !/^[a-z0-9][a-z0-9._-]{0,62}$/.test(bucket) ||
        typeof path !== "string" || path.length < 1 || path.length > 512 ||
        !/^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,511}$/.test(path) ||
        path.split("/").some((segment) => segment === "." || segment === "..")) return null;
    const signed = await service.storage.from(bucket).createSignedUrl(path, 600);
    if (signed.error || !signed.data?.signedUrl) return null;
    return {
      type: "catalogue", id: design.id, code: design.code, name: design.name,
      version: design.version, aspect_ratio: design.aspect_ratio,
      preview_url: signed.data.signedUrl,
    };
  }
  if (!isRecord(value.card_design)) return null;
  const design = value.card_design;
  const themes = ["romantic","birthday","corporate","celebration","minimal","elegant"];
  const palettes = ["champagne","burgundy","emerald","blush","ivory","midnight","crimson","lavender","ocean","onyx","sage"];
  const elements = ["rose","tulip","sunflower","lily","heart","ribbon","petals","stars","confetti","leaves","butterfly","balloons","cake","giftbox","crown","doves","music","geometric","clouds","moon","mountains"];
  if (typeof design.theme !== "string" || !themes.includes(design.theme) ||
      typeof design.palette !== "string" || !palettes.includes(design.palette) ||
      !Array.isArray(design.elements) || design.elements.length > 10 ||
      design.elements.some((item) => typeof item !== "string" || !elements.includes(item)) ||
      !["balanced","upper-left","upper-right","center"].includes(String(design.heartPlacement)) ||
      (design.flowerPlacement !== undefined && !["balanced","top","bottom","upper-left","upper-right","lower-left","lower-right"].includes(String(design.flowerPlacement))) ||
      !Number.isInteger(design.heartCount) || Number(design.heartCount) < 0 || Number(design.heartCount) > 8 ||
      !Number.isInteger(design.roseCount) || Number(design.roseCount) < 0 || Number(design.roseCount) > 8 ||
      typeof design.roseScale !== "number" || !Number.isFinite(design.roseScale) ||
      design.roseScale < .65 || design.roseScale > 1.8) return null;
  return {
    type: "composer", theme: design.theme, palette: design.palette,
    elements: [...new Set(design.elements)], heartPlacement: design.heartPlacement,
    flowerPlacement: design.flowerPlacement ?? "balanced", heartCount: design.heartCount,
    roseCount: design.roseCount, roseScale: design.roseScale,
  };
}

function readHashPepper(): string {
  const value = Deno.env.get("GIFT_CREDENTIAL_HASH_PEPPER")?.trim() ?? "";
  if (new TextEncoder().encode(value).length < 32) {
    throw new Error("Gift credential verification is not configured.");
  }
  return value;
}

async function recordFailedAttempt(
  service: ReturnType<typeof createSupabaseServiceRoleClient>,
  giftId: string,
): Promise<void> {
  try {
    await service.from("gift_access_attempts").insert({
      gift_id: giftId,
      attempt_type: "reveal_pin",
      attempt_result: "failed",
      failure_reason: "credential_mismatch",
      metadata: { session_scope: "reveal" },
    });
  } catch {
    // Failed-attempt telemetry must never expose the submitted PIN.
  }
}

const handler = createEdgeHandler(async (request, context) => {
  const input = parseGiftRevealInput(await parseJsonRequest(request, 2048));
  const service = createSupabaseServiceRoleClient();
  const limiter = createSupabaseRateLimitStore(service);
  const ipIdentifier = getRequestIpIdentifier(request);

  await requireRateLimit({ policy: IP_RATE_LIMIT, identifier: ipIdentifier, store: limiter });
  await requireRateLimit({
    policy: REFERENCE_RATE_LIMIT,
    identifier: ipIdentifier + ":gift:" + input.giftReference,
    store: limiter,
  });

  const result = await service.from("digital_gifts")
    .select("id,gift_reference,reveal_pin_hash,sender_message,recipient_name,sender_display_mode,sender_display_name,company_name,company_logo_url,original_value_minor,remaining_value_minor,currency_code,currency_exponent,expires_at,design_snapshot")
    .eq("gift_reference", input.giftReference)
    .maybeSingle();

  if (result.error) throw new Error("The gift could not be verified.");
  if (!result.data) {
    return notFoundResponse("The gift reference or reveal PIN is invalid, or the gift is unavailable.", { requestId: context.requestId });
  }

  const gift = result.data as GiftRevealRow;
  const candidateHash = await hashGiftCredential(gift.id, "reveal", input.revealPin, readHashPepper());
  if (!constantTimeEqualHex(candidateHash, gift.reveal_pin_hash)) {
    await recordFailedAttempt(service, gift.id);
    return notFoundResponse("The gift reference or reveal PIN is invalid, or the gift is unavailable.", { requestId: context.requestId });
  }

  const envelope = await createPublicEnvelopeSnapshot(service, gift.design_snapshot).catch(() => null);
  const cardDesign = await createPublicCardDesignSnapshot(service, gift.design_snapshot).catch(() => null);

  const accessToken = generateSecureUrlToken(32);
  const accessTokenHash = await sha256Hex(accessToken);
  const expiresAt = new Date(Date.now() + REVEAL_SESSION_SECONDS * 1000).toISOString();
  const sessionResult = await service.rpc("create_gift_reveal_session", {
    p_gift_id: gift.id,
    p_access_token_hash: accessTokenHash,
    p_expires_at: expiresAt,
    p_recipient_user_id: null,
  });

  if (sessionResult.error) {
    const rpcError = sessionResult.error as { code?: string };
    if (rpcError.code === "P0001") {
      return notFoundResponse("The gift reference or reveal PIN is invalid, or the gift is unavailable.", { requestId: context.requestId });
    }
    throw new Error("The gift reveal session could not be recorded.");
  }
  if (!sessionResult.data) {
    throw new Error("The gift reveal session could not be recorded.");
  }

  const session = sessionResult.data as Record<string, unknown>;
  if (typeof session.session_id !== "string" ||
      typeof session.session_expires_at !== "string" ||
      typeof session.gift_status !== "string") {
    return serviceUnavailableResponse("The gift could not be opened securely. Please try again.", { requestId: context.requestId });
  }

  return successResponse({
    access_token: accessToken,
    session_scope: "reveal",
    session_expires_at: session.session_expires_at,
    gift: {
      gift_reference: gift.gift_reference,
      sender_message: gift.sender_message,
      recipient_name: gift.recipient_name,
      sender_display_mode: gift.sender_display_mode,
      sender_display_name: gift.sender_display_mode === "anonymous" ? null : gift.sender_display_name,
      company_name: gift.sender_display_mode === "company" ? gift.company_name : null,
      company_logo_url: gift.sender_display_mode === "company" ? gift.company_logo_url : null,
      original_value_minor: String(gift.original_value_minor),
      remaining_value_minor: String(gift.remaining_value_minor),
      currency_code: gift.currency_code.trim(),
      currency_exponent: gift.currency_exponent,
      status: session.gift_status,
      expires_at: gift.expires_at,
      envelope,
      card_design: cardDesign,
    },
  }, "Your Rewario gift has been revealed.", { requestId: context.requestId });
}, { functionName: "reveal-gift", allowedMethods: ["POST"] });

Deno.serve(handler);

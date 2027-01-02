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


function createPublicCardDesignSnapshot(value: unknown): Record<string, unknown> | null {
  if (!isRecord(value) || !isRecord(value.card_design)) return null;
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
    theme: design.theme, palette: design.palette, elements: [...new Set(design.elements)],
    heartPlacement: design.heartPlacement, flowerPlacement: design.flowerPlacement ?? "balanced", heartCount: design.heartCount,
    roseCount: design.roseCount, roseScale: design.roseScale,
  };
}

function createPublicDigitalCardSnapshot(value: unknown): Record<string, unknown> | null {
  if (!isRecord(value) || !isRecord(value.digital_card)) return null;
  const card = value.digital_card;
  const layout = isRecord(card.layout) ? card.layout : {};
  const theme = isRecord(card.theme) ? card.theme : {};
  const decoration = isRecord(card.decoration) ? card.decoration : {};
  const typography = isRecord(card.typography) ? card.typography : {};
  const palettes = ["burgundy","champagne","emerald","blush","ivory","midnight","crimson","lavender","ocean","sage"];
  const themes = ["birthday","celebration","romantic","elegant","corporate"];
  const elements = ["rose","tulip","sunflower","lily","heart","ribbon","petals","stars","confetti","leaves","butterfly","balloons","cake","giftbox","crown","doves","music","geometric","clouds","moon","mountains"];
  const categoryCode = typeof card.category_code === "string" && /^[a-z-]{2,40}$/.test(card.category_code)
    ? card.category_code : "just-because";
  const palette = typeof theme.palette === "string" && palettes.includes(theme.palette) ? theme.palette : "champagne";
  const elementList = Array.isArray(decoration.elements)
    ? decoration.elements.filter((item): item is string => typeof item === "string" && elements.includes(item)).slice(0, 10)
    : [];
  const heading = typeof card.occasion_title === "string" ? card.occasion_title.slice(0, 80) : "A Thoughtful Gift";
  const designName = typeof card.name === "string" ? card.name.slice(0, 120) : "Rewario Signature";
  const designCode = typeof card.code === "string" && /^rw-digital-[a-z-]+-[a-z-]+$/.test(card.code) ? card.code : "";
  const designVersion = Number.isSafeInteger(card.version) ? Number(card.version) : 1;
  const themeName = typeof layout.theme === "string" && themes.includes(layout.theme) ? layout.theme : "elegant";
  const heartPlacement = ["balanced","upper-left","upper-right","center"].includes(String(layout.heart_placement))
    ? String(layout.heart_placement) : "balanced";
  const flowerPlacement = ["balanced","top","bottom","upper-left","upper-right","lower-left","lower-right"].includes(String(layout.flower_placement))
    ? String(layout.flower_placement) : "balanced";
  const heartCount = Number.isInteger(layout.heart_count) ? Math.max(0, Math.min(8, Number(layout.heart_count))) : 0;
  const roseCount = Number.isInteger(layout.rose_count) ? Math.max(0, Math.min(8, Number(layout.rose_count))) : 0;
  const roseScale = typeof layout.rose_scale === "number" && Number.isFinite(layout.rose_scale)
    ? Math.max(.65, Math.min(1.8, layout.rose_scale)) : 1;
  return {
    id: typeof card.id === "string" ? card.id : null,
    code: designCode,
    name: designName,
    version: designVersion,
    category_code: categoryCode,
    occasion_title: heading,
    layout: { theme: themeName, heart_placement: heartPlacement, flower_placement: flowerPlacement, heart_count: heartCount, rose_count: roseCount, rose_scale: roseScale },
    theme: { palette },
    typography: {
      heading_font: typeof typography.heading_font === "string" ? typography.heading_font.slice(0, 40) : "Georgia",
      body_font: typeof typography.body_font === "string" ? typography.body_font.slice(0, 40) : "Georgia",
      heading_style: typeof typography.heading_style === "string" ? typography.heading_style.slice(0, 40) : "editorial",
      copy_style: typeof typography.copy_style === "string" ? typography.copy_style.slice(0, 40) : "personal",
    },
    decoration: {
      elements: [...new Set(elementList)],
      motif_code: typeof decoration.motif_code === "string" && /^[a-z-]{2,40}$/.test(decoration.motif_code)
        ? decoration.motif_code : "signature",
    },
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
  const cardDesign = createPublicCardDesignSnapshot(gift.design_snapshot);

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

  const compositionResult = await service.from("digital_gift_compositions")
    .select("route")
    .eq("gift_id", gift.id)
    .maybeSingle();
  if (compositionResult.error) throw new Error("The gift composition could not be loaded.");

  let productCollection: Record<string, unknown> | null = null;
  if (compositionResult.data?.route === "merchant_product") {
    const orderResult = await service.from("digital_gift_product_collection_orders")
      .select("id,status,product_id,merchant_store_id,quantity,currency_code,total_price_minor,created_at")
      .eq("gift_id", gift.id)
      .maybeSingle();
    if (orderResult.error || !orderResult.data) {
      throw new Error("The merchant collection details could not be loaded.");
    }
    const [productResult, storeResult] = await Promise.all([
      service.from("marketplace_products").select("product_name").eq("id", orderResult.data.product_id).maybeSingle(),
      service.from("marketplace_merchant_stores").select("store_name,address_line_1,city_id").eq("id", orderResult.data.merchant_store_id).maybeSingle(),
    ]);
    if (productResult.error || storeResult.error || !productResult.data || !storeResult.data) {
      throw new Error("The merchant collection location could not be loaded.");
    }
    const cityResult = await service.from("cities").select("name").eq("id", storeResult.data.city_id).maybeSingle();
    if (cityResult.error) throw new Error("The merchant collection city could not be loaded.");
    productCollection = {
      order_id: orderResult.data.id,
      status: orderResult.data.status,
      product_name: productResult.data.product_name,
      store_name: storeResult.data.store_name,
      store_address: storeResult.data.address_line_1,
      city_name: cityResult.data?.name ?? null,
      quantity: orderResult.data.quantity,
      total_price_minor: String(orderResult.data.total_price_minor),
      currency_code: orderResult.data.currency_code.trim(),
      collection_code_available: orderResult.data.status === "ready_for_collection",
    };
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
      composition_route: compositionResult.data?.route ?? 'rewario_credits',
      product_collection: productCollection,
      expires_at: gift.expires_at,
      envelope,
      card_design: cardDesign,
      digital_card: createPublicDigitalCardSnapshot(gift.design_snapshot),
      card_dedication: isRecord(gift.design_snapshot) && typeof gift.design_snapshot.card_dedication === "string"
        ? gift.design_snapshot.card_dedication.slice(0, 500) : null,
    },
  }, "Your Rewario gift has been revealed.", { requestId: context.requestId });
}, { functionName: "reveal-gift", allowedMethods: ["POST"] });

Deno.serve(handler);

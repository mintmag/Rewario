import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { createSupabaseServiceRoleClient, getSupabaseEnvironment } from "../_shared/supabase.ts";
import { parseJsonRequest, ValidationError } from "../_shared/validation.ts";
import { jsonResponse } from "../_shared/response.ts";
import { composeSignatureCardSvg, type SignatureCardSide } from "../_shared/signature-card-compositor.ts";
import { preflightSignatureCardArtwork } from "../_shared/signature-card-artwork-preflight.ts";

const MAX_BODY_BYTES = 24 * 1024;
const MAX_PORTRAIT_BYTES = 4 * 1024 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

async function secretMatches(supplied: string, expected: string): Promise<boolean> {
  if (supplied.length < 32 || expected.length < 32) return false;
  const encoder = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(supplied)),
    crypto.subtle.digest("SHA-256", encoder.encode(expected)),
  ]);
  const left = new Uint8Array(a), right = new Uint8Array(b);
  let difference = 0;
  for (let i = 0; i < left.length; i++) difference |= left[i] ^ right[i];
  return difference === 0;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunk) {
    binary += String.fromCharCode(...bytes.subarray(offset, Math.min(offset + chunk, bytes.length)));
  }
  return btoa(binary);
}

async function fetchBrandArtwork(origin: string, side: SignatureCardSide): Promise<string> {
  const path = side === "front" ? "/assets/images/cards/rewario-signature-card.svg" :
    side === "inside" ? "/assets/images/cards/rewario-signature-card-inside.svg" : "/assets/images/cards/rewario-signature-card-back.svg";
  const response = await fetch(origin + path, { method: "GET", redirect: "error", signal: AbortSignal.timeout(10_000), headers: { "Accept": "image/svg+xml" } });
  if (!response.ok || !(response.headers.get("content-type") ?? "").toLowerCase().includes("image/svg+xml")) throw new Error("The approved Rewario card artwork is unavailable.");
  const declaredLength = Number(response.headers.get("content-length") ?? "0");
  if (declaredLength > 512_000) throw new Error("The approved card artwork exceeds its size limit.");
  let source = await response.text();
  await preflightSignatureCardArtwork({ side, svg: source });
  if (!source.trimStart().startsWith("<svg") || source.length > 512_000 || /<script\b|<foreignObject\b|<!DOCTYPE|javascript:/i.test(source) || /\son[a-z]+\s*=/i.test(source)) throw new Error("The approved card artwork did not pass safe SVG checks.");
  if (side === "back" && source.includes('href="/assets/images/brand/logo-light.svg"')) {
    const logoResponse = await fetch(origin + "/assets/images/brand/logo-light.svg", {
      method: "GET", redirect: "error", signal: AbortSignal.timeout(10_000),
      headers: { "Accept": "image/svg+xml" },
    });
    if (!logoResponse.ok || !(logoResponse.headers.get("content-type") ?? "").toLowerCase().includes("image/svg+xml")) {
      throw new Error("The approved Rewario card logo is unavailable.");
    }
    const logoSource = await logoResponse.text();
    if (!logoSource.trimStart().startsWith("<svg") || logoSource.length > 128_000 ||
        /<script\b|<foreignObject\b|<!DOCTYPE|javascript:/i.test(logoSource) ||
        /\son[a-z]+\s*=/i.test(logoSource)) {
      throw new Error("The approved Rewario card logo did not pass safe SVG checks.");
    }
    const logoBytes = new TextEncoder().encode(logoSource);
    let logoBinary = "";
    for (let offset = 0; offset < logoBytes.length; offset += 0x8000) {
      logoBinary += String.fromCharCode(...logoBytes.subarray(offset, Math.min(offset + 0x8000, logoBytes.length)));
    }
    source = source.replace('href="/assets/images/brand/logo-light.svg"', 'href="data:image/svg+xml;base64,' + btoa(logoBinary) + '"');
  }
  const bytes = new TextEncoder().encode(source); let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) binary += String.fromCharCode(...bytes.subarray(offset, Math.min(offset + 0x8000, bytes.length)));
  return "data:image/svg+xml;base64," + btoa(binary);
}
async function fetchApprovedPortrait(input: {
  mediaId: string; contextType: "digital_gift" | "physical_surprise";
  contextId: string; purpose: string; accessSecret: string;
}): Promise<{ dataUri: string; presentationStyle: "framed" | "circle" | "editorial" }> {
  const env = getSupabaseEnvironment();
  const accessResponse = await fetch(
    env.url + "/functions/v1/issue-recipient-portrait-render-access",
    {
      method: "POST",
      headers: {
        "Authorization": "Bearer " + env.serviceRoleKey,
        "apikey": env.serviceRoleKey,
        "Content-Type": "application/json",
        "x-rewario-portrait-renderer": input.accessSecret,
      },
      body: JSON.stringify({
        media_id: input.mediaId,
        context_type: input.contextType,
        context_id: input.contextId,
        access_purpose: input.purpose,
      }),
      signal: AbortSignal.timeout(12_000),
    },
  );
  if (!accessResponse.ok) throw new Error("Approved portrait access was not granted.");
  const access = await accessResponse.json();
  const signedUrl = access?.data?.signed_url;
  const style = access?.data?.presentation_style;
  if (typeof signedUrl !== "string" || !signedUrl.startsWith(env.url + "/storage/v1/object/sign/")) {
    throw new Error("Portrait access response was invalid.");
  }
  const portraitResponse = await fetch(signedUrl, {
    method: "GET",
    redirect: "error",
    signal: AbortSignal.timeout(12_000),
  });
  if (!portraitResponse.ok) throw new Error("Approved portrait could not be retrieved.");
  const declaredLength = Number(portraitResponse.headers.get("content-length") ?? "0");
  if (declaredLength > MAX_PORTRAIT_BYTES) throw new Error("Approved portrait exceeds the renderer size limit.");
  const bytes = new Uint8Array(await portraitResponse.arrayBuffer());
  if (bytes.byteLength < 16 || bytes.byteLength > MAX_PORTRAIT_BYTES ||
      String.fromCharCode(...bytes.subarray(0, 4)) !== "RIFF" ||
      String.fromCharCode(...bytes.subarray(8, 12)) !== "WEBP") {
    throw new Error("Approved portrait is not a bounded WebP image.");
  }
  return {
    dataUri: "data:image/webp;base64," + bytesToBase64(bytes),
    presentationStyle: style === "circle" || style === "editorial" ? style : "framed",
  };
}

const handler = createEdgeHandler(async (request, context) => {
  const expected = Deno.env.get("REWARIO_CARD_RENDERER_SECRET")?.trim() ?? "";
  const supplied = request.headers.get("x-rewario-card-renderer")?.trim() ?? "";
  if (!await secretMatches(supplied, expected)) {
    return jsonResponse({ success: false, message: "Not authorised." }, { status: 401, requestId: context.requestId });
  }

  const body = await parseJsonRequest(request, MAX_BODY_BYTES);
  const allowed = new Set([
    "side", "context_type", "context_id", "access_purpose", "media_id",
    "message", "sender_display_name", "recipient_display_name",
    "gift_value_label", "remaining_value_label", "design_id", "campaign_id",
  ]);
  if (!body || Object.keys(body).some((key) => !allowed.has(key))) {
    throw new ValidationError("The card render request is invalid.", [
      { path: "request", message: "Only the supported card-render fields are accepted." },
    ]);
  }
  const side = body.side;
  const designId = body.design_id;
  const contextType = body.context_type;
  const campaignId = body.campaign_id;
  if (typeof designId !== "string" || !UUID.test(designId) ||
      !["digital_gift","physical_surprise"].includes(String(contextType)) ||
      (campaignId !== undefined && (typeof campaignId !== "string" || !UUID.test(campaignId)))) {
    throw new ValidationError("A published Rewario card design and valid gift context are required.");
  }
  const service = createSupabaseServiceRoleClient();
  const designResult = await service.from("gift_card_designs")
    .select("id,design_code,design_name,theme_config,decoration_config,supported_contexts")
    .eq("id", designId).eq("is_active", true).eq("publication_status", "published").maybeSingle();
  if (designResult.error || !designResult.data ||
      !Array.isArray(designResult.data.supported_contexts) ||
      !designResult.data.supported_contexts.includes(String(contextType))) {
    throw new ValidationError("The selected Rewario card design is not approved for this gift type.");
  }
  const selectedDesign = designResult.data;
  let corporateLogoDataUri: string | null = null;
  let corporateName: string | null = null;
  if (campaignId) {
    const campaignResult = await service.from("corporate_gifting_campaigns")
      .select("id,campaign_status,gifting_service,campaign_settings")
      .eq("id", campaignId).maybeSingle();
    if (campaignResult.error || !campaignResult.data ||
        !["approved","budget_reserved","ready","processing"].includes(campaignResult.data.campaign_status)) {
      throw new ValidationError("This corporate campaign is not approved for card production.");
    }
    const campaign = campaignResult.data as any;
    if (campaign.gifting_service !== "mixed" &&
        !((contextType === "digital_gift" && campaign.gifting_service === "digital_gifts") ||
          (contextType === "physical_surprise" && campaign.gifting_service === "physical_surprises"))) {
      throw new ValidationError("The card type does not match the corporate campaign.");
    }
    const settings = (campaign.campaign_settings ?? {}) as Record<string, any>;
    const campaignDesign = settings.card_designs?.[contextType === "digital_gift" ? "digital" : "physical"];
    if (!campaignDesign || campaignDesign.id !== designId) {
      throw new ValidationError("The card design does not match the approved corporate campaign.");
    }
    const branding = settings.corporate_card_branding;
    if (branding?.enabled === true && branding.brand_profile_snapshot) {
      const brand = branding.brand_profile_snapshot as Record<string, unknown>;
      corporateName = typeof brand.approved_sender_name === "string" ? brand.approved_sender_name : null;
      const bucket = typeof brand.logo_storage_bucket === "string" ? brand.logo_storage_bucket : "";
      const storagePath = typeof brand.logo_storage_path === "string" ? brand.logo_storage_path : "";
      if (bucket && storagePath) {
        const download = await service.storage.from(bucket).download(storagePath);
        if (download.error || !download.data) throw new ValidationError("The approved company logo could not be loaded for this card.");
        const blob = download.data;
        const mime = blob.type.toLowerCase();
        if (!["image/png","image/jpeg","image/webp"].includes(mime) || blob.size < 1 || blob.size > 2_000_000) {
          throw new ValidationError("The approved company logo is not a supported image.");
        }
        const bytes = new Uint8Array(await blob.arrayBuffer());
        let binary = "";
        for (let offset = 0; offset < bytes.length; offset += 0x8000) {
          binary += String.fromCharCode(...bytes.subarray(offset, Math.min(offset + 0x8000, bytes.length)));
        }
        corporateLogoDataUri = "data:" + mime + ";base64," + btoa(binary);
      }
    }
  }
  if (side !== "front" && side !== "inside" && side !== "back") {
    throw new ValidationError("Choose a valid card side.", [{ path: "side", message: "Use front, inside or back." }]);
  }

  const optionalText = (key: string, max: number): string | null => {
    const value = body[key];
    if (value === undefined || value === null || value === "") return null;
    if (typeof value !== "string" || value.length > max) {
      throw new ValidationError("Card content is invalid.", [{ path: key, message: "This field exceeds the card content limit." }]);
    }
    return value;
  };

  let portraitDataUri: string | null = null;
  let portraitStyle: "framed" | "circle" | "editorial" = "framed";
  const mediaId = body.media_id;
  if (mediaId !== undefined && mediaId !== null && mediaId !== "") {
    if (typeof mediaId !== "string" || !UUID.test(mediaId) ||
        typeof body.context_id !== "string" || !UUID.test(body.context_id) ||
        (body.context_type !== "digital_gift" && body.context_type !== "physical_surprise") ||
        typeof body.access_purpose !== "string" ||
        !["digital_card_preview", "digital_card_render", "physical_card_preview", "physical_print_proof"].includes(body.access_purpose)) {
      throw new ValidationError("Portrait context is invalid.", [{ path: "media_id", message: "A portrait requires a valid media, gift/order and access-purpose reference." }]);
    }
    const accessSecret = Deno.env.get("RECIPIENT_PORTRAIT_RENDERER_SECRET")?.trim() ?? "";
    if (accessSecret.length < 32) throw new Error("Portrait rendering access is not configured.");
    const portrait = await fetchApprovedPortrait({
      mediaId,
      contextType: body.context_type,
      contextId: body.context_id,
      purpose: body.access_purpose,
      accessSecret,
    });
    portraitDataUri = portrait.dataUri;
    portraitStyle = portrait.presentationStyle;
  }

  const publicOrigin = Deno.env.get("REWARIO_PUBLIC_ORIGIN")?.trim() ?? "";
  if (!publicOrigin) throw new Error("The public card artwork origin is not configured.");
  const artworkOrigin = new URL(publicOrigin);
  if (artworkOrigin.protocol !== "https:" || artworkOrigin.username || artworkOrigin.password || artworkOrigin.pathname !== "/" || artworkOrigin.search || artworkOrigin.hash) {
    throw new Error("The public card artwork origin is invalid.");
  }
  const artworkDataUri = await fetchBrandArtwork(artworkOrigin.origin, side as SignatureCardSide);
  const svg = composeSignatureCardSvg({
    side: side as SignatureCardSide,
    message: optionalText("message", 5000),
    senderDisplayName: optionalText("sender_display_name", 120),
    recipientDisplayName: optionalText("recipient_display_name", 120),
    giftValueLabel: optionalText("gift_value_label", 80),
    remainingValueLabel: optionalText("remaining_value_label", 80),
    portraitDataUri,
    portraitStyle,
    artworkDataUri,
    designName: selectedDesign.design_name,
    theme: { ...(selectedDesign.theme_config ?? {}), ...(selectedDesign.decoration_config ?? {}) },
    corporateLogoDataUri,
    corporateName,
  });
  return new Response(svg, {
    status: 200,
    headers: {
      "Content-Type": "image/svg+xml; charset=utf-8",
      "Cache-Control": "no-store, private, max-age=0",
      "Content-Security-Policy": "default-src 'none'; img-src data:; style-src 'none'; sandbox",
      "Content-Disposition": 'inline; filename="rewario-signature-card.svg"',
      "X-Request-ID": context.requestId,
      "X-Content-Type-Options": "nosniff",
    },
  });
}, { functionName: "render-signature-card", allowedMethods: ["POST"] });

Deno.serve(handler);

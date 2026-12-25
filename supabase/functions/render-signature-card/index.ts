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
    "gift_value_label", "remaining_value_label", "design_id",
  ]);
  if (!body || Object.keys(body).some((key) => !allowed.has(key))) {
    throw new ValidationError("The card render request is invalid.", [
      { path: "request", message: "Only the supported card-render fields are accepted." },
    ]);
  }
  const side = body.side;
  const designId = body.design_id;
  const contextType = body.context_type;
  if (typeof designId !== "string" || !UUID.test(designId) ||
      !["digital_gift","physical_surprise","corporate_gift"].includes(String(contextType))) {
    throw new ValidationError("A published Rewario card design and valid gift context are required.");
  }
  const service = createSupabaseServiceRoleClient();
  const designResult = await service.from("gift_card_designs")
    .select("id,design_code,design_name,theme_config,decoration_config,supported_contexts")
    .eq("id", designId).eq("is_active", true).eq("publication_status", "published").maybeSingle();
  if (designResult.error || !designResult.data ||
      !Array.isArray(designResult.data.supported_contexts) ||
      !designResult.data.supported_contexts.includes(contextType)) {
    throw new ValidationError("The selected Rewario card design is not approved for this gift type.");
  }
  const selectedDesign = designResult.data;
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

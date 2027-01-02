import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { getSupabaseEnvironment } from "../_shared/supabase.ts";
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
    "message", "dedication", "sender_display_name", "recipient_display_name",
    "gift_value_label", "remaining_value_label", "gift_code", "card_design",
  ]);
  if (!body || Object.keys(body).some((key) => !allowed.has(key))) {
    throw new ValidationError("The card render request is invalid.", [
      { path: "request", message: "Only the supported card-render fields are accepted." },
    ]);
  }
  const side = body.side;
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


  let cardDesign: import("../_shared/signature-card-compositor.ts").SignatureCardDesign | null = null;
  if (body.card_design !== undefined && body.card_design !== null) {
    const d = body.card_design as Record<string, unknown>;
    const allowedDesignKeys = ["theme","palette","elements","heart_placement","flower_placement","heart_count","rose_count","rose_scale"];
    if (!d || typeof d !== "object" || Array.isArray(d) || Object.keys(d).some((key) => !allowedDesignKeys.includes(key))) {
      throw new ValidationError("The card design is invalid.", [{ path: "card_design", message: "Only approved design choices are accepted." }]);
    }
    const themes = ["romantic","birthday","corporate","celebration","minimal","elegant"] as const;
    const palettes = ["champagne","burgundy","emerald","blush","ivory","midnight","crimson","lavender","ocean","onyx","sage"] as const;
    const elements = ["rose","tulip","sunflower","lily","heart","ribbon","petals","stars","confetti","leaves","butterfly","balloons","cake","giftbox","crown","doves","music","geometric","clouds","moon","mountains"] as const;
    if (typeof d.theme !== "string" || !themes.includes(d.theme as typeof themes[number]) ||
        typeof d.palette !== "string" || !palettes.includes(d.palette as typeof palettes[number]) ||
        !Array.isArray(d.elements) || d.elements.length > 10 ||
        d.elements.some((v) => typeof v !== "string" || !elements.includes(v as typeof elements[number])) ||
        typeof d.heart_placement !== "string" || !["balanced","upper-left","upper-right","center"].includes(d.heart_placement) ||
        (d.flower_placement !== undefined && (typeof d.flower_placement !== "string" || !["balanced","top","bottom","upper-left","upper-right","lower-left","lower-right"].includes(d.flower_placement))) ||
        !Number.isInteger(d.heart_count) || (d.heart_count as number) < 0 || (d.heart_count as number) > 8 ||
        !Number.isInteger(d.rose_count) || (d.rose_count as number) < 0 || (d.rose_count as number) > 8 ||
        typeof d.rose_scale !== "number" || !Number.isFinite(d.rose_scale) || d.rose_scale < .65 || d.rose_scale > 1.8) {
      throw new ValidationError("The card design is invalid.", [{ path: "card_design", message: "Choose a supported theme, palette and decorative layout." }]);
    }
    cardDesign = {
      theme: d.theme as typeof themes[number], palette: d.palette as typeof palettes[number],
      elements: [...new Set(d.elements)] as typeof elements[number][],
      heartPlacement: d.heart_placement as "balanced" | "upper-left" | "upper-right" | "center",
      flowerPlacement: (d.flower_placement ?? "balanced") as "balanced" | "top" | "bottom" | "upper-left" | "upper-right" | "lower-left" | "lower-right",
      heartCount: d.heart_count as number, roseCount: d.rose_count as number, roseScale: d.rose_scale,
    };
  }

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
    message: optionalText("message", 800),
    dedication: optionalText("dedication", 240),
    senderDisplayName: optionalText("sender_display_name", 120),
    recipientDisplayName: optionalText("recipient_display_name", 120),
    giftValueLabel: optionalText("gift_value_label", 80),
    giftCode: optionalText("gift_code", 32),
    remainingValueLabel: optionalText("remaining_value_label", 80),
    portraitDataUri,
    portraitStyle,
    artworkDataUri,
    cardDesign,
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

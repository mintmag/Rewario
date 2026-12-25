# Stage 9.5.226 — Trusted Signature Card Rendering Endpoint

## Implemented

- Added `render-signature-card`, a server-side rendering endpoint protected by a dedicated high-entropy `REWARIO_CARD_RENDERER_SECRET`.
- Accepts only a narrow allow-list of card fields and the supported front/inside/back sides.
- Loads the matching Rewario signature artwork from the configured `REWARIO_PUBLIC_ORIGIN`, with redirects disabled, a strict size limit, SVG content-type checks and rejection of script/foreign-object/event-handler/DOCTYPE content.
- Embeds the selected artwork into the returned SVG as a bounded data URI. The back-card's nested Rewario logo SVG is also fetched from the same trusted origin, validated and inlined. This keeps the resulting card self-contained and avoids browser dependence on external SVG subresources.
- Composes the same 600 × 840 (5:7) portrait card with bounded sender/recipient details, message, gift labels and optional portrait.
- When a portrait is requested, the renderer calls the separate audited `issue-recipient-portrait-render-access` endpoint using a distinct `RECIPIENT_PORTRAIT_RENDERER_SECRET`. It downloads only the short-lived signed URL returned for that authorised request, disables redirects, verifies RIFF/WEBP signatures and enforces a 4 MB byte limit.
- The renderer never accepts a portrait URL or storage path from the caller. It never sends signed portrait URLs to the browser.
- Returns SVG with no-store/private cache headers, nosniff and a restrictive CSP allowing only embedded image data.

## Required server configuration

Configure these secrets only in the trusted server/Edge Function environment:

- `REWARIO_CARD_RENDERER_SECRET` — high-entropy credential required by this endpoint.
- `RECIPIENT_PORTRAIT_RENDERER_SECRET` — separate high-entropy credential already used by the portrait-access gate.
- `REWARIO_PUBLIC_ORIGIN` — the clean HTTPS origin serving the approved Rewario card SVG assets.

The function also requires the standard Supabase URL and service-role configuration to call the audited portrait access endpoint. Never put any of these secrets in browser code, GitHub source files or customer-visible responses.

## Recipient reveal acceptance requirement

This endpoint generates card content only. It must not be used to skip the recipient reveal. The recipient must still see the sealed envelope, seal release, flap opening, actual card rising from inside the envelope pocket, and the same card transition into the readable full-size presentation. Stage 9.5.224 remains the visual acceptance baseline.

## Boundaries

- Code only: the Edge Function is not deployed and secrets are not configured.
- No live Supabase migration or storage-policy change was made.
- This produces a self-contained SVG, not a final print PDF. Print trim/bleed conversion, proof revision/approval, immutable proof storage and print dispatch remain subsequent stages.
- Deno regression tests were added but have not yet been confirmed as executed.

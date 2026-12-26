# Stage 9.5.237 — Zero-Cost Card Studio Foundation

## Scope
Introduce a browser-side, prompt-driven card design foundation without a paid AI API, external automation subscription, database migration or provider secret.

## Implemented
- Deterministic natural-language instruction parsing for common design intents, themes, colours and decorative elements.
- Iterative edits using previous design state (enlarge roses, move hearts, remove a ribbon).
- Safe SVG composition with bounded and XML-escaped sender, recipient and message copy.
- Mobile-responsive Card Studio page with live preview and SVG export.
- Reuses the existing Rewario ribbon-R logo asset.
- Local browser rendering only. Experimenting does not create a gift, charge a customer, upload content or alter gift value/redemption data.
- Deno regression tests for prompt parsing, iterative redesign, safe copy and SVG output.

## Capability boundary
This is a deterministic design assistant, not a general-purpose generative AI model. It interprets supported instructions and composes vector arrangements from the built-in design vocabulary. Arbitrary photorealistic image generation and unrestricted visual reasoning require a separately hosted model or suitable local model and compute.

## Not activated
- No production Supabase migration.
- No Edge Function deployment or AI provider configuration.
- No external image API.
- No automatic association with a paid gift or production print job.
- No changes to gift payment, value, redemption or recipient-reveal flows.

## Acceptance
Run the focused Deno test at tests/customer/card-studio-regression.test.ts and the repository's full CI/clean-stack checks before merge or production use.

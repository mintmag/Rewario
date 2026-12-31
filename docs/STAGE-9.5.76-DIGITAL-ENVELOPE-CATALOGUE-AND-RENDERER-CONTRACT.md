# Stage 9.5.76 — Digital Envelope Catalogue and Renderer Contract

**Status:** Specification and dependency contract  
**Branch:** `fix/stage-9-5-22-shared-compatibility`  
**Scope:** Rewario Gifts digital envelope only. The inner digital gift card remains a separate selectable design. Rewario Surprises physical envelopes and packaging remain separate bounded contexts.

## 1. Stage objective

Define a dedicated, independently versioned digital-envelope catalogue and a safe renderer contract before modifying the live gift-creation API or database schema. The envelope is a first-class part of the digital gifting experience: it has an exterior, flap, seal and inner-card presentation, and a recipient-facing opening sequence.

This stage is deliberately a contract/specification stage. It does not claim that a catalogue, interactive preview, animation, or customer journey is already implemented.

## 2. Findings from the current repository

The existing `009_gift_design_system.sql` migration establishes:

- `gift_design_categories` and `gift_card_designs` as the reusable design and occasion catalogue;
- structured layout, theme, typography and decoration configuration;
- `gift_design_assets` with generic asset roles;
- personalisation rules;
- `digital_gifts.design_id`, `design_version`, `design_snapshot` and `personalisation_snapshot`.

That is useful infrastructure, but it does not establish a distinct digital-envelope catalogue or a complete envelope renderer contract. The generic asset roles do not explicitly distinguish envelope exterior, flap, seal and inner-card window/layer. The current sender gift form and `create-gift` parser accept no envelope-design or inner-card-design selection. The current reveal stylesheet does not implement the required layered opening sequence.

**Decision:** do not overload the existing `gift_card_designs` table by treating an inner card as an envelope. The envelope and inner card must be separately addressable, independently publishable, independently versioned, and independently snapshotted. A future schema change must make that separation explicit and retain compatibility with the existing gift-card design catalogue.

## 3. Catalogue contract

The implementation design must support these logical records (physical SQL table names are to be settled in the generated migration after checking naming conventions and existing constraints):

### Digital envelope design

Required attributes:

- stable UUID and unique, human-readable design code;
- display name, description, occasion/category and display order;
- publication lifecycle: draft, published, archived;
- active flag and optional availability window;
- positive design version;
- supported context explicitly limited to digital Rewario Gifts for this catalogue;
- structured renderer configuration, not executable HTML, CSS or JavaScript;
- preview asset metadata and a collection of separately role-labelled assets;
- optional premium classification only when a trusted pricing rule exists; no client-supplied price;
- creation/update actor and timestamps for admin audit.

### Required asset roles

The asset model must distinguish at minimum:

1. `envelope_exterior` — closed envelope body/artwork;
2. `envelope_flap` — flap layer/artwork;
3. `envelope_seal` — decorative seal layer (must not be confused with the plain Rewario signature seal asset);
4. `envelope_interior` — optional inside-lining artwork;
5. `envelope_preview` — catalogue thumbnail/preview;
6. `envelope_texture` — optional texture/background;
7. `envelope_decoration` — optional decorative layer.

The selected inner gift card is not an envelope asset. It is loaded from the separate published gift-card catalogue and rendered as its own design.

Assets are referenced by private storage bucket and object path, never by permanent public or signed URLs stored as catalogue identity. Validate MIME type, dimensions, byte limits and safe path ownership. Do not permit arbitrary remote URLs or executable markup.

### Renderer configuration

Use a versioned, schema-validated JSON object. It may express:

- canvas/aspect ratio and responsive sizing rules;
- layer order and bounded transform/position values;
- safe colour/theme tokens;
- flap hinge/transform origin;
- seal placement;
- inner-card initial position and emergence path;
- animation duration/easing tokens from a fixed allow-list;
- accessible label/invitation text keys;
- fallback poster/closed-envelope state.

It must not accept arbitrary script, event handlers, CSS text, external HTML, untrusted SVG, or user-controlled executable expressions. Unknown configuration keys and unsupported renderer versions fail closed.

## 4. Sender selection and immutable snapshot

The authenticated sender journey must provide two separate catalogue selections:

- **Digital envelope** — how the gift is presented while closed and opened.
- **Inner gift card** — the card artwork/layout shown after the envelope opens.

The sender can preview the actual composition before checkout. Preview must use the selected published versions and current personalisation inputs. It must not reveal protected gift data or generate/send reveal credentials.

On gift draft creation, the server must validate that both selected designs are published, active, available for the current time and compatible with the digital Gifts context. It must create immutable snapshots containing:

- selected design UUID and version;
- safe structured renderer/design configuration;
- exact asset identifiers and storage object paths/version identifiers;
- selected personalisation values after server validation;
- snapshot schema version and capture timestamp.

The snapshot, not the mutable catalogue row, is the source for rendering an already-created gift. Later catalogue edits or archival must not silently alter an existing gift.

The existing `digital_gifts.design_id` is the legacy inner-card selection link. The implementation must preserve existing records and explicitly map the new inner-card selection into the established gift-card snapshot fields. A separate envelope reference/snapshot is required. Do not repurpose `design_id` to mean envelope.

No premium amount may be accepted from the browser. If premium designs are later enabled, server-side trusted pricing must resolve the charge and persist it in the checkout quote/snapshot.

## 5. Recipient reveal and opening sequence

The reveal flow must preserve the existing security boundary:

1. Recipient invitation page contains only a non-secret gift reference.
2. Recipient submits the reveal PIN through the protected server endpoint.
3. Server verifies the reveal PIN and returns only the authorised reveal payload.
4. Only after successful verification may the client load/render the envelope and inner card snapshots.
5. Recipient activates the envelope opening interaction.
6. Flap opens, seal transition is presented, inner card emerges, and the view transitions to the inner card/message/value.
7. Redemption remains a separate action protected by the distinct redemption secret.

The reveal PIN and redemption secret must never appear in HTML source, preloaded state, catalogue metadata, image URLs, QR data, notification links, analytics, logs or ordinary browser storage. The animation is not an authorisation mechanism; it begins only after server-side reveal authorisation.

### Accessibility and resilience

- Honour `prefers-reduced-motion`; in reduced-motion mode, show a direct, clear transition to the revealed card without motion-dependent information.
- Provide keyboard-operable open/reveal controls and visible focus states.
- Announce state changes to assistive technology without repeatedly reading decorative animation frames.
- Avoid flashing, excessive motion and small touch targets.
- Keep the complete composition responsive on narrow Android screens and desktop.
- If an optional decorative asset fails, render a safe fallback; if a required asset or snapshot is invalid, show a controlled unavailable state rather than loading arbitrary content.

## 6. Brand and asset separation

Do not substitute any of these asset families for another:

- primary integrated champagne-gold ribbon-R logo and wordmark;
- plain app icon (no R/ribbon);
- plain Rewario signature envelope seal (no R/ribbon);
- digital envelope artwork and animation layers;
- inner digital gift-card artwork;
- physical greeting-card artwork;
- physical envelope/presentation artwork;
- outer physical packaging.

The decorative seal shown in a digital envelope design may be an occasion-specific design asset. It is not permission to alter the plain signature envelope-seal brand asset.

## 7. API and validation requirements for the implementation stage

The future gift-draft contract should accept only explicit design identifiers and allow-listed personalisation fields, for example conceptually:

- `envelope_design_id`;
- `card_design_id`;
- validated personalisation object(s).

The exact public request shape must be reconciled with current frontend/service conventions before implementation. The server must ignore no unknown keys silently: reject them through the existing strict allow-list validation pattern. It must never accept client-provided design versions, renderer snapshots, asset paths, prices, ownership IDs or publication status as authoritative.

The Edge Function must load authoritative catalogue rows, validate availability/context, construct snapshots itself, and insert them atomically with the gift draft. Existing idempotency and recovery behavior must remain intact. Tests must cover replay, ownership, unavailable/archived designs, wrong-context designs, asset role validation, snapshot immutability and malformed configuration.

## 8. Required tests and acceptance criteria

The implementation is not complete until all of the following are verified:

- envelope and inner-card catalogues are independent;
- only published/active/available designs are selectable;
- digital envelope catalogue cannot leak into physical Surprises by default;
- required envelope asset roles are present and valid;
- unsafe URLs, MIME types, paths, renderer keys and executable content are rejected;
- the sender can select and preview both designs independently;
- draft creation persists server-generated immutable snapshots for both selections;
- retry/idempotency does not duplicate or mutate the gift;
- an unauthorised recipient cannot fetch either snapshot;
- failed PIN verification returns no card/message/value/design snapshot;
- successful PIN verification unlocks the envelope and card presentation;
- reveal PIN and redemption secret remain separate and are never exposed in client storage or URLs;
- reduced-motion, keyboard and screen-reader paths work;
- missing optional artwork has a safe fallback;
- existing gifts without an envelope selection remain readable through a deliberate backward-compatibility path.

## 9. Dependencies and implementation order

1. Confirm current Supabase changelog and relevant database/storage/RLS documentation.
2. Generate the migration using the installed Supabase CLI command `supabase migration new <descriptive-name>`; do not hand-invent a migration filename.
3. Implement schema, indexes, RLS, grants and catalogue publication access with least privilege.
4. Add catalogue read service and strict server-side snapshot resolver.
5. Extend `create-gift` parser and Edge Function atomically, preserving current authentication, idempotency, rate limiting, audit and payment boundaries.
6. Add sender envelope/card selectors and a live composition preview.
7. Add post-PIN recipient envelope opening renderer and reduced-motion/accessibility behavior.
8. Add unit, integration, security and regression tests; run CI against the resulting branch head.

## 10. Explicit non-actions in this stage

- No migration was generated or applied.
- No connected Supabase database was modified.
- No Edge Function was deployed.
- No payment, notification or storage provider was activated.
- No production secrets, webhooks or jobs were configured.
- No customer was contacted.
- No physical Surprises envelope, card, print, packaging or delivery workflow is implemented by this digital-envelope contract.

## 11. Current stage result

**Specified:** distinct digital envelope catalogue boundary, required asset roles, renderer configuration constraints, sender selection/snapshot requirements, reveal sequence, accessibility and security acceptance criteria.

**Implemented in this stage:** pure server-side contract validation in `supabase/functions/_shared/gift-envelope.ts` for bounded renderer configuration, reduced-motion fallback, allowed asset roles, safe storage-path/MIME checks, required active envelope layers, and published/active/versioned Gifts-only design eligibility. The helper also builds a validated immutable-at-capture envelope snapshot containing the design version, safe renderer configuration, private storage object references and allow-listed envelope personalisation. Regression tests are in `supabase/functions/_shared/gift-envelope.test.ts` and are included in the shared test workflow.

**Not yet implemented:** database catalogue, migration, catalogue API, sender selection UI, live composition preview, draft snapshot integration, recipient animation and end-to-end reveal integration. CI execution for the new tests must be checked against the resulting branch head; a configured workflow is not itself proof of a passing run. These remain the next code implementation work and must not be marked complete based on the contract/helper alone.

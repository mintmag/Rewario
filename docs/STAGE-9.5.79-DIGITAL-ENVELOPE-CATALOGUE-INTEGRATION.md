# Stage 9.5.79 — Digital Envelope Catalogue Query and Snapshot Integration Contract

**Status:** Server-side adapter implemented; database migration and Edge Function integration pending  
**Depends on:** Stage 9.5.76 digital envelope renderer contract  
**Scope:** Digital Rewario Gifts only  
**Security:** No production schema changes or storage access configuration applied

## 1. Separation from the existing inner-card catalogue

The existing `gift_card_designs` and `gift_design_assets` tables remain the inner gift-card catalogue. They are not reused for envelope exterior/flap/seal artwork.

The digital envelope catalogue is a separate model:

- `public.digital_envelope_designs`
- `public.digital_envelope_design_assets`

Physical Rewario Surprises envelopes, physical card print artwork, seals and packaging remain separate catalogues and fulfilment assets.

## 2. Proposed digital envelope design record

The migration generator must create the migration file when the CLI workspace is available. The migration design is expected to include:

| Field | Purpose |
|---|---|
| `id` | UUID primary key |
| `category_id` | Optional reference to the shared design category catalogue |
| `design_code` | Unique stable lowercase code |
| `design_name` | Admin-managed display name |
| `design_description` | Optional public-safe description |
| `supported_contexts` | Must contain only `digital_gift` |
| `design_version` | Positive integer, incremented on published visual revisions |
| `renderer_config` | Strict versioned JSON renderer contract |
| `preview_bucket`, `preview_storage_path` | Private preview object identity, not a public URL |
| `publication_status` | draft / published / archived |
| `is_active` | Operational availability switch |
| `available_from`, `available_until` | Optional availability window |
| `display_order`, `is_featured` | Catalogue presentation |
| `created_by`, `updated_by`, timestamps | Administration audit metadata |

The table must reject invalid publication states, empty/invalid code, non-positive versions, unsupported contexts, non-object renderer configuration and invalid availability windows.

## 3. Proposed envelope asset records

Each asset belongs to one envelope design and has:

- UUID and envelope design foreign key.
- Asset role: `envelope_exterior`, `envelope_flap`, `envelope_seal`, `envelope_interior`, `envelope_preview`, `envelope_texture`, or `envelope_decoration`.
- Asset name, private storage bucket and object path.
- MIME type restricted to PNG, JPEG or WebP.
- Optional byte size and pixel dimensions.
- Display order, required flag, active flag and timestamps.

At publication, the catalogue validation must require active exterior, flap, seal and preview roles. The server-side TypeScript validator independently enforces these roles and rejects traversal paths, remote URLs, unsupported MIME types, duplicate role/object identities and executable SVG/HTML.

## 4. Private storage and asset delivery

- Use a dedicated private bucket for digital envelope design assets; never assume the existing card-design bucket is private or interchangeable.
- Customers must not receive direct list/read access to the design bucket through broad Storage policies.
- The authenticated Edge Function reads trusted catalogue rows with the server-side service client after verifying the sender's Rewario Auth identity.
- For sender preview, the server may mint short-lived signed URLs only for active, published assets belonging to the selected design. Signed URL expiration must be explicit and bounded.
- Do not store signed URLs in catalogue rows, gift snapshots, HTML metadata, analytics or permanent client storage. Snapshot bucket/object identity, then mint access URLs at the authorised presentation boundary.
- Service-role credentials remain server-only. Do not add a public Storage policy to simplify preview rendering.

## 5. Gift snapshot integration

Extend `public.digital_gifts` with a separate envelope reference and snapshot family, without changing the existing inner-card fields:

- `digital_envelope_design_id` (nullable FK to the envelope catalogue, delete restricted).
- `digital_envelope_design_version` (nullable positive integer).
- `digital_envelope_snapshot` (JSON object, default empty for legacy gifts).
- `digital_envelope_personalisation_snapshot` (JSON object, default empty).
- `digital_envelope_selected_at` (nullable timestamp).

The existing `design_id`, `design_version`, `design_snapshot` and `personalisation_snapshot` continue to represent the inner gift card only. Never overload or reinterpret them as envelope fields.

For a new gift draft, the server must resolve both selected design IDs from trusted catalogues, verify both are published/active/available and each is permitted for `digital_gift`, validate their independent personalisation rules, and persist both snapshots with the gift draft in one atomic database operation. If a sender omits an optional envelope selection, use a configured safe default only if one exists; otherwise reject the missing required selection with a clear validation error. Do not silently choose an arbitrary design.

Legacy gifts retain empty envelope snapshots and continue to reveal using the existing supported fallback renderer; never reconstruct old gift appearance from a mutable catalogue row.

## 6. Public catalogue and sender preview contract

A future authenticated catalogue Edge Function may return only:

- design ID/code/name/version;
- category and safe display metadata;
- approved renderer capability summary;
- short-lived signed preview asset URLs with expiry metadata.

It must not return service-role data, internal audit metadata, storage credentials, unrestricted object listings, unpublished designs or unsupported contexts.

The future `create-gift` Edge Function accepts an optional envelope design ID and independent inner-card design ID. The browser cannot submit a trusted snapshot, version, price, publication state, asset path or gift owner. All are resolved server-side. Idempotency must bind both selected IDs and personalisation into the same request fingerprint. Replays return the original gift and original snapshots.

## 7. RLS, grants and administrative controls

- Enable RLS on both new public-schema catalogue tables.
- Revoke broad default grants from `PUBLIC`, `anon` and `authenticated`; explicitly grant only the minimum needed.
- Prefer catalogue reads through the authenticated Edge Function. If a future public catalogue endpoint is required, expose only a safe view/RPC with explicit grants and row filters, and test it independently.
- `service_role` access is server-only and does not replace application-level admin permission checks.
- Catalogue mutations require existing scoped admin permission checks, audit records, publication lifecycle validation and actor attribution.
- Do not create broad `TO authenticated USING (true)` write policies.
- Add SQL regression tests for allowed and denied `SELECT`, `INSERT`, `UPDATE`, and `DELETE` for `anon` and `authenticated`; run `supabase test db` and advisors before migration review.

## 8. Atomicity and reveal security

The sender's create-gift request must not accept client-authored snapshots or secret material. Resolve catalogue state and persist the two independent snapshots in one transaction/RPC or equivalent atomic server operation.

Recipient reveal remains a separate public guest-capable flow. The reveal PIN must be verified server-side before the envelope snapshot, message, inner card or gift value is returned. Redemption secret verification remains separate. Do not put reveal or redemption credentials in asset URLs, image metadata, browser storage, page source, logs, analytics or QR codes.

## 9. Implemented in this stage

- Added `digital-envelope-catalogue.ts`, a server-side adapter from the proposed snake_case Supabase row shape into the existing strict envelope renderer and immutable-at-capture snapshot contract.
- The adapter fails closed for malformed rows, missing assets, invalid timestamps, draft/inactive designs, invalid versions, non-digital contexts and invalid renderer configuration.
- Added regression tests for valid selection, cross-service rejection, missing renderer/asset data and invalid version/availability.
- Added the new test to the shared Deno CI suite.

The adapter does not query Supabase, mint signed URLs, authorise a user, write gift records or claim that the proposed tables exist.

## 10. Environment blocker and next steps

The connected Supabase REWARIO project was rechecked read-only: it still has no recorded migrations and no tables in the inspected `public` and `private` schemas. No database changes were made.

The current execution workspace has no Supabase CLI and cannot install/clone tools because outbound network/DNS is unavailable. Supabase's migration workflow requires generating the migration with `supabase migration new <name>`; the migration filename must not be fabricated. Therefore the schema SQL has not been written under a guessed timestamp or applied remotely.

Next steps when the repository is available in a CLI-enabled workspace:

1. Run `supabase --version` and inspect the installed CLI command help.
2. Run `supabase migration new create_digital_envelope_catalogue` to generate the migration filename.
3. Add the two catalogue tables, private bucket definition, safe grants/RLS, indexes, audit constraints and separate digital gift snapshot columns.
4. Add pgTAP RLS allow/deny tests and local migration reset/test.
5. Run advisors, review the migration and integration code, then commit for review.
6. Keep the connected remote project unchanged until a separate explicit production-migration approval.

## 11. Acceptance state

- Renderer contract: implemented and regression-tested.
- Catalogue row adapter: implemented; CI pending at time of writing.
- Database schema: specified, not generated/applied.
- Catalogue Edge Function: pending.
- Signed preview delivery: pending.
- Sender envelope/card selectors and live composition preview: pending.
- Atomic dual snapshot persistence: pending.
- Recipient PIN-authorised opening animation: pending.
- Production Supabase changes: none.

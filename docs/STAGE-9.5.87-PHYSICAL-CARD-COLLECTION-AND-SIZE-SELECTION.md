# Stage 9.5.87 — Rewario Physical Card Collection and Size Selection Contract

## Objective
Translate the approved physical-card concept into a buildable catalogue and sender-selection contract. Rewario Surprises physical cards must carry the same Rewario gift-card brand identity as Rewario Gifts while remaining physical print products with their own production specifications.

## Binding product decisions
1. The physical card collection uses the approved Rewario identity: integrated champagne-gold ribbon-R logo with emerald detail, deep wine-red/champagne-gold/ivory visual system and the matching ribbon-R signature seal where appropriate. It is not a separate greeting-card brand.
2. The sender chooses from a curated, expandable collection of card designs. Initial design families include birthday, romantic/anniversary, appreciation, congratulations, wedding, inspirational/heartfelt, corporate and seasonal occasions.
3. A physical card may be ordered by itself. A physical product is optional and must not be required to complete a card-only order.
4. The sender chooses the physical card size. The product-facing size tiers are **Standard**, **Large**, **Giant** and **Mega-Giant**. These are catalogue labels, not hard-coded dimensions.
5. Each purchasable size must resolve to an explicit active print specification with actual width, height, orientation, bleed/safe-area requirements, sides, stock, finish, print method and production capability. Actual dimensions must be confirmed by Rewario's print operations before an option is published.
6. A card design and a print-size option are separate selections. A design may be unavailable at a particular size or finish; the catalogue must express compatibility rather than assume every combination is printable.
7. The customer sees a proportionally accurate preview and the selected size label/dimensions before checkout. The preview must not imply exact physical scale on every device.
8. Prices are resolved from trusted, active catalogue and pricing configuration in NGN kobo. No browser-supplied amount, fee, dimensions, print option snapshot or total is authoritative.
9. The order stores immutable design/version, personalisation and selected print-option snapshots. Later catalogue edits cannot change a paid or submitted order.
10. Physical envelope, seal, protective packaging and outer delivery packaging remain separate production choices. A digital envelope or its animation is never substituted for a physical envelope specification.

## Catalogue and data boundaries
- Reuse the existing gift-card design domain only where a design is explicitly published for the physical_surprises context; do not treat a digital-only design as printable.
- Keep physical card artwork distinct from digital envelope artwork, app icon, logo master and plain envelope seal.
- Use the existing Surprises print-option/print-specification domain as the source of purchasable size and production capabilities, after confirming its actual schema and constraints. Do not create a second size table that duplicates it.
- Keep packaging options in their existing domain and require compatibility with card_only orders.
- Catalogue publication must be admin-controlled, versioned and auditable. Draft, disabled, unavailable, expired or incompatible designs/options must not appear as purchasable selections.
- Design assets must be allow-listed storage objects and safe structured composition data. Customer input is text/personalisation only; never accept arbitrary HTML, CSS, SVG or executable rendering instructions.
- Keep supplier/print-provider relationships private. Customer-facing designs and options are Rewario catalogue entries.

## Sender journey
1. Enter Rewario Surprises and choose the physical-card-only route (or a separately enabled product-plus-card route in the future).
2. Browse card designs by occasion, theme and style.
3. Open a design preview and personalise permitted text fields.
4. Select Standard, Large, Giant or Mega-Giant from the sizes actually supported by that design and the destination's active production configuration.
5. Select compatible envelope/presentation and packaging options where available.
6. Review the final proof, size, production details, delivery destination, itemised fees and total.
7. Submit the order draft. Trusted server-side validation and quote resolution must occur before payment becomes available.
The customer must be able to change design, size or compatible presentation options before accepting a quote. A changed selection invalidates the previous quote and requires a new server-calculated quote.

## Production and operations requirements
- Store versioned front, inside, back and optional insert artwork roles as appropriate to the selected card format.
- Define trim dimensions, bleed, safe zones, fold/score positions, orientation, colour profile, resolution, stock weight, finish and print sides in the print specification, not in free-form customer input.
- Mega-Giant formats may require special print equipment, manual handling, reinforced packaging or special delivery pricing. They must remain unavailable until all required production and delivery capabilities are explicitly configured.
- Generate a production proof from the exact immutable order snapshot. Approval/revision events must be traceable.
- Quality control checks the printed card against the approved proof, selected dimensions, message, names and order reference before packaging.
- Oversized cards must use compatible envelopes/protective packaging and delivery options. Do not silently fold, trim, substitute or downgrade a selected size.
- If the selected format becomes unavailable before payment/production, stop and request a new customer choice; do not silently substitute.

## Security, pricing and reliability acceptance criteria
- Catalogue reads expose only published customer-safe design and print-option fields; never supplier costs, private supplier identities, internal notes or staff-only production data.
- Every selected design and option is re-read from trusted database records at order/quote time and checked for active status, service context, validity, compatibility and delivery coverage.
- Prices and totals use integer NGN kobo and server-side calculation. Missing configuration, ambiguous rules, expired options or unsupported fee calculations fail closed.
- Quote persistence, order snapshot update and idempotency must be atomic. A partial quote must not be payable.
- Existing order snapshots remain immutable after quote acceptance/payment; amendments use a controlled revision/change-order path.
- Tests cover invalid IDs, unpublished designs, wrong service context, incompatible size/design, unavailable or expired print options, unsupported destination/oversized delivery, tampered prices, stale quotes, duplicate requests and snapshot immutability.
- Accessibility: selectable cards and sizes have descriptive labels, keyboard support, sufficient contrast and responsive previews. Reduced-motion preferences are respected.

## Existing foundation and gaps
- surprise_orders already records a selected card_design_id, design version/snapshot and personalisation snapshot.
- Existing print/packaging and delivery option domains are documented in the prior pricing-source audit.
- The current card-only request parser accepts a card design reference but does not yet capture and validate the sender's print-size, print-option, physical-envelope and packaging selections.
- The current draft API creates an unpaid draft only; it does not resolve a print option, quote, payment, production job or delivery.
- The repository has not yet established verified physical print dimensions, active size availability, production capacity or commercial prices. Therefore this stage defines the contract and does not publish invented dimensions or prices.

## Next implementation sequence
1. Inspect the exact existing migrations for gift-card design contexts, print specifications/options, packaging compatibility and delivery constraints.
2. Implement a trusted physical-design catalogue projection and print-size option resolver using those existing tables; do not duplicate them.
3. Extend the card-only order contract and authenticated draft API to capture explicit design, print-size/option, physical-envelope and packaging selections, validate them server-side and save immutable snapshots.
4. Add admin catalogue management with versioning, publish/disable controls, compatibility checks and audit events.
5. Complete trusted destination/size-aware quote resolution, atomic quote persistence and quote acceptance before enabling payment.
6. Build the customer design gallery, size selector, responsive proof preview and final price summary from the trusted catalogue APIs.
7. Implement print job generation, proof approval, quality control, packaging and oversized delivery handling.

## Verification boundary
This stage records the approved product contract and implementation dependencies. It does not invent print dimensions or prices, publish catalogue entries, apply a hosted Supabase migration, deploy Edge Functions, activate payment, order printing equipment or start fulfilment.
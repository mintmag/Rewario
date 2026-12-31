# Stage 9.5.204 — Digital envelope selection and recipient reveal rendering

## Sender experience
- The Rewario Gifts sender form loads the authenticated, published digital-envelope catalogue.
- The sender can choose an approved envelope design or retain the Rewario Signature default.
- The sender preview uses short-lived signed preview assets and safe DOM rendering; database storage paths are never returned to the browser.
- The chosen design identifier is included in the gift draft request. The gift remains value-first: envelope choice never selects a redemption product or changes the recipient's freedom to choose.

## Server-side capture
- The gift draft parser accepts an optional envelope design UUID and rejects malformed identifiers.
- The create-gift endpoint rechecks that the design is published, active, available now and supports the digital-gift context.
- The trusted catalogue resolver validates the renderer configuration, approved asset roles and design personalisation.
- The immutable envelope snapshot is saved inside the existing `digital_gifts.design_snapshot` JSONB object. The separate `digital_gifts.design_id` foreign key continues to reference the inner gift-card design in `gift_card_designs`; it must not be reused for an envelope ID.
- Existing gifts without a selected catalogue design retain the Rewario Signature default.

## Recipient reveal
- The reveal endpoint reads the saved snapshot rather than reconstructing the design from a mutable catalogue.
- It validates the snapshot, allow-lists envelope asset roles and storage paths, and issues short-lived signed URLs.
- Public reveal responses contain signed URLs and renderer configuration only; private bucket/path values are never exposed.
- The recipient reveal page applies approved exterior, flap, interior, seal, texture and decoration assets to the animated envelope.
- The animation uses the saved aspect ratio, duration and easing. Reduced-motion preferences and direct-reveal fallback remain supported.
- The existing bookfold card still opens to reveal the sender's message and gift information after the envelope reveal.

## Schema dependency
Migration `111_digital_envelope_catalogue_foundation.sql` creates the missing catalogue tables and private storage bucket. It deliberately does not seed unapproved designs or fabricate artwork. Until real approved assets are uploaded and a design is published, the sender uses Rewario Signature.

## Verification and release boundary
- Gift draft parser tests cover optional envelope selection and invalid UUID rejection.
- Customer regression tests cover sender catalogue selection, immutable server snapshot, recipient asset signing and renderer application.
- The migration must be applied to the intended Supabase project before the optional catalogue can return designs.
- No payment integration or provider activation is included.

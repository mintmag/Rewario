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
- The immutable envelope snapshot is saved inside the existing `digital_gifts.design_snapshot` JSONB object. The schema already provides this snapshot field; no migration was added.
- Existing gifts without a selected design retain the signature default.

## Recipient reveal

- The reveal endpoint reads the saved snapshot rather than reconstructing the design from a mutable catalogue.
- It validates the snapshot, allow-lists envelope asset roles and storage paths, and issues short-lived signed URLs.
- Public reveal responses contain signed URLs and renderer configuration only; private bucket/path values are never exposed.
- The recipient reveal page applies approved exterior, flap, interior, seal, texture and decoration assets to the animated envelope.
- The animation uses the saved aspect ratio, duration and easing. Reduced-motion preferences and direct-reveal fallback remain supported.
- The existing bookfold card still opens to reveal the sender's message and gift information after the envelope reveal.

## Verification

- Gift draft parser tests cover optional envelope selection and invalid UUID rejection.
- Customer regression tests cover sender catalogue selection, immutable server snapshot, recipient asset signing and renderer application.
- Shared CI type-checks create-gift and reveal-gift and runs the new customer tests.
- No schema migration, payment integration, production deployment or hosted database change is required.

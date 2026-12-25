# Stage 9.5.200 — Signature landing reveal and physical card proof preview

## Homepage signature animation

The homepage hero now demonstrates the Rewario envelope-to-card sequence:
- The sealed burgundy envelope with the official Rewario ribbon-R seal is shown first; the card is fully concealed behind the envelope body.
- The seal releases and the envelope flap opens and folds behind the envelope body.
- Only after the flap clears, a folded card rises visibly out of the envelope.
- The card cover opens to reveal a sample inside message.
- The sequence loops gently as a brand demonstration; it does not access a real gift or disclose recipient data.
- Reduced-motion preferences disable the animation and retain a static visual.

## Physical Surprises sender preview

The card design section now uses one flat 600 × 840 (5:7) portrait card artwork with separate front / inside / back views:
- Front view displays the selected design name and Rewario visual identity.
- Inside view reflects the sender's current message and sender display name.
- Back view previews the Rewario brand signature.
- Preview side controls expose their selected state to assistive technology.
- Preview updates as the sender changes the message, sender display name or selected design.
- The UI explicitly identifies this as a live layout mockup, not the final print proof. The final proof must still be generated from the actual print-ready artwork and approved by the sender before production.

## Paper and finishing catalogue boundary

The existing customer-safe physical-card catalogue already exposes active, explicitly published Nigerian print options and their linked physical specifications. The UI must not invent paper availability, finishes or prices. A separate order-contract and trusted-pricing extension is still required before a sender can commit a specific paper stock/finish option to an order. Until that work is completed, the current order API continues to accept only the published design reference and does not accept arbitrary client-selected print costs or supplier details.

The intended commercial tiers are:
- Essential: smooth matte / uncoated stock.
- Signature: verified textured stock such as linen or laid finish.
- Prestige: verified foil, emboss/deboss or spot-UV options.
- Reserve: verified heavyweight or duplex stock.

These are catalogue concepts, not assertions that each option is currently stocked or production-ready in Nigeria. Every option must be backed by a real supplier sample, production readiness approval and server-calculated NGN price.

## Verification

- Homepage regression test checks the landing animation structure and reduced-motion support.
- Customer Surprises regression test checks front/inside/back controls, live message preview and the print-proof disclaimer.
- No supplier identities, wholesale costs or unapproved production claims are exposed to customers.

## Release boundary

No database migration, hosted Supabase change, provider activation, payment, printing, merge or production deployment is performed by this stage. The preview is a visual mockup only until a print-ready proof workflow is connected.

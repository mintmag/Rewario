# Stage 9.5.224 — Recipient signature card emergence

## Recipient reveal sequence

1. The recipient enters the gift reference and reveal PIN. The reveal PIN only authorizes the reveal session; the redemption secret remains a separate later step.
2. The sealed Rewario envelope appears with the canonical ribbon-R wax seal.
3. The wax seal releases and the envelope flap opens.
4. The actual 600 × 840 (5:7) portrait greeting card is layered inside the envelope, behind the front pocket and flap. It visibly rises from the pocket; there is no separate fake card slip.
5. After emergence, the same card element moves into the full-size reading scene. The sender identity, message, gift value and available value remain on that single card surface.
6. The recipient can read the message before proceeding to the separate redemption-secret flow.

## Interaction and accessibility

- The card is not displayed as a landscape spread or book-fold.
- The full-size card uses the same artwork and message content as the emerging card; no duplicate card is created.
- The envelope exit timing begins only after the card emergence animation has completed, with a timeout fallback if animation events are not delivered.
- Reduced-motion users bypass the motion sequence and receive the same complete readable card immediately.
- Voice/video message playback and redemption controls remain separate from the envelope animation.

## Verification boundary

Regression tests now assert that the real card is nested inside the envelope, layered behind the pocket, animated upward, and moved into the reading scene. Runtime visual QA and CI execution still need to be confirmed; this commit does not deploy the frontend or apply database migrations.

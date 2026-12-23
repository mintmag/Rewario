# Rewario landing reveal — visual quality and browser verification

## Corrected motion geometry

The landing hero's signature sequence is composed of separate envelope back, pocket, flap, seal, card body, card cover and interior-message layers. The raised card now travels to `translate3d(0,-130%,48px)`, providing a visible clearance above the envelope before its own cover rotates open. The raised card has z-index 7 so it clears the pocket and opened flap.

## Automated visual verification

The Playwright Chromium workflow checks the actual rendered page at desktop (1365×900) and mobile (390×844):

1. At the card-emergence checkpoint, the card's bounding box must clear the envelope by more than 12 CSS pixels.
2. The card must stack above the pocket/flap, the flap must be transformed open, and the seal must have released.
3. The card cover must still be closed during the emergence checkpoint.
4. At the card-opening checkpoint, the cover's Y-rotation must expose the separate interior message panel.
5. Neither viewport may have horizontal page overflow.
6. With reduced motion enabled, looping animation is disabled but the card remains outside the envelope and its message side is visible.

The workflow saves desktop/mobile screenshots at both animation checkpoints and a reduced-motion screenshot as downloadable CI artifacts. These tests are more than source-string checks: they inspect live Chromium bounding boxes, computed transforms, opacity, stacking order and viewport overflow.

## Gift Circle / Ajo scope

Gift Circle/Ajo remains deferred and unavailable. The historical migration is retained for schema-history compatibility; it is not an approved active launch feature. No new Gift Circle work is included in the Rewario roadmap.

# Rewario landing reveal — visual quality and browser verification

## Corrected motion geometry

The landing hero's signature sequence is composed of separate envelope back, pocket, flap, seal, card body, card cover and interior-message layers. In the closed state, the card is explicitly stacked behind the envelope body (z-index 0 behind z-index 1), so no card face, monogram or message can show through. The flap opens and moves behind the envelope body before the card changes to z-index 7 and rises to `translate3d(0,-130%,48px)`. Only after the card clears the envelope does its own cover rotate open. Reduced-motion users see the sealed envelope only.

## Automated visual verification

The Playwright Chromium workflow checks the actual rendered page at desktop (1365×900) and mobile (390×844):

1. In the initial closed state, the card must be behind the envelope body and flap, so only the sealed envelope is visible.
2. At the card-emergence checkpoint, the card's bounding box must clear the envelope by more than 12 CSS pixels.
3. The card must stack above the pocket/flap, the flap must be transformed open, and the seal must have released.
4. The card cover must still be closed during the emergence checkpoint.
5. At the card-opening checkpoint, the cover's Y-rotation must expose the separate interior message panel.
6. Neither viewport may have horizontal page overflow.
7. With reduced motion enabled, looping animation is disabled and the closed envelope remains visually sealed with the card concealed.

The workflow saves desktop/mobile screenshots at both animation checkpoints and a reduced-motion screenshot as downloadable CI artifacts. These tests are more than source-string checks: they inspect live Chromium bounding boxes, computed transforms, opacity, stacking order and viewport overflow.

## Gift Circle / Ajo scope

Gift Circle/Ajo remains deferred and unavailable. The historical migration is retained for schema-history compatibility; it is not an approved active launch feature. No new Gift Circle work is included in the Rewario roadmap.

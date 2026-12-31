# Rewario landing reveal — visual quality and browser verification

## Corrected motion geometry

The landing hero's signature sequence is composed of separate envelope back, pocket, flap, seal, card body, card cover and interior-message layers. In the closed state, the card is explicitly stacked behind the envelope body (z-index 0 behind z-index 1), so no card face, monogram or message can show through. The flap first opens by itself, leaving the envelope's V-shaped mouth visible with no card face exposed. The card remains concealed behind the envelope through the lid-opening phase. Only after the flap has folded back does the card change to z-index 7, slide progressively out, and reach `translate3d(0,-130%,48px)` above the envelope. Its own cover rotates open only after the card is fully emerged. Reduced-motion users see the sealed envelope only.

## Automated visual verification

The Playwright Chromium workflow checks the actual rendered page at desktop (1365×900) and mobile (390×844):

1. In the initial closed state, the card must be behind the envelope body and flap, so only the sealed envelope is visible.
2. While the flap is opening, the card must remain concealed; the V-shaped envelope opening is the only visible reveal detail.
3. At the card-emergence checkpoint, the card's bounding box must clear the envelope by more than 12 CSS pixels.
4. The card must stack above the pocket/flap, the flap must be transformed open, and the seal must have released.
5. The card cover must still be closed during the emergence checkpoint.
6. At the card-opening checkpoint, the cover's Y-rotation must expose the separate interior message panel.
7. Neither viewport may have horizontal page overflow.
8. With reduced motion enabled, looping animation is disabled and the closed envelope remains visually sealed with the card concealed.

The workflow saves desktop/mobile screenshots at both animation checkpoints and a reduced-motion screenshot as downloadable CI artifacts. These tests are more than source-string checks: they inspect live Chromium bounding boxes, computed transforms, opacity, stacking order and viewport overflow.

## Gift Circle / Ajo scope

Gift Circle/Ajo remains deferred and unavailable. The historical migration is retained for schema-history compatibility; it is not an approved active launch feature. No new Gift Circle work is included in the Rewario roadmap.


## Stage 9.5.224 — Decorated closed-envelope landing hero

The landing hero now uses the supplied Rewario envelope design language: deep burgundy envelope, integrated champagne-gold vertical and horizontal ribbon, sculpted bow, and the Rewario ribbon-R wax seal. It no longer animates the envelope open or shows a card emerging. Instead, the complete closed envelope gently bounces like a wrapped gift, with small restrained floating gold sparkles. Reduced-motion settings display the artwork statically. The recipient reveal journey remains separate in `/recipient/reveal.html`.

# Stage 9.5.240 — Recipient Portrait and Protected Digital Card Presentation

## Product decision
- The default portrait inside a Rewario Signature Card is the **recipient's portrait**. It celebrates the person receiving the gift.
- The sender's identity belongs in the personal message and sender signature. The sender's own portrait is not the default.
- A card without a recipient portrait must remain complete and beautifully composed; portrait upload is optional.
- The sender can personalise the greeting/message and sender display name while the selected catalogue artwork and its composition remain unchanged.

## Digital-card protection
- The recipient reveal page marks the displayed card as protected.
- Browser-level deterrents disable the card's context menu, drag-copy, copy/cut actions and keyboard print shortcut.
- Browser print output excludes the protected card.
- A visible private-gift watermark discourages casual copying.
- When the page is backgrounded or loses focus, the displayed card is obscured and restored on return.

## Security boundary
These are deterrence measures, not screenshot prevention. A browser cannot reliably prevent operating-system screenshots, screen recording or a photograph taken with another device. Original artwork and production PDFs must remain private server-side; short-lived, authorised access and audit controls remain the actual security boundary.

## Physical print boundary
The existing physical-card pipeline already has private proof revisions, sender review, independent production approval, converter-attested PDF registration, byte-integrity verification and a transactional pre-print eligibility gate. It does **not** yet provide a configured trusted PDF converter or a final authorised admin print-download action. Therefore the physical card is not yet honestly described as automatically print-ready after checkout. That integration remains a release-blocking production stage; no unverified PDF or proof SVG may be presented as a final print file.

## Verification
- Added a compositor regression test that asserts recipient portrait/name and sender message/signature are kept distinct.
- Added recipient-page regression coverage for the browser-level protection controls.

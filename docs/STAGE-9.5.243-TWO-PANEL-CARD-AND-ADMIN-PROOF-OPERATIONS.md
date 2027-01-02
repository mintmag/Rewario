# Stage 9.5.243 — Two-panel greeting card and staff proof operations

## Implemented

- The signature-card inside artwork is a single 1200 × 840 landscape spread. The front and back covers remain individual 600 × 840 portrait faces.
- The inside-left panel carries the recipient name, optional approved recipient portrait and optional dedication. The inside-right panel carries the sender's message and sender signature.
- Digital recipient reveal now presents the closed front cover first, then opens to the landscape inside spread. The ready-made catalogue design and occasion heading are carried through the paid gift draft snapshot and returned to the recipient only after successful reveal.
- Physical Surprises accepts a separate optional dedication. The customer service maps it into the trusted order API, and the server stores it in the immutable card-personalisation snapshot.
- Sender messages are capped at 800 characters and dedications at 240 characters so new orders remain within the compositor's tested print layout.
- Physical proof generation accepts only a print-job ID. It reads the paid order snapshot, resolves the approved recipient portrait attachment automatically, honours anonymous-sender settings and rejects manual message/name/portrait overrides.
- The admin Surprises queue now shows safe print-job and latest-revision state. Authorised staff can generate a proof, open a short-lived private preview and record independent production approval.
- The admin proof-preview endpoint requires the physical-card catalogue permission, rate-limits access, returns a 180-second private signed URL and records an audit event. It does not expose private storage paths or dispatch a printer.

## Verification

Regression coverage includes:
- 600 × 840 exterior artwork and 1200 × 840 interior spread preflight.
- Recipient-left / sender-right compositor layout, approved portrait embedding and dedication limits.
- Ready-made digital-card occasion headings and recipient reveal rendering.
- Physical Surprises dedication capture, service mapping and immutable order snapshot.
- Paid-order-only proof generation, anonymous sender privacy and prohibition of manual content overrides.
- Admin proof generation, private preview and independent approval controls.

## Production boundary still open

This stage does **not** create or certify a production PDF. A trusted PDF converter, its signing secret, the selected printer's exact trim/stock/finishing specifications and a matching ICC output profile are still required before the system can claim print-ready output. The current proof is a review artifact; the final PDF registration, byte-integrity checks and authorised release gates remain separate. Printer dispatch is disabled.

Browser screenshot deterrence remains best-effort; no browser can prevent operating-system screenshots, screen recording or external photography.

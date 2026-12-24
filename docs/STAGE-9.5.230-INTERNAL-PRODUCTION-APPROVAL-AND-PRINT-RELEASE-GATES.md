# Stage 9.5.230 — Internal Production Approval and Print Release Gates

## Scope
The next stage must implement independent staff review after sender approval. It must verify the exact latest proof digest, print specification readiness, active print stock, approved artwork version, paid order and sender approval. It must require a separate authorised reviewer and append-only audit event. Maker-checker separation must prevent the sender, proof generator or same operator from silently self-approving production.

## Required controls
- No production release until sender approval and independent internal approval both bind to the same revision digest.
- A revision request, new proof, changed print spec, changed stock availability, cancelled/refunded order or stale digest invalidates release eligibility.
- Print dispatch must be a separate later stage with an explicit production-ready file; the SVG review sheet is never a printer production file.
- Keep physical card artwork at its canonical 5:7 proportions and preserve the recipient reveal sequence: the actual card emerges from inside the opened envelope before moving into the reading scene.

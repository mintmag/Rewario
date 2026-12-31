# Stage 9.5.170 — Existing pricing-rule revision governance

- Administrators can submit a proposed replacement configuration for an existing pricing rule.
- One pending revision per rule is allowed; the original rule remains live while review is pending.
- The rule code is immutable to preserve its stable identity.
- Approval requires a different administrator and revalidates category and component availability.
- Approval atomically updates the rule and its complete component set, then records the next immutable version in the same transaction.
- Rejection leaves the live rule and version history unchanged.
- Existing customer quote snapshots are not rewritten.
- This stage supports fixed and per-unit rules, matching the current pricing maker workspace. Physical Surprise rules must retain all eight required NGN components and zero base amount.
- No live database migration or production pricing change was performed.

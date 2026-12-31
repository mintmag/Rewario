# Stage 9.5.187 — Merchant Rewario Credits voucher redemption

## Implemented
- Added a distinct merchant-side order record linked to the existing gift-value reservation ledger.
- Recipient reservation validates the redemption session, exact current listing price, published gift-eligible product, merchant verification/agreement, active store, current availability/price checks and the recipient-selected collection city.
- Gift value is reserved at request time. It is not debited when a merchant accepts or marks an item ready.
- Merchant actions are revalidated inside atomic database RPCs against active merchant membership and eligible account state.
- Declines release the reserved gift value. Collection requires a separate one-time, expiring recipient code; only verified collection calls the existing ledger fulfilment RPC and posts the debit.
- Merchant queue returns product/store/order amount and status only; it does not return the recipient's remaining gift balance, reveal PIN or redemption secret.
- Added a dedicated merchant portal section, separate from sender-paid attached-product collection and supplier procurement.
- Added recipient-side city selection, current merchant product/store discovery, exact-price reservation, merchant status tracking and one-time collection-code presentation after the merchant marks the item ready.
- Bound each collection-code HMAC to both the gift and the individual merchant order to prevent cross-order code reuse.
- Generic redemption endpoint rejects the merchant voucher option so merchant orders cannot bypass listing and store validation.

## Operational boundaries
- Merchant store collection is used for recipient Rewario Credits redemptions.
- Rewario-managed Surprises delivery remains separate.
- Sender-paid attached-product collection remains separate.
- No merchant, store, product, stock or price records are fabricated. The queue remains empty until real partners are onboarded and approved.
- Recipient city and product selection is explicit; the recipient chooses where they intend to collect. Only active cities with current approved merchant listings are offered.

## Verification
- Added SQL privilege/RLS and workflow smoke checks plus Deno regression coverage.
- No production migration, deployment, merge or production-data change was performed.

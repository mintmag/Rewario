# Stage 9.5.187 — Merchant Rewario Credits voucher redemption

## Implemented
- Added a distinct merchant-side order record linked to the existing gift-value reservation ledger.
- Recipient reservation validates the redemption session, exact current listing price, published gift-eligible product, merchant verification/agreement, active store, current availability/price checks and the recipient-selected collection city.
- Gift value is reserved at request time. It is not debited when a merchant accepts or marks an item ready.
- Merchant actions are revalidated inside atomic database RPCs against active merchant membership and eligible account state.
- Declines release the reserved gift value. Collection requires a separate one-time, expiring recipient code; only verified collection calls the existing ledger fulfilment RPC and posts the debit.
- Merchant queue returns product/store/order amount and status only; it does not return the recipient's remaining gift balance, reveal PIN or redemption secret.
- Added a dedicated merchant portal section, separate from sender-paid attached-product collection and supplier procurement.
- Generic redemption endpoint rejects the merchant voucher option so merchant orders cannot bypass listing and store validation.

## Operational boundaries
- Merchant store collection is used for recipient Rewario Credits redemptions.
- Rewario-managed Surprises delivery remains separate.
- Sender-paid attached-product collection remains separate.
- No merchant, store, product, stock or price records are fabricated. The queue remains empty until real partners are onboarded and approved.
- This stage provides the secure backend reservation and merchant lifecycle. Recipient-facing product discovery/selection integration and final collection-code UI remain subsequent work.

## Verification
- Added SQL privilege/RLS and workflow smoke checks plus Deno regression coverage.
- No production migration, deployment, merge or production-data change was performed.

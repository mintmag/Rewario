# Rewario Gift Journeys — Canonical Product Contract

This document is the implementation source of truth for customer gift creation, checkout, recipient access, redemption and physical fulfilment. It supersedes any conflicting interpretation in earlier drafts or UI copy.

## 1. Product boundaries

Rewario has two distinct gift experiences:

- **Digital Gift Cards**: the sender creates a digital card/envelope and chooses one of the three digital gift routes below.
- **Rewario Surprises**: the sender orders a physical greeting card, either alone or with a merchant product. Rewario arranges physical delivery to the recipient.

Do not merge these into one generic gift type. Do not describe a physical Surprises product as a merchant walk-in redemption.

## 2. Digital Gift Cards: three sender routes

### 2.1 Rewario Credits gift (unrestricted recipient choice)

- Sender creates a digital gift card, writes a mandatory personal message and enters the Rewario Credits value to gift.
- Sender can gift the entire available Rewario Credits balance or any smaller amount.
- Sender may enter a gift value even when the Rewario Credits wallet is empty; the amount is collected at checkout.
- At checkout, the system calculates the total and offers the supported funding paths: available Rewario Credits, deposit-and-pay, or a supported combination. Insufficient wallet funds must never silently debit or issue value.
- This is **Rewario Credits**, not Rewards Points.
- Once payment/funding is verified, the recipient receives a voucher representing the funded Rewario Credits value.
- Recipient can redeem the value at any eligible Rewario merchant/partner, choosing eligible goods or services within the available balance. The sender does not lock the recipient to one item or merchant.
- Partial redemption is supported. Remaining value stays available for later eligible redemptions. No cash withdrawal is implied.
- Guest recipients may reveal/redeem through the secure guest journey without creating an account; guest redemptions do not earn account-bound Rewards Points.

### 2.2 Digital card with a merchant marketplace product attached

- Sender chooses a product listed by an approved Rewario merchant/partner, attaches it to the digital gift card and writes the mandatory message.
- Checkout calculates the product price and applicable fees/taxes/charges from trusted server-side data; sender pays the quoted amount.
- The attached product is **not delivered by Rewario** in this digital route. The recipient receives a redemption entitlement/reference and redeems/collects it at the specified approved merchant/partner shop, store or location.
- Redemption must be validated server-side against the exact product/offer, eligible merchant/location, recipient entitlement and one-time/partial-use rules. Merchant fulfilment and settlement are recorded.
- If a sender-selected merchant lock is ever supported, it applies only to this attached-product route; it must not restrict the Rewario Credits gift route.

### 2.3 Digital card with airtime, data or utility

- Sender selects the airtime, data bundle or eligible utility, supplies the required recipient/service details and writes the mandatory message.
- Trusted catalogue/provider pricing determines the checkout total.
- Sender pays at checkout. The digital gift/service instruction is issued only after verified payment and provider-safe processing.
- Provider pending/unknown outcomes remain pending; never display success or issue a second fulfilment merely because a request timed out.

## 3. Rewario Surprises: two physical delivery routes

Both routes require a physical greeting card and Rewario-arranged delivery to the recipient.

### 3.1 Physical card only

- Sender chooses the physical card design, personalisation, size and paper/texture/finish.
- Message is mandatory. Sender supplies the delivery recipient and address details.
- Server calculates the card, print/finish, packaging, delivery and applicable charges at checkout. Rewario calculates the estimated delivery window from recipient location, production and delivery settings; the sender does not choose a delivery date.
- Sender pays through available Rewario Credits, deposit-and-pay or a supported combination.
- Rewario produces and physically delivers the card to the recipient.

### 3.2 Physical card plus an approved merchant product

- Sender chooses a physical greeting card and an approved marketplace product and attaches the product to the same Surprise order.
- The physical card remains mandatory; product is optional.
- Server validates current approved supplier/merchant offer, price, availability, quantity and fulfilment eligibility, then calculates one combined checkout quote.
- After verified payment, Rewario coordinates procurement/collection from the approved merchant/supplier and includes the product in the Rewario delivery to the recipient, alongside the physical card.
- This route is **delivery by Rewario**, not a recipient walk-in/merchant redemption route.
- The product and card must share one order-level status/recipient delivery record while retaining separate line-item procurement, inventory, fulfilment and cost records.
- Product-only Surprise orders are invalid. Marketplace product-only digital gifts belong to section 2.2 and are redeemed at the merchant.

## 4. Checkout and wallet rules

- Rewario Credits and Rewards Points are separate balances and ledgers. Rewards Points are not a funding source for gift checkout unless a future explicit product rule says otherwise.
- Sender may use all or part of the available Rewario Credits wallet balance. Sender may also enter an amount when the wallet is empty.
- Checkout must calculate a server-authoritative quote before payment. The browser must not set trusted prices, fees, discounts, supplier cost, balance or payment status.
- Rewario Credits spending requires the sender's transaction PIN/transaction-bound approval at final spend authorisation. Merely browsing or preparing a draft does not require the PIN.
- Deposits/top-ups use the selected payment provider's authentication flow and do not require the Rewario spend PIN.
- If wallet balance is insufficient, preserve the draft and quote state safely, allow deposit-and-return, then require fresh spend authorisation for the exact final transaction.
- Use idempotency keys for draft creation, checkout, wallet reservation/debit, provider payment and fulfilment. An uncertain provider result must be reconciled, not retried as a new payment.

## 5. Recipient secrets and access

### Digital gift

- The recipient uses the sender-shared **reveal PIN** to unveil the Rewario Signature envelope and view the card/message.
- A separate **redemption secret/session** authorises redemption. The reveal PIN is not the redemption credential.
- Notification links must not contain either secret. Send the access link and secret through separate approved channels/steps.
- Guest access is supported. Account registration is optional; Rewards Points require an eligible registered account.
- The recipient may redeem part of a Rewario Credits voucher and return later for the remaining balance.

### Physical Surprise delivery

- A separate short-lived recipient delivery OTP is sent when the delivery job reaches the agreed out-for-delivery stage.
- The delivery agent must not see or receive the OTP before the recipient presents it. The OTP is verified server-side at handover and is not the sender's transaction PIN or the digital reveal PIN.
- Delivery completion, OTP verification, agent, time and order/parcel status are written atomically and audited.

## 6. Recipient Thank You

- After a digital gift is successfully revealed, the recipient may optionally send the sender one private Thank You response.
- After a physical Surprise is successfully delivered and verified, the recipient may optionally access the Thank You experience through the physical card's printed access mechanism.
- Supported response types: short text, voice note or video. Voice/video media is stored as media files, not base64 in database rows.
- The response is private to the sender and must not be exposed to the delivery agent, merchant or other recipients.
- One response per gift/order; response is optional and time-limited. The physical-delivery implementation uses a seven-day window after first Thank You access unless a later approved product setting changes it.
- The printed card should provide a secure, opaque access link/QR experience. The link is an access locator, not a bearer credential that exposes the response or sender's private details. Access is verified server-side.
- Notify the sender through the available in-app and configured communication channels. Provider delivery is only claimed when acknowledged by that provider.

## 7. Physical card artwork and print model

- A physical folded greeting card has four distinct surfaces: front cover, inside front (portrait/personalisation), inside back (message and sender/recipient details), and back cover (Rewario branding and printed Thank You access mark).
- The back cover must retain the Rewario logo and required brand identity. The customer preview must show all four surfaces independently: front cover, inside front, inside back and back cover.
- Physical size, paper stock/texture, weight, finish and print method are separate admin-managed options with trusted prices. Do not invent live prices or expose an unpriced option as purchasable.
- The digital card has no physical size, paper weight or print-finish selectors.
- Customer wording is editable independently of the artwork. Changing “I love you” to “Happy Birthday” must not require regenerating or replacing the underlying artwork.
- The card catalogue must contain distinct finished designs across approved occasions/categories; do not count duplicate placeholders as distinct designs.
- Rewario Intelligence may parse natural-language design briefs, compose and revise in-house vector designs and provide a preview. Do not claim unrestricted photorealistic generation unless a real generative image provider is configured.

## 8. Launch controls

- Saving a draft is not accepting a paid transaction and must remain possible while a service is marked disabled.
- Creating/claiming a payment checkout, creating a payment transaction, debiting Rewario Credits, issuing gift value, confirming an order for production or starting provider fulfilment must remain protected by the service-launch state and the relevant security checks.
- Existing paid gifts/orders, redemption, delivery, support, reconciliation and refunds must remain serviceable when new transactions are paused.
- No production launch flag, payment provider, VTU provider, merchant, WhatsApp, SMS, email, printer or delivery integration may be represented as live without verified credentials, approvals and end-to-end tests.

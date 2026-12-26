# Stage 9.5.243 — Progressive Partner Onboarding and Pilot Participation Policy

## Decision

Rewario launches with a relationship-first onboarding model. The platform should actively welcome merchants, service partners and suppliers instead of imposing the full paperwork, legal-document and operational maturity expected of an established enterprise network.

This is a progressive trust model, not a reduction in customer protection. Rewario may simplify how a business joins, but it must never fabricate verification, publish unconfirmed stock or prices, misrepresent fulfilment, expose customer data, or promise payment/settlement that has not been secured.

## Participation levels

### 1. Prospect — invited / being assessed
- Capture business or trading name, principal contact, phone/email, operating location and the service or goods offered.
- Accept referrals, introductory calls, sample catalogues and indicative quotations.
- No public catalogue listing, customer redemption, live API credentials, customer data access, collection of customer funds, or representation as an active Rewario partner.

### 2. Pilot — limited, supervised participation
- Use a short, plain-language Rewario Pilot Participation Terms acknowledgement. Do not require every small business to print, sign, scan and upload a long PDF agreement.
- Record the accepting person's name, role, reachable contact, acceptance channel, exact terms version, timestamp, and the staff member who recorded/confirmed the acceptance. Retain a reference to the WhatsApp/email/in-person confirmation where available; do not require an elaborate evidence pack.
- Rewario staff perform proportionate basic checks: business/contact reachability, identity or trading presence, relevant location, and authority to accept the pilot terms. Record what was checked; do not describe a basic check as a comprehensive legal or corporate verification.
- A pilot merchant may publish only individually reviewed products/services and confirmed branches. Prices, stock, gift eligibility, redemption conditions and opening/availability must be confirmed and kept current.
- A pilot service partner may offer only the capabilities and geographic coverage that Rewario has tested or manually confirmed. API integration and automated booking are not prerequisites for a supervised manual pilot.
- A pilot supplier remains a private procurement relationship. Rewario may request samples, quotations and fulfilment commitments, then place controlled purchase orders. Supplier identity, wholesale costs and private procurement arrangements remain hidden from customers.
- Pilot participation is supervised, can be paused immediately, and is reviewed periodically. A suggested 90-day review is an operational reminder, not an automatic termination or customer-facing promise.

### 3. Standard — established participation
- Progressively collect fuller business verification, formal signed agreement where appropriate, current insurance/licences where relevant, stronger operational evidence, service-level commitments, settlement controls and integration certification.
- The requirements depend on the service risk. A neighbourhood retailer, airline-ticketing provider, delivery operator and payment processor must not be treated as if they have identical risk profiles.

### 4. Strategic / regulated / high-risk
- Full legal, compliance, security, financial, operational and technical due diligence before activation.
- This level applies where the partner handles regulated services, significant customer funds, sensitive personal data, high-value fulfilment, payment processing, travel issuance or other elevated-risk activity.

## How Rewario should welcome early participants

- Do not impose a joining, onboarding or listing fee during the pilot by default. If a direct third-party cost is unavoidable, disclose it and obtain approval before committing the participant.
- Keep introductory commissions and supplier margins flexible and negotiable. Record the agreed commercial terms per relationship; do not promise a universal rate or guaranteed sales volume.
- Offer manual onboarding help, catalogue setup assistance, sample/quotation opportunities and a named Rewario contact where practical.
- Do not require an API integration, a dedicated business email, CAC registration or a lengthy signed PDF as a universal condition for a low-risk pilot. A reachable phone/WhatsApp contact and proportionate checks may be sufficient.
- Never use a commercial incentive to bypass customer pricing disclosure, order confirmation, refund rights, ledger integrity or fulfilment checks.

## Non-negotiable protections at every level

1. **One Rewario customer policy:** the same customer-facing gift, redemption, cancellation, refund, complaint and disclosure rules apply across participating merchants. A merchant cannot invent a different redemption rule for Rewario customers.
2. **Accurate catalogue:** only reviewed, real offers and branches are shown. No invented stock, prices, availability, service areas or provider success.
3. **Clear price and gift value:** the recipient must see the applicable price and any additional payment before confirming. Merchant-locked product gifts remain locked to the selected merchant, exact product/variant and committed price. Rewario does not silently subsidise price differences.
4. **Funds and settlement integrity:** no merchant/supplier payout or customer charge is represented as completed until the relevant payment or fulfilment state is confirmed. Pilot status does not bypass idempotency, ledger, reconciliation, refund or fraud controls.
5. **Customer privacy and security:** least-privilege access, private credentials, secure payment handling and minimum necessary customer-data disclosure apply to all levels.
6. **Fulfilment accountability:** every order has an identifiable responsible merchant, partner or supplier relationship, an auditable status and an escalation path. Suppliers remain private to customers.
7. **Immediate intervention:** Rewario can pause a listing, branch, offer, integration or participant when there is a credible safety, fraud, quality, availability, pricing or customer-protection concern.
8. **No false endorsement:** "pilot" or "participating" status is not a government certification, regulated licence or guarantee beyond the specific Rewario service described.

## Progression triggers

Rewario should invite a participant to the next level when one or more of these become material:
- transaction count or total value grows;
- high-value goods, travel, mobility, payments or sensitive services are introduced;
- complaints, cancellations, refunds, stock errors or delivery failures increase;
- the participant requests direct customer-data access, automated settlement, API credentials or independent fulfilment authority;
- the relationship expands across states/countries or introduces subcontractors;
- Rewario's legal, compliance, payment or operational obligations require stronger evidence.

Progression should be proportionate and explained as a benefit of growth, not a surprise penalty.

## Role-specific application

- **Merchants:** welcome smaller retailers and local businesses. Start with reachable contact details, a real trading presence and manually reviewed stores/listings. Do not make CAC paperwork or a long signed PDF a universal barrier for every low-risk pilot merchant. Keep the same Rewario redemption rules and settlement controls.
- **Service partners:** use the existing partner-provider and partner-agreement framework with a recorded pilot acceptance and simple active commercial terms. A full integration agreement or automated API is required only when the capability actually needs it. Live customer services still require a tested, dependable fulfilment path. Pilot providers remain clearly marked `pilot_basic`.
- **Suppliers:** allow a light-touch private supplier relationship for samples, quotations and supervised purchase orders. Do not require the full merchant-style onboarding journey for a supplier that never interacts with customers. Confirm goods, price, quality and delivery before accepting inventory or releasing payment.
- **Delivery, printing and packaging operators:** start with supervised capacity and clearly bounded service areas. Statewide Surprises must not be promised until the operational network can credibly fulfil across the activated state.

## Implementation boundary

This document establishes the product and operating policy. Existing signed-PDF merchant and supplier agreement workflows remain available for standard/high-risk participation; they must not be represented as already replaced by a pilot acceptance path. The pilot acceptance records, activation rules, admin controls and customer-facing status labels must be implemented and regression-tested before the platform treats a participant as pilot-active.

No existing verification, payment, wallet, gift-redemption, price-lock, privacy, RLS or audit safeguard is disabled by this policy.

# Stage 9.5.160 — Deferred gifting and partner service contracts

- Travel gifting now has validated one-way/return journey inputs, passenger bounds, date validation and a provider status boundary.
- Ride-fare gifting now has Nigerian recipient phone validation, NGN amount bounds and a provider status boundary.
- Travel, mobility and voice-call provider categories are explicitly registered as disabled until approval and server-side credentials are configured.
- Gift Circle/Ajo has an explicit deferred service contract and cannot accept contributions or create circles.
- Product-specific "Gift This" remains closed until the digital-gift schema and redemption engine can enforce a sender-selected product/merchant restriction. The service validates product identity but never pretends to create an unrestricted gift.
- These controls are deliberate: no fake booking, fake fare, contribution or product-restricted redemption can be created.

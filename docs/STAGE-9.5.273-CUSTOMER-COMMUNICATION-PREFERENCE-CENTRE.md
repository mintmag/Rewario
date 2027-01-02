# Stage 9.5.273 — Customer Communication Preference Centre

## Customer experience
Adds a private, signed-in customer account page for channel- and purpose-specific choices. Customers can independently allow or stop support replies and optional marketing on verified email and WhatsApp channels. SMS is clearly shown as unavailable until its provider identity and opt-out workflow are implemented.

## Identity and security
- The Edge Function verifies the current Supabase Auth user; the browser cannot submit a user ID, email address, phone number, provider account ID or external contact ID.
- Email controls require a confirmed Auth email and configured Rewario Resend support sender.
- WhatsApp controls require a confirmed Auth phone and configured Meta WhatsApp phone-number ID.
- Contact details are masked in the interface. Raw routing identifiers remain server-side.
- Preference changes are rate-limited and recorded through the service-role-only RPC with source, timestamp, actor and a unique event key.
- Customer portal audit events retain the authenticated actor ID.
- No direct browser access is granted to the private preference tables.

## Consent boundaries
- Support and marketing choices remain independent for each channel.
- No opt-in is inferred from account creation or a support interaction.
- Essential gift receipts, delivery updates, payment/security notices and OTPs are explicitly outside this page and its controls.
- SMS and marketing delivery adapters are not activated by this stage. This page records customer choices only; it does not create a marketing send path.

## Validation and activation
- Architecture tests verify verified-identity derivation, allow-listed writes, audit actor capture, channel boundaries and transactional notice separation.
- The change updates the existing branch-only consent migration; no additional migration is added.
- No production migration, Edge Function deployment, provider secret configuration, message send, PR merge or production deployment is performed.

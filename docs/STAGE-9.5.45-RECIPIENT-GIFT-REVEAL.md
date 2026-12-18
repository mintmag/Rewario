# Stage 9.5.45 — Secure Account-Free Recipient Gift Reveal

## Delivered
- Implements the public `reveal-gift` Edge Function for recipients who do not have a Rewario account.
- Validates a strict gift-reference and eight-digit reveal-PIN request. Unknown fields are rejected.
- Verifies the reveal PIN using the same gift-scoped HMAC-SHA256 construction used when credentials are generated.
- Compares HMAC hashes in constant time and never stores or logs the submitted PIN.
- Adds persistent rate limits per source IP and per gift reference.
- Records failed reveal attempts without recording the credential.
- Adds migration 044 with a service-role-only transaction that advances eligible gifts through delivered/opened lifecycle states, records the reveal event, and creates a short-lived reveal-scoped access session.
- Stores only a SHA-256 hash of the temporary access token in the database. The raw token is returned once and kept only in the recipient's tab session.
- Adds a recipient reveal page that displays the sender's message and gift value using text-only DOM insertion.

## Credential separation
- The reveal endpoint accepts only `gift_reference` and `reveal_pin`.
- The redemption secret is never accepted, returned or exposed by the reveal endpoint.
- The recipient must keep the separate redemption secret private for the later redemption step.
- No signup or authenticated user session is required to reveal a gift.

## Lifecycle
- A valid reveal can move an activated gift to delivered and then opened.
- A scheduled gift can be revealed only once its scheduled delivery time is due.
- Already opened, partially redeemed and redeemed gifts can be viewed again while unexpired.
- Expired, refunded, cancelled, unpaid or otherwise ineligible gifts are not revealed.
- Reveal sessions expire after 14 minutes.

## Deployment boundary
- `supabase/config.toml` disables JWT verification only for `reveal-gift`; the endpoint performs its own strict HMAC verification, persistent rate limiting and service-role-only RPC call.
- Migration 044 is tested in CI and has not been applied to a live Supabase project.
- No Edge Function has been deployed and no credential or provider secret has been configured.

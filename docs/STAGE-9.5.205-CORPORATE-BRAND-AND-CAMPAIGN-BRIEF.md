# Stage 9.5.205 — Corporate brand identity and campaign brief

## Corporate workspace

- The corporate workspace now displays approved and pending brand profiles with their configured logo, approved sender name and signature.
- Logo objects are never exposed as raw storage paths. The authenticated corporate member receives a short-lived signed URL through the existing Storage access policy.
- The campaign form previews the selected approved brand identity and automatically selects the approved default profile when one exists.
- Existing role checks still restrict campaign creation to the owner, business administrator and campaign manager.

## Campaign draft brief

- Campaigns now accept an optional, bounded (1,000-character) brief describing the occasion, audience and tone.
- The brief is validated in the browser service and again by the authenticated Edge Function.
- The brief is persisted in the existing `corporate_gifting_campaigns.campaign_description` field and returned to the workspace history.
- Campaign drafts remain drafts. This stage does not submit for approval, allocate budget, reserve funds, import recipients, initiate payment or send gifts.

## Verification

- Extended the business-portal regression suite for signed corporate logo previews, sender identity, bounded campaign briefs and non-transactional draft status.
- Shared CI type-checks the corporate campaign Edge Function and runs the business portal regression tests.
- No database migration was added; existing corporate schema and Storage access policies are reused.

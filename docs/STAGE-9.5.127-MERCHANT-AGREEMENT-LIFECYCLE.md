# Stage 9.5.127 — Merchant Agreement Lifecycle and Activation Gates

## Delivered

- Added migration 065 with private merchant agreement records and idempotent PDF upload sessions.
- Added a private Storage bucket named rewario-merchant-agreements-private, restricted to PDF documents up to 15 MB. No public bucket or direct client Storage policy is created.
- Issued agreement PDFs record the legal-approved template reference, agreement version, original filename, SHA-256 digest, issue operator, issue timestamp and optional expiry.
- Signed-copy intake records the authorised signatory's name, title, email, signed date and authority confirmation. The signed PDF is separately hashed and retained privately.
- Uploads are streamed through an authenticated Edge Function, bounded by size, checked for PDF signature, stored under random server-generated object paths and finalised through atomic SQL RPCs. Upload sessions are idempotent and expire after 20 minutes.
- Agreement issue moves the merchant agreement status to pending; receiving a signed copy does not mark it signed.
- A different authorised checker must verify the signed copy. The agreement issuer and signed-copy uploader cannot verify their own document.
- Only independent verification changes the merchant agreement status to signed.
- Merchant activation is a separate explicit action. It requires verification_status = verified, agreement_status = signed, a current independently verified agreement and a pending/inactive merchant account. The issuer or signed-copy uploader cannot activate the merchant.
- Expiry blocks activation and changes an active merchant to inactive. Termination disables the merchant account and is separately permission-gated.
- Merchant identity/status writes are revoked from direct service-role table access; onboarding, verification, agreement and activation changes use audited atomic RPCs.
- Added separate permissions for agreement management, independent agreement verification, merchant activation and agreement termination. Marketplace Managers can issue agreements; verification, activation and termination are Super Admin-only by default and can be delegated.
- Added the private agreement workspace to the admin merchant register. Agreement-only operators can access the register and agreement documents without being granted evidence or marketplace write privileges.
- Added SQL smoke coverage for private bucket settings, RLS, role separation, service-role privileges, upload idempotency, signed-copy review, activation gates, expiry, termination and audit events.

## Progressive pilot participation\n\nThe later Stage 9.5.243 policy adds a lighter, audited pilot acceptance route for low-risk merchants. Small merchants do not universally need to print, sign, scan and upload a full PDF before supervised pilot participation. Pilot acceptance records the business contact, acceptance channel, terms version and proportionate basic checks; it is explicitly marked `pilot_basic` and is not represented as standard or enhanced due diligence. Full signed-PDF agreements remain available for standard, strategic and higher-risk participation.\n\n## Operational boundaries

- Agreement PDFs must be prepared from Rewario's legally approved contract text and version. This stage stores and governs those documents; it does not draft legal terms.
- Signed copies are received and checked by authorised staff. No external e-signature provider or automated signature-authenticity service is activated.
- Expiry is enforced at activation and can be marked by an authorised operator after the expiry date. A scheduled expiry worker is not included yet.
- Merchant activation does not automatically activate stores, publish products or approve inventory. Those remain separate marketplace governance stages.

## Verification

The 65-migration clean Supabase bootstrap and Stage 9.5.127 agreement lifecycle SQL smoke test passed in CI run 50664086598. Shared Edge Function type checks, browser JavaScript syntax checks, CORS tests, database/storage tests, recipient notification controls and SEO safeguards also passed. No production database, provider, or deployment was changed.

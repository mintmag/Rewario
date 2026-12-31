# Stage 9.5.80 — Security-First Architecture, Threat Model & Release Gates

**Status:** Binding security requirements for all subsequent Rewario implementation  
**Scope:** Rewario only  
**Release posture:** Security work is a launch blocker, not a post-launch enhancement. This document defines requirements; it does not claim that a penetration test, independent audit or production hardening has already occurred.

## 1. Security objective and trust boundaries

Rewario handles customer identities, contact details, gift value, payment references, recipient reveal credentials, redemption authorisations, merchant operations and privileged administration. Treat it as a financial-value platform.

Security objectives:
- Prevent unauthorised access to accounts, personal data, gift contents, balances and operational systems.
- Prevent unauthorised creation, activation, alteration, transfer, redemption or refund of value.
- Keep payment-card authentication data outside Rewario systems.
- Make privileged actions attributable, least-privileged, reviewable and reversible where safe.
- Detect suspicious activity, contain incidents quickly and recover without corrupting financial records.
- Fail closed when identity, ownership, payment, fulfilment, pricing, permissions or provider verification cannot be established.

Threat actors include credential-stuffing operators, phishing victims/attackers, malicious or compromised customers, abusive merchants, compromised staff accounts, malicious insiders, compromised dependencies, payment-provider impersonators and attackers exploiting application/API/database/storage misconfiguration.

## 2. Payment-card and financial-data boundary

1. Rewario must not request, receive, log, store, transmit or expose full ATM/debit/credit-card numbers, CVV/CVC, PINs, magnetic-stripe data or equivalent sensitive authentication data.
2. Use payment-provider-hosted checkout or provider-approved tokenised components. The customer enters card credentials directly into the provider-controlled payment interface.
3. Rewario stores only the minimum required payment metadata: provider, provider transaction/reference IDs, amount in integer NGN kobo, currency, status, timestamps and safe display metadata such as a masked card brand/last-four only when returned and genuinely required.
4. Never store payment passwords, OTPs, CVVs, PINs or reusable raw card credentials. Never ask support staff to collect them.
5. A browser redirect, client callback, screenshot or customer assertion is not proof of payment. Verify provider transactions server-to-server and verify webhook signatures against the raw request body using the provider's current documented method.
6. Provider events must be authenticated, replay-safe, idempotent, amount/currency/reference matched and transition-checked. Unknown, duplicate, out-of-order or mismatched events must not credit value.
7. Paystack remains the intended primary Nigeria provider and Flutterwave the secondary provider. No silent failover, duplicate charge, or provider-switch after an ambiguous payment. Reconciliation must resolve uncertain outcomes before another charge is initiated.
8. Rewario Credit is a value liability, not a bank deposit or card credential. Never represent a payment-provider token as Rewario stored value.

## 3. Identity, authentication and account protection

- Use Supabase Auth or another approved standards-based identity provider; do not invent password hashing, token formats or authentication protocols.
- Require verified identity/session checks server-side on every protected operation. Never trust user IDs, roles, email, phone, ownership or account status supplied in request bodies or editable user metadata.
- Use secure session handling, short-lived access tokens appropriate to the flow, refresh-token rotation/revocation, logout/session revocation and reauthentication for high-risk account changes.
- Offer MFA and require stronger authentication for administrators, financial operations, payout/refund controls, merchant settlement changes and sensitive profile/security changes. Prefer phishing-resistant MFA for privileged roles where supported.
- Protect sign-in, signup, password recovery, OTP, PIN verification and session endpoints against credential stuffing, brute force, enumeration and automated abuse. Use per-account and per-network/device risk controls, progressive delays, safe lockouts and bot controls without creating easy denial-of-service against victims.
- Notify users of new-device/sign-in/security events using privacy-safe messages. Provide session review/revocation and account recovery with strong identity verification.
- Do not use Supabase `user_metadata` / `raw_user_meta_data` for authorization. Keep trusted role claims in server-controlled app metadata or a protected role table and check freshness for sensitive actions.
- Do not rely on a long-lived JWT alone for high-risk operations where session revocation must take immediate effect; validate active session state as appropriate.

## 4. Authorization, database and API controls

- Deny by default. Every endpoint must authenticate where required, authorize the specific action, and verify ownership/relationship for every object identifier (gift, order, payment, recipient, merchant, file, notification, profile, support record).
- Prevent BOLA/IDOR, broken function-level authorization, mass assignment and property-level data leaks. Never return a full database row when a small response DTO is sufficient.
- Every exposed table/view/function receives deliberate Postgres grants and RLS policies. RLS must be enabled on every exposed-schema table and view. Grants and policies are separate controls; audit both.
- Customer policies must scope rows to verified ownership or explicitly approved relationships. UPDATE policies need both USING and WITH CHECK. Do not use user-editable metadata for roles.
- Never assume `TO authenticated` alone means a user is authorised. Anonymous Supabase Auth sessions also use the authenticated Postgres role; explicitly distinguish guest/anonymous identity where relevant.
- Views must not bypass RLS accidentally; use security-invoker views where supported or keep views in non-exposed schemas and revoke public access.
- Prefer SECURITY INVOKER. Any genuinely necessary SECURITY DEFINER function requires documented justification, a fixed safe search_path, strict caller/ownership checks, narrow grants, review and tests. Never expose privileged functions to PUBLIC by default.
- Keep private/internal tables and schemas out of the public Data API. Grant only the exact operations required; revoke broad default privileges where appropriate.
- Secret keys/service-role credentials may only exist in controlled server-side secret storage. Never put them in browser JS, PWA assets, mobile bundles, source control, logs, support tools or public build artifacts. Use publishable keys in public clients; a publishable key is not an authorization mechanism.
- Validate all input server-side with strict schemas, size limits, allow-lists, canonicalisation and safe output encoding. Reject unknown sensitive properties rather than mass-assigning.
- Use parameterised SQL; avoid dynamic SQL where possible. Protect against injection, SSRF, path traversal, unsafe redirects, XSS, CSRF where cookie-based sessions are used, and unsafe file parsing.
- Apply endpoint-specific rate limits, concurrency limits, pagination bounds, payload/upload limits, timeouts and provider spend caps. Protect expensive AI, SMS, email, voice, media and notification flows against abuse.

## 5. Gift value, ledger and redemption integrity

- Maintain an append-only, auditable double-entry financial ledger for all value movements. A balance shown in the UI is derived from authoritative ledger entries, not client state or a mutable browser-submitted balance.
- Represent all money in integer NGN kobo. Reject floating-point amounts and currency ambiguity.
- Credit value only after server-side verified payment and a valid state transition. Debit only after trusted, confirmed fulfilment/redemption according to the applicable workflow.
- Make payment processing, gift activation, redemption reservation/fulfilment, refund, cancellation, reversal and settlement atomic and idempotent. Use database transactions, unique idempotency constraints and explicit state machines.
- Prevent replay, double spend, race-condition overspend, negative balances, duplicate webhook credits, cross-user redemption and status rollback.
- Separate reveal PIN from redemption secret. Store only a strong one-way verifier for secrets where feasible; use high-entropy generated secrets, constant-time verification, attempt throttling, expiry and revocation. Do not expose either secret in URLs, QR codes, page source, logs, analytics, notifications, support references or ordinary browser storage.
- Reveal PIN authorises viewing only. Redemption requires a separate, scoped, short-lived authorisation. Never treat a reveal session as redemption permission.
- Use server-generated opaque references and short-lived scoped authorisations; do not use guessable IDs as security controls.
- Financial corrections must be new compensating ledger entries, never destructive edits to historical transactions.

## 6. Storage, personal data and privacy

- Private customer files, envelope previews, gift media, identity evidence and operational exports must use private buckets and restrictive Storage policies.
- Use short-lived signed URLs generated server-side only after authorization. Do not persist signed URLs; persist object identity and immutable snapshots.
- Validate upload type from content, size, dimensions and allowed formats; do not trust filename or browser MIME alone. Scan or quarantine untrusted uploads where practical. Prevent executable HTML/SVG/script uploads unless a separately reviewed safe pipeline exists.
- Collect only information required for the service. Keep recipient phone, WhatsApp number, email and delivery address distinct where the workflow requires it.
- Establish documented retention and deletion schedules for identity data, contact details, messages, voice/video media, delivery evidence, support records, security logs and financial records. Retain financial/audit records only as required for legitimate legal/accounting/security purposes.
- Encrypt data in transit and use managed encryption at rest. Restrict access to production data; mask personal data in logs, dashboards, support and test fixtures.
- Never use real customer data in development, screenshots, test cases or public issue reports. Use synthetic fixtures.
- Do not place sensitive personal data or gift contents in analytics, URLs, push payloads or third-party AI prompts without an approved, disclosed and minimised processing path.

## 7. Admin, merchant and insider controls

- Separate customer, merchant, support, operations, finance and super-admin permissions. Enforce role and scope server-side on every action.
- Start with one Super Admin; delegated administrators receive narrow, revocable scopes. Ordinary admins cannot create another Super Admin, change their own role or broaden their scope.
- Require MFA and reauthentication for privileged users. Use separate privileged accounts; do not share accounts.
- Sensitive actions (role changes, refunds, manual adjustments, settlement changes, provider configuration, catalogue publication, secret rotation and data exports) require reason codes, immutable audit records and, where risk warrants, dual approval.
- Merchant credentials and QR/manual redemption must be scoped, short-lived or revocable and bound to a specific transaction/value. A QR code must not contain reveal or redemption secrets.
- Support agents must never request a customer's password, OTP, reveal PIN, redemption secret, CVV or card PIN.
- Log administrator access to sensitive records and exports; alert on unusual bulk access, repeated failed actions and privilege changes.

## 8. Application, PWA and supply-chain security

- Do not cache authenticated pages, account data, gift contents, balances, secrets, payment responses or private API responses in the service worker/offline cache. Private pages must be network-only and protected from stale shared-device exposure.
- Use restrictive Content Security Policy, HSTS, frame restrictions, safe referrer policy, MIME sniffing protection and a narrow Permissions Policy. Avoid inline script where practical; use nonces/hashes where needed.
- Prevent XSS with context-aware output encoding and safe DOM APIs. Do not inject untrusted HTML. Validate redirect destinations and deep links.
- Pin dependencies, commit lockfiles, monitor advisories, scan for vulnerable packages and secrets, and review dependency provenance before upgrades. Protect GitHub with MFA, least-privilege tokens, protected branches, required reviews/checks and restricted Actions permissions.
- Separate development, test/staging and production projects and credentials. Never point local test scripts at production by default.
- CI must run unit/integration tests, static analysis, dependency and secret scanning, migration/bootstrap checks, RLS allow/deny tests, and security regression tests. Do not treat a passing unit suite as a penetration test.

## 9. Monitoring, incident response and recovery

- Centralise security-relevant events without logging credentials, secrets, full card data or unnecessary personal data.
- Alert on unusual login failures, new privileged sessions, role changes, repeated PIN failures, abnormal gift creation/redemption, webhook mismatches, payment reconciliation gaps, bulk exports, rate-limit spikes and provider cost anomalies.
- Maintain a documented incident runbook: triage, contain, preserve evidence, revoke sessions/keys, disable affected endpoints/providers, reconcile ledger/payment state, restore safely, notify affected parties and complete a post-incident review.
- Keep encrypted backups with restricted access and verify restore procedures. Define recovery point/time objectives before production launch.
- Maintain a vulnerability-reporting channel and a process for prioritising and patching critical/high issues.
- Have an independent security review and scoped penetration test before handling real customer funds or enabling production payment flows. Re-test after major auth, ledger, payment, storage or admin changes.

## 10. Required security test matrix

Every security-sensitive feature must include positive and negative tests. At minimum:
- User A cannot read, modify, cancel, reveal, redeem or enumerate User B's gift/order/payment/profile/media.
- Unauthenticated and guest callers cannot invoke authenticated sender/admin/merchant operations.
- A customer cannot promote themselves, alter trusted role metadata or invoke staff endpoints.
- Browser-supplied amount, owner ID, payment status, ledger balance, provider, fee, fulfilment state, asset path or role is ignored/rejected.
- Duplicate, replayed, delayed, out-of-order, invalid-signature and mismatched-amount/currency webhooks never create duplicate or false credits.
- Concurrent redemption requests cannot overspend or debit twice.
- Reveal PIN cannot redeem; redemption secret cannot be used to reveal; expiry, revocation and brute-force limits work.
- RLS and grants deny unauthorised SELECT/INSERT/UPDATE/DELETE; UPDATE ownership cannot be reassigned.
- Private Storage objects are inaccessible without authorised short-lived access; expired URLs stop working.
- Rate limits cap expensive API, SMS/email/voice/AI, upload and authentication flows.
- Logs, error messages, notifications, analytics, page source, service-worker caches and URLs contain no secrets or prohibited card data.
- Admin and merchant scope violations are denied and audited.
- Restore and payment/ledger reconciliation procedures are exercised before launch.

## 11. Release gates — no exceptions by convenience

**Gate A — Development:** Build the controls and tests; use synthetic data only.

**Gate B — Staging:** Isolated Supabase project, separate provider test credentials, RLS/grant tests, payment/webhook replay tests, abuse tests, dependency/secret scans, backup restore and end-to-end regression.

**Gate C — Independent assurance:** Independent application/API penetration test, database/RLS/storage review, payment-flow and business-logic review, remediation of all critical/high findings, documented risk acceptance for remaining findings.

**Gate D — Production approval:** Explicit owner approval, verified domain/TLS/security headers, MFA for privileged accounts, production secrets in managed secret storage, least-privilege access, provider account hardening, spending limits/alerts, monitoring/on-call/incident runbook, tested backup restore, legal/privacy/retention review and controlled rollout.

No migration is to be applied to the connected live Supabase project, no production secret/provider activated, no live payment accepted and no customer data imported as part of ordinary feature-development permission. Those actions require separate explicit approval.

## 12. Implementation order

1. Inventory existing migrations, Edge Functions, browser code, PWA cache rules, payment adapters and admin surfaces; map each to the threat model.
2. Create a security control register with evidence links and pass/fail status; do not mark a control complete from documentation alone.
3. Audit grants, RLS, views, RPCs, SECURITY DEFINER functions, Storage policies and role metadata using an isolated local stack.
4. Harden Auth/session/MFA, API object-level authorization, rate limits and admin boundaries.
5. Verify payment-provider boundaries, webhook signatures, transaction reconciliation and ledger atomicity.
6. Add automated negative security tests and CI scans.
7. Complete independent penetration testing and remediation before production launch.

## References

- OWASP API Security Top 10: https://api-security.owasp.org/editions/2023/en/0x11-t10/
- Supabase product security: https://supabase.com/docs/guides/security/product-security
- Supabase API security: https://supabase.com/docs/guides/api/securing-your-api
- Supabase Row Level Security: https://supabase.com/docs/guides/database/postgres/row-level-security
- Supabase API keys: https://supabase.com/docs/guides/getting-started/api-keys

This register is a security design baseline, not a certification or guarantee that attacks are impossible. Rewario must be continuously tested, monitored and independently reviewed.

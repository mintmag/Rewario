# Stage 9.5.184 — Business portal sign-in return routing

## Delivered
- Merchant and supplier portal entry points now preserve the intended workspace when a visitor needs to sign in.
- The destination survives switching between sign-in and account creation.
- New-account email confirmation returns to the requested business portal.
- Password sign-in, passkey sign-in and password recovery preserve the same destination.
- Return paths are allowlisted to the exact same-site merchant and supplier portal routes. Arbitrary URLs and external redirect destinations are rejected.

## Verification
- Added regression coverage for the portal route allowlist, sign-in redirects, invitation onboarding links and email confirmation routing.
- Included the test in the shared infrastructure workflow.

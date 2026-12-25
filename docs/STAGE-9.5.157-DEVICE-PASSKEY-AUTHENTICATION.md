# Stage 9.5.157 — Device passkey sign-in

## Customer capability
- Customers can register a device passkey from Account Profile after signing in.
- The login page offers passkey sign-in on secure browsers that expose the WebAuthn credential APIs.
- The device or password manager handles the private credential and prompts using the available local security method: fingerprint, face recognition, device PIN or security key.
- Rewario never requests, receives or stores fingerprint images, face scans or biometric templates.
- Password sign-in remains available as a recovery path.

## Implementation
- The browser Supabase client opts into the Supabase Auth experimental passkey API.
- Authentication methods are exposed through the shared auth service.
- Login uses discoverable passkey sign-in; account profile uses authenticated passkey registration.
- Unsupported or insecure browser contexts do not display the passkey login action or permit registration.
- Passkey failures are shown as customer-safe messages; the customer is not silently signed in.

## Release prerequisites
- Supabase Auth passkey support is experimental and must be enabled for the project.
- The relying-party ID and allowed origins must be configured against the final stable Rewario domain before any customer registers a passkey. Changing the relying-party ID later invalidates existing passkeys.
- The project's final public domain is not yet confirmed in this branch, so passkey server-side enablement is deliberately not added to the Supabase config and no project setting is changed.
- Confirm the feature remains compatible with the pinned Supabase JS version and supported Android browser/device combinations during release QA.

## Validation
- Browser JavaScript syntax is covered by the shared infrastructure workflow.
- This stage adds static regression checks for client opt-in, login action, registration action and absence of biometric data handling.
- No production project settings, migrations, deployments or third-party providers were changed.

## Source
- Supabase Auth passkey guide: https://supabase.com/docs/guides/auth/passkeys

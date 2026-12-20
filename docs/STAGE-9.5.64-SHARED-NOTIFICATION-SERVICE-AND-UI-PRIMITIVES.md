# Stage 9.5.64 — Shared Notification Service and UI Primitives

## Notification service

Added `js/services/notification.service.js` as the authenticated browser contract for the existing `notification-inbox` Edge Function.

The service:
- Retrieves the current Supabase session before each request.
- Sends the session access token only in the Authorization header.
- Uses `credentials: omit` and `cache: no-store`.
- Rejects insecure/non-origin Supabase URLs, unsafe page bounds and unsupported mutation actions.
- Supports bounded inbox pagination, unread filtering and archived-item inclusion.
- Allows only the existing mark-read, mark-unread, archive, unarchive and mark-all-read commands.
- Leaves ownership and allowed-column enforcement to the authenticated Edge Function and database RLS.

The existing notification inbox UI now delegates API transport and input contracts to this shared service. It continues to render server-provided content with text nodes rather than HTML.

## Verification

Added `js/notification-service.test.js` for:
- Authenticated page retrieval and query parameters.
- No-store/omit-credentials request behaviour.
- Allow-listed update commands.
- Rejection of unsafe project origins and out-of-range page sizes.

The test is included in the shared Deno regression workflow. The full shared workflow must pass before this stage is considered validated.

## Shared UI primitives

Implemented reusable `css/forms.css` and `css/cards.css`, then imported them from `css/main.css`.

The new classes provide:
- Responsive form grids and fields.
- Visible invalid-field, helper and error states.
- Accessible checkbox and action layouts.
- Consistent reusable content cards, metadata and status indicators.
- Reduced-motion-aware card interactions.

Existing page-specific styles remain authoritative for their layouts; these shared classes are additive and do not merge Rewario Gifts and Rewario Surprises.

## Product and security boundaries

- The notification browser service uses only the signed-in user's session.
- It does not use a service-role key.
- Notification preferences and delivery consent remain separate from inbox read/archive state.
- No recipient notification is sent by this frontend service.
- No provider, production secret, live database or scheduled delivery configuration is activated by this stage.

## Remaining work

- Complete the full 47-migration local bootstrap and its schema/RLS smoke assertions.
- Continue implementing the remaining customer-facing service modules only when their server contracts and authorization boundaries are defined.
- Continue the value-first Rewario Gifts sender/recipient lifecycle before implementing the separate physical-card Rewario Surprises flow.

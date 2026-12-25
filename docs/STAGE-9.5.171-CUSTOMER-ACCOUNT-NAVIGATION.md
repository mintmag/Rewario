# Stage 9.5.171 — Customer account navigation and notification access

## Scope

This stage completes a direct customer route to the authenticated notification inbox and connects the customer account pages to the account services already present in the product shell.

## Customer experience

- The dashboard links directly to Notifications.
- Notifications are available as a dedicated account page, with the authenticated inbox controls: unread filtering, archived items, mark read/unread, archive/restore, refresh and pagination.
- Profile navigation provides direct access to Notifications, Rewario Credit and Rewards.
- Existing customer account distinctions remain clear: Rewario Credit is not digital gift value; rewards points are not money or redemption value.
- Account and notification pages remain behind customer authentication.

## Security and availability

- Notification reads and mutations continue through the existing authenticated notification service and server-side ownership checks.
- No direct browser access to privileged account ledgers is introduced.
- Wallet and rewards balances remain unavailable until their dedicated customer APIs and authorization tests are implemented.
- No provider credentials, payment processing or external service activation is added.

## Verification

The previous customer notifications changes triggered the shared infrastructure, database storage, recipient notification delivery controls, SEO baseline and full migration bootstrap workflows. The full migration bootstrap and all those checks passed on commit `32a50003759a4ac269a5997b6b7c925c35fa4392`.

This stage's profile navigation update is subject to the CI checks triggered by its commit. No production migration, deployment or PR merge is part of this stage.

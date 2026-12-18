# Stage 9.5.57 — Sender Gift Reference Copy

## Delivered
- Adds an accessible **Copy reference** action to each sender gift card.
- Uses the browser Clipboard API only in a secure context.
- Reports success or a manual-copy fallback through the existing status region.
- Does not send the reference to any third party or open an external support channel.
- Keeps reveal PINs and redemption secrets out of the sender history and copy action.
- Adds responsive brand styling and updates the README and shared CI path filters.

## Security boundary
A gift reference is an identifier for support lookup, not an authentication credential. The UI explicitly warns customers never to share their reveal PIN or redemption secret with support or anyone else. The action copies only the displayed gift reference.

## Verification
- Browser JavaScript syntax is checked by the existing Shared Infrastructure Tests workflow.
- No database migration, provider configuration, deployment or live customer communication is required.

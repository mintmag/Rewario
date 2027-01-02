# Customer mobile journey UI correction

## Scope
This change addresses customer-facing release-blocking layout issues reported during review of the Rewario preview.

- Restores the complete official Rewario Signature envelope artwork on the personal digital gift composer; the seal is no longer the only visible brand artwork.
- Constrains consent checkboxes to compact 18px controls and keeps the associated consent text inside its own flexible row.
- Adds a clear route from personal gift creation to the separate Corporate Gifting workspace.
- Constrains the recipient reveal envelope artwork and opening stage to responsive dimensions.
- Removes forced new-tab navigation for Card Studio so mobile users remain in the same browsing context.
- Adds visible profile, notification and Rewario Credit shortcuts to the customer dashboard.
- Adds Playwright visual checks at 360px, 390px and desktop widths, including horizontal-overflow, checkbox geometry, text wrapping, envelope sizing, corporate route and profile shortcut assertions.

## Validation boundary
The browser workflow checks the actual rendered page layout in Chromium against a local static build. It does not replace authenticated end-to-end testing of Supabase-backed customer flows, real Android/iOS device testing, or a human visual review of the screenshots. The change must pass the new browser workflow and the existing customer regression suite before merge.
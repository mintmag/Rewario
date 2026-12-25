# Stage 9.5.163 — Admin pricing governance workspace

- Added a private administration page for pricing categories, pricing rules and rule components.
- Added an authenticated read-only Edge Function requiring the server-verified global `manage_pricing` permission.
- The endpoint applies persistent rate limiting, bounds result sizes, and returns only pricing configuration fields required by the administration screen.
- The page displays active/inactive rules, service category, currency, method, priority, validity and component breakdown.
- Added the page to the admin navigation.
- Rule creation, maker-checker approval, activation and deactivation are intentionally not exposed here. Those write actions require a separate governance workflow and audit lifecycle.
- No production pricing rules or prices were invented or seeded. If the configuration is empty, the page says so; customer quotes must remain unavailable until authorised prices are entered and activated.

# Stage 9.5.86 — Homepage critical-path and implementation inventory

## Scope

This stage removes an avoidable CSS dependency chain from the public homepage and records the current implementation state. It does not reduce the approved Rewario feature set, merge the pull request, deploy the site, or change Supabase.

## Homepage loading change

Previously, `index.html` loaded `/css/main.css`, which used eight CSS `@import` rules to load the actual stylesheets. The homepage now links those eight existing stylesheets directly, in the same cascade order:

1. variables
2. typography
3. layout
4. components
5. forms
6. cards
7. responsive
8. accessibility

This allows the browser to discover the independent stylesheets from the HTML and fetch them without waiting for the aggregator stylesheet to be parsed first. The visual styles and feature content are retained. `css/main.css` remains available for other pages that may still use the aggregate entry point.

The homepage continues to load only the small PWA enhancement module. Authentication, Supabase, customer dashboard, gift creation, recipient reveal, and admin modules remain outside the public homepage critical path.

## Regression protection

- `js/homepage-loading.test.js` checks that all eight stylesheets are linked directly.
- It rejects reintroduction of the CSS aggregator on the homepage.
- It checks that third-party URLs and authenticated/feature application bundles are not added to the homepage markup.
- The test is included in the shared Deno test command.

These are structural regression checks, not browser performance measurements.

## Repository implementation inventory

A repository-tree inspection at this stage found 80 one-byte files. This total includes directory markers (`.gitkeep`) and non-code placeholders. In particular, 30 non-`.gitkeep` paths are one-byte placeholders, including service modules, CSS feature stylesheets, and Edge Function entry points. A one-byte file is not a working implementation.

Examples include:

- Feature services: corporate, delivery, Gift Circle, Gift This, location, marketplace, media, AI message, mobility, rewards, support, Surprises, travel, and wallet.
- Feature Edge Function entry points: admin actions, order pricing, message generation, Gift Circle, Gift This, partner webhooks, delivery processing, notification-response processing, regional support, voice calls, and gift-media upload.
- Feature stylesheets: admin, marketplace, media studio, partner services, and Surprises.

This inventory must guide implementation sequencing. Do not describe these modules as operational until actual implementation, security controls, integration tests, and end-to-end workflows exist.

## Performance targets versus measured results

The previously documented targets remain goals, not verified measurements:

- LCP: 2.5 seconds or less at the 75th percentile.
- INP: 200 milliseconds or less at the 75th percentile.
- CLS: 0.1 or less at the 75th percentile.
- Initial homepage transfer and asset budgets are planning limits until measured in a real browser and on representative mobile networks.

No Lighthouse, WebPageTest, CrUX, or real-device measurement was performed as part of this stage. Do not claim a measured speed improvement or Core Web Vitals pass based solely on the stylesheet structure change.

## Next validation and implementation priorities

1. Confirm the homepage-loading and shared regression workflows pass on the final branch head.
2. Run a real browser audit on mobile and desktop, including throttled mobile network and CPU.
3. Inspect image dimensions, formats, caching headers, font loading, and actual compressed transfer sizes.
4. Replace placeholder modules in the approved architectural sequence, starting with complete customer-facing core journeys and their secure server-side contracts.
5. Preserve feature isolation and ensure each new module has tests, authorization, failure handling, and observability before it is treated as complete.

## Safety and deployment boundary

No Supabase migrations, live database writes, provider credentials, payment operations, production deployments, or pull-request merges were performed.

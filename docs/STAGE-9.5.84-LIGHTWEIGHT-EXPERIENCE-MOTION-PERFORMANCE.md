# Stage 9.5.84 — Lightweight Experience, Motion & Performance Budget

**Status:** Product and engineering requirements; initial landing-page motion implemented  
**Scope:** Public website, PWA shell, customer journeys and future Rewario Surprises/Gifts experiences  
**Priority:** Foundational release requirement  
**Principle:** Performance and usability take priority over decorative effects.

## 1. Motion decision

Rewario uses restrained, purposeful motion rather than a cinematic site-wide intro.

- Public landing page: a short CSS-only entrance on the hero copy and illustration, plus a very subtle envelope float.
- Navigation and page transitions: optional short transitions only; never delay navigation or content availability.
- Controls: concise pressed, focus and hover feedback; keyboard focus remains visible.
- Digital Gifts: richer motion belongs inside the intentional envelope-opening and gift-reveal experience, not on every page.
- Rewario Surprises: motion may help preview physical card designs and packaging, but must not obstruct selection or checkout.
- No mandatory splash screen, blocking logo intro, autoplay background video, scroll-jacking, parallax dependency or animation that delays a primary action.
- Respect `prefers-reduced-motion`; every journey must remain complete and understandable with motion disabled.
- Motion must not communicate a financial status or imply payment, delivery, redemption or success before the server confirms it.

The current landing-page effects use CSS keyframes only. No animation library or additional JavaScript is introduced.

## 2. Performance objectives

Build for ordinary mobile networks and mid-range Android devices, not only high-end desktops.

Field targets for the 75th percentile of real visits:
- Largest Contentful Paint (LCP): at or below 2.5 seconds.
- Interaction to Next Paint (INP): at or below 200 milliseconds.
- Cumulative Layout Shift (CLS): at or below 0.1.

Initial public-homepage transfer budgets (compressed transfer sizes; measured in CI or a repeatable browser audit):
- Total first-visit transfer: target at or below 500 KB, excluding browser cache.
- JavaScript: target at or below 100 KB.
- CSS: target at or below 75 KB.
- Largest individual above-the-fold image: target at or below 150 KB.
- No third-party analytics, chat, advertising or marketing script on the critical rendering path.
- Budgets are engineering targets, not claims that current production measurements already meet them. Revisit with real field data and route-specific needs.

## 3. Implementation rules

### Initial render
- Deliver meaningful public HTML immediately; do not require JavaScript to display the primary heading, service explanation or navigation.
- Keep the homepage independent of Supabase initialisation and authenticated APIs.
- Avoid synchronous scripts and render-blocking third-party resources.
- Keep critical CSS small. Consolidate stylesheet imports during the build/tooling stage rather than adding a runtime CSS framework.
- Do not load customer dashboard, admin or gifting workflow bundles on the public homepage.

### Assets and typography
- Prefer the existing lightweight SVG brand assets for simple illustrations and icons.
- Use responsive AVIF/WebP images where photographic assets are genuinely needed; provide dimensions to prevent layout shifts.
- Lazy-load below-the-fold images and defer non-critical media. Do not lazy-load the primary LCP image when that would delay it.
- Avoid large animated GIFs and video backgrounds. Prefer CSS for simple decorative motion and SVG/CSS for simple illustrations.
- Keep typography system-first unless a self-hosted, subsetted WOFF2 font produces a measurable design benefit. Never make remote font delivery a render dependency.

### JavaScript and interaction
- Load code by route and feature; dynamically import non-critical workflows only when needed.
- Avoid shipping a general animation framework for simple transitions.
- Keep event handlers short; move expensive work off the interaction path and avoid unnecessary layout reads/writes.
- Use skeletons only when they clarify real data loading; never show fake progress or indefinite spinners.
- Preserve working browser back/forward navigation and native links.
- Do not introduce client-side caching of private API responses, credentials, gift reveal content or authenticated dashboards.

### PWA and caching
- Cache only the approved public application shell and versioned static assets.
- Keep authentication, payment, gift reveal, customer data, admin data and all non-GET requests out of shared caches.
- Use immutable/versioned filenames for long-lived static asset caching when the build pipeline supports it.
- Keep offline fallback informative and do not present stale financial or order state as current.

## 4. Motion accessibility

- All motion is non-essential and must be disabled or substantially reduced when `prefers-reduced-motion: reduce` is active.
- Do not flash, pulse continuously, auto-advance essential content or move focus.
- Never rely on motion alone to explain state or convey an action.
- Maintain visible focus, adequate contrast and usable touch targets.
- Test on keyboard, touch and reduced-motion settings.

## 5. Verification gates

Before public launch and after material frontend changes:
1. Measure the public homepage on a throttled mobile profile and record transfer size, LCP, INP and CLS.
2. Check that the first screen is usable with JavaScript disabled where possible.
3. Verify that public entry routes do not request Supabase or private APIs unnecessarily.
4. Verify that reduced-motion disables decorative motion.
5. Inspect image dimensions, formats, compression and lazy-loading behaviour.
6. Check service-worker cache contents and prove that private/API responses are never cached.
7. Test navigation and primary actions on a mid-range Android device and a constrained network.
8. Track real-user Core Web Vitals after launch and fix regressions rather than relying solely on lab scores.

## 6. Current implementation status

- Existing public homepage is static HTML and does not initialise Supabase.
- Existing stylesheet already includes reduced-motion handling.
- Added a short CSS-only hero entrance and a subtle envelope float; no JavaScript or third-party animation package was added.
- Performance budgets and verification requirements are recorded here; they are not yet measured or certified.
- No production deployment or live database changes were made.

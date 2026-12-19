# Stage 9.5.78 — SEO Baseline Audit

**Status:** Repository audit complete; remediation pending  
**Branch:** fix/stage-9-5-22-shared-compatibility  
**Scope:** Existing public HTML, crawl directives, PWA manifest and service-worker behaviour  
**Production status:** No domain was assumed, no webmaster property was configured and nothing was deployed.

## 1. Files inspected

- index.html
- robots.txt
- manifest.json
- 404.html
- service-worker.js
- recipient/reveal.html
- auth/login.html
- auth/signup.html
- customer/dashboard.html
- js/runtime-config.js
- repository root listing, including the sitemap placeholder

## 2. Existing foundations

- The homepage returns meaningful static HTML with a single descriptive H1, service descriptions, headings and ordinary internal links.
- The homepage has a viewport declaration, theme colour, title and meta description.
- The manifest identifies the app as Rewario and uses the en-NG locale.
- A branded 404 document exists.
- The service worker uses a public-shell cache, caches the root response only for the root navigation, and does not cache customer/admin navigation responses. API paths are excluded from its cache handling.
- The service worker currently fetches the recipient reveal page from the network and does not put that navigation response into the root-only document cache.
- robots.txt currently disallows /customer/, /admin/ and /auth/.

## 3. Confirmed SEO gaps

1. There is no sitemap.xml. A repository item named sitemap exists but is empty; it is not a valid sitemap.
2. robots.txt does not declare a sitemap location.
3. The homepage has no canonical URL, Open Graph metadata, Twitter card metadata or JSON-LD organisation/website identity.
4. The homepage document language is en, while the PWA manifest uses en-NG. The public website should use the correct Nigeria-first locale where appropriate.
5. The homepage is currently a single-page marketing surface with anchor sections. Dedicated crawlable service/occasion/help pages have not yet been audited or implemented as a content architecture.
6. recipient/reveal.html contains a gift reference and reveal-PIN form, but currently has no robots noindex directive. It must not become an indexed search landing page. Keep the reveal flow usable for guests; add noindex metadata/response handling without exposing gift data.
7. Auth pages currently have no explicit noindex metadata. The robots disallow prevents normal crawling of those paths, but a crawl block is not a reliable de-indexing mechanism for URLs already discovered elsewhere.
8. The current robots file blocks auth/customer/admin crawling, but robots.txt is public and is not an access-control mechanism. Authentication, server authorisation, RLS and private storage remain mandatory.
9. No explicit SEO CI checks were found in the inspected baseline. Canonical consistency, sitemap validity, robots directives, private-page indexability and public metadata are not yet regression-tested.
10. No production canonical hostname/domain is established in the inspected repository configuration. Do not invent canonical URLs, sitemap absolute URLs, verification tokens or public contact identity until the real domain and official details are confirmed.

## 4. PWA and search distinction

The manifest and installable PWA shell are useful product foundations, not a substitute for crawlable public HTML or a ranking guarantee. Private app screens should remain private and non-indexable; public discovery pages should remain accessible without sign-in. The app's internal authenticated experience is not expected to be indexed as public content.

## 5. Remediation sequence

1. Confirm the production canonical hostname and preferred www/non-www policy before emitting absolute canonical and sitemap URLs.
2. Add consistent noindex handling to reveal, authentication, customer, admin, checkout and other private/utility routes. Preserve guest gift reveal functionality; never place gift credentials or content in metadata.
3. Decide whether private routes should be crawlable solely so crawlers can observe noindex, or blocked for crawl efficiency after explicit de-indexing controls are in place. Never mistake robots disallow for privacy.
4. Create a valid XML sitemap from an allow-listed public-route registry only; add an absolute Sitemap directive after the domain is confirmed.
5. Add homepage and public-template canonical, Open Graph, social card and accurate JSON-LD metadata using the confirmed brand/domain details.
6. Build dedicated public Gifts, Surprises, Concierge, help and occasion pages with unique, helpful content and verified claims.
7. Add CI tests for rendered metadata, sitemap XML, robots policy, private-route noindex, canonical host consistency, links and accidental credential leakage.
8. Establish performance budgets and field monitoring for LCP, INP and CLS; review mobile rendering and accessibility.
9. Configure Search Console, Bing Webmaster Tools and privacy-conscious analytics only during approved production launch setup.

## 6. Acceptance status

- SEO architecture: specified in Stage 9.5.77.
- Baseline audit: completed in this stage.
- Technical SEO remediation: not yet implemented.
- Public content expansion: not yet implemented.
- Search-engine verification/measurement: not configured.
- Production readiness: not achieved.

No production deployment, domain verification, analytics activation or live account configuration occurred.


## 7. Initial safe indexing remediation

After the baseline findings were recorded:

- Added robots noindex/nofollow metadata to the guest recipient reveal page. Guest access remains available; this changes search indexing directives, not the reveal API or credential flow.
- Added robots noindex/nofollow metadata to all five current authentication pages: callback, forgot password, login, reset password and signup.
- Removed the /auth/ crawl block from robots.txt so compliant crawlers can fetch those pages and observe their explicit noindex directive.
- Kept /customer/ and /admin/ disallowed in robots.txt while their complete nested page inventory and deployment-level response-header policy remain to be audited. The crawl block is not a substitute for authentication or a final de-indexing guarantee.
- Did not add canonical or sitemap URLs because the production hostname is not confirmed.


## 8. Automated regression coverage

- Added tests/seo/seo-baseline.test.ts and .github/workflows/seo-baseline-tests.yml.
- The suite checks that the public homepage remains indexable and has meaningful title/description/H1 metadata; the recipient reveal and all current auth pages remain noindex/nofollow; robots.txt allows crawlers to observe those page-level directives while keeping customer/admin paths crawl-disallowed; and the PWA manifest retains the en-NG locale and root install scope.
- GitHub Actions run 50448194936 completed successfully at commit fd7b8b7b9581e5f27dbcae021fc0c362b511bb2a.
- This is baseline regression coverage, not a full SEO score, live crawler validation, sitemap test or production readiness sign-off.

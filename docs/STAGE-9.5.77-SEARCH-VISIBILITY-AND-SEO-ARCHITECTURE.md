# Stage 9.5.77 — Rewario Search Visibility and SEO Architecture

**Status:** Architecture specification and roadmap requirement  
**Scope:** Rewario public website, public product discovery pages and PWA entry points  
**Priority:** Foundational; must be considered before public launch and built into page templates  
**Non-goal:** No promise or guarantee of a particular ranking, traffic volume or search-engine placement.

## 1. Objective

Make Rewario technically discoverable, crawlable, understandable and competitive in organic search across major search engines, with a Nigeria-first content strategy and a structure that can expand to additional markets.

SEO is an engineering, product, content and operating discipline. A technically valid website cannot guarantee high rankings: search engines independently evaluate relevance, usefulness, competition, trust, authority, freshness and many other signals. The implementation must maximise controllable quality and provide measurement and continuous improvement.

## 2. Public discovery boundary

Build a clearly separated public web surface for search engines and people. Candidate indexable routes include:

- Rewario home, brand/about, contact, help and public trust/security information.
- Rewario Gifts: how digital value gifting works, recipient-selected redemption, occasions and sender/recipient guidance.
- Rewario Surprises: physical card-only gifting, delivery process, supported locations only when verified, and future enabled physical options.
- Gift Concierge explanation and useful gifting guides.
- Publicly available merchant/partner offer pages only where the offer is genuinely public, current and authorised.
- Original editorial resources answering real gifting questions and occasion-based search intent.

Public pages must be useful in their own right, have clear ownership and calls to action, and link naturally to relevant service journeys. Do not create doorway pages, keyword-stuffed pages, mass-generated near-duplicates, fabricated location pages, fake reviews or unverified availability/pricing claims.

## 3. Private and credential-protected routes

The following must not be exposed as public search content:

- Sign-in, sign-up, account, dashboard and admin surfaces.
- Gift creation drafts, checkout, payment return/session pages and private sender history.
- Recipient reveal pages and any page or response that could disclose protected gift content.
- Reveal PINs, redemption secrets, recipient personal data, addresses, phone numbers, private gift references or operational metadata.
- Private merchant, partner, staff and admin tools.

Use authentication and server-side authorisation as the security boundary. Add appropriate noindex/robots handling as defence-in-depth, but never rely on robots.txt or noindex to protect confidential data. Private APIs and storage must remain private regardless of indexing directives. Do not publish secret-bearing URLs, personalised private sitemaps or preview metadata.

## 4. Technical SEO acceptance requirements

### Rendering and crawlability
- Public pages must return meaningful, indexable HTML without requiring a search crawler to execute a client-only application before it can discover the page's primary content.
- Use server-side rendering, static generation or reliable pre-rendering according to the eventual hosting/framework architecture; preserve the existing app architecture until it is deliberately assessed.
- Primary copy, headings, links, canonical metadata and structured data must be present in the initial HTML response.
- Use semantic HTML, one clear page-level H1, logical heading hierarchy, descriptive anchor text and crawlable standard links.
- Provide useful HTTP status codes: real 404/410 for missing or retired pages, correct redirects, and no soft-404 pages.
- Avoid accidental crawler traps, infinite query variants, session-dependent canonical URLs and duplicate route variants.

### Metadata and URL governance
- Unique, accurate title and meta description for every indexable page.
- Correct canonical URL, stable human-readable slugs, consistent trailing-slash policy, HTTPS and one preferred hostname.
- Open Graph and social-sharing metadata with appropriate, optimised preview images.
- Explicit redirect map when URLs change; avoid redirect chains and loops.
- Page metadata must describe the actual page, not promise unsupported products, services, prices or locations.

### Discovery and indexing controls
- XML sitemap index with separate public-page/content/offer sitemaps as scale requires; include only canonical, indexable, successful URLs.
- Accurate lastmod only when substantive content changes.
- robots.txt should identify the sitemap and manage crawl access without being treated as an access-control system.
- Apply noindex to appropriate private, utility, duplicate or low-value pages; ensure pages intended for indexing are not accidentally blocked.
- Validate canonical, robots, sitemap, redirects and rendered HTML during CI and pre-launch checks.
- Support Google Search Console, Bing Webmaster Tools and other relevant webmaster verification through controlled deployment configuration. Never commit verification secrets or private tokens.

### Performance, mobile and accessibility
- Mobile-first responsive rendering, including low-bandwidth and mid-range Android devices common in the initial market.
- Monitor Core Web Vitals: LCP, INP and CLS; set internal performance budgets and investigate regressions.
- Optimise images (responsive sizes, modern formats, dimensions, compression and lazy loading below the fold); do not lazy-load the primary hero image by default when it harms LCP.
- Minimise render-blocking assets, unnecessary JavaScript, layout shifts and third-party scripts.
- Accessible semantic controls, keyboard support, visible focus, readable contrast, descriptive image alternatives and reduced-motion support.
- PWA installability, manifest, icons, service worker and app UX are important product qualities, but PWA status by itself does not guarantee higher organic rankings.

## 5. Structured data and entity clarity

Use valid JSON-LD only when it accurately reflects visible, current page content. Candidate types, where eligible and truthful, include Organization, WebSite, WebPage, BreadcrumbList, Article/BlogPosting, and relevant service or offer markup supported by the actual page and search-engine policies.

- Maintain consistent Rewario name, logo, canonical domain and official contact details.
- Do not invent ratings, reviews, prices, availability, delivery coverage, merchant relationships or awards.
- Do not add hidden structured-data content that users cannot see.
- Validate markup with official search-engine testing tools and monitor enhancement reports where available.
- Structured data can improve machine understanding and eligibility for rich results; it does not guarantee rich-result display or ranking.

## 6. Nigeria-first content and search strategy

Build content from genuine customer needs, not keyword volume alone:

- Research Nigerian gifting language, spelling, occasions, recipient intent and relevant regional terminology before writing.
- Prioritise useful topics around sending gifts, digital value gifts, recipient choice, physical greeting cards, birthday/anniversary/congratulations/appreciation gifting, corporate gifting and safe redemption.
- Create clear service explainer pages and practical guides that answer the full question, explain fees/processes transparently and link to the appropriate product journey.
- Use original photography/illustration and helpful examples; optimise descriptive filenames, alt text, captions and image context.
- Publish editorial content with named editorial responsibility, review/update dates where appropriate, factual sourcing and a correction process.
- Build genuine brand and partner authority through real partnerships, useful resources, PR and customer experience. Never buy or fabricate backlinks, reviews or testimonials.
- Add location-specific pages only for areas with verified operational coverage and unique useful information; no mass-produced city/state doorway pages.
- Expand to additional countries/languages only when service, support, pricing, legal requirements and content are genuinely localised. Use correct locale URLs and hreflang only when equivalent language/region pages exist.

## 7. Measurement and continuous improvement

Before public launch:
- Establish verified properties in Google Search Console and Bing Webmaster Tools.
- Submit the canonical sitemap and inspect representative public and private URLs.
- Configure privacy-conscious analytics and event measurement consistent with consent and applicable law.
- Record baseline indexed pages, impressions, clicks, query themes, crawl errors, Core Web Vitals and conversion paths.
- Define events for public-page engagement and progression into gift journeys without transmitting gift credentials or personal data.

After launch:
- Review indexing coverage, crawl errors, canonical selection, sitemap processing, structured-data errors and performance regularly.
- Monitor branded and non-branded queries, relevant Nigerian search intent, landing-page quality and conversion quality.
- Improve pages based on real search-console evidence and user questions; consolidate thin/duplicate content and retire stale pages cleanly.
- Keep a change log for major URL, template, content and structured-data changes.

## 8. Security, privacy and trust

- Never include recipient details, gift IDs that grant access, PINs, redemption secrets, authentication tokens, payment references or private content in titles, descriptions, JSON-LD, canonical URLs, sitemap entries, analytics events or social metadata.
- Do not expose private pages through static generation, build artefacts, caches, service-worker caches, CDN logs or public preview endpoints.
- Keep private/customer/admin routes network-only and authorised; SEO controls are not substitutes for RLS, Edge Function authorisation or private storage.
- Public trust pages must accurately describe payment, privacy, support and redemption processes. Do not claim certifications, licences or guarantees that Rewario has not obtained.

## 9. Delivery sequence

1. Audit existing routing, hosting, rendering mode, page templates, metadata, robots, sitemap, manifest and service-worker caching before changing frameworks or route structure.
2. Define a public/private route registry and canonical URL policy; add automated indexability and privacy assertions.
3. Build reusable metadata, semantic layout, canonical, Open Graph and structured-data helpers for public templates.
4. Implement crawlable public service/occasion/help pages with original, reviewed content.
5. Generate and validate sitemap/robots/redirect behaviour; verify private routes cannot leak content.
6. Establish performance budgets and CI checks for public page HTML, links, metadata, image dimensions and Core Web Vitals field monitoring.
7. Configure webmaster tools and analytics only during controlled launch setup, using user-approved production configuration.
8. Iterate on content, authority, technical health and conversion evidence after launch.

## 10. Acceptance discipline

SEO must be tracked independently across specified / audited / implemented / tested / integrated / measured / production-ready. A sitemap file alone, a meta tag on the homepage, a PWA manifest or a Lighthouse score does not constitute complete SEO.

No production domain verification, analytics activation, external account configuration, public deployment or customer-data processing is performed by this specification. Production setup remains a separate controlled action.

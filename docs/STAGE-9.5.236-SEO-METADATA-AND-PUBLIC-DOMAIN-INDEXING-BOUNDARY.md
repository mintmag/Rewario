# Stage 9.5.236 — SEO metadata and public-domain indexing boundary

## Implemented

- Added consistent Open Graph title, description, site name and website type metadata to the public homepage.
- Added a Twitter summary card declaration.
- Kept the Nigeria-first PWA locale and existing page-level noindex protections for authentication and guest gift reveal pages.
- Expanded crawler exclusions for customer, admin, supplier and merchant portal paths.
- Removed the obsolete one-byte `sitemap` placeholder.

## Deliberate canonical and sitemap hold

The linked Vercel project currently has SSO deployment protection enabled for its Vercel-hosted domains and has no configured public custom domain. A canonical URL or sitemap pointing at that protected host would mislead crawlers and could publish a non-public preview origin as Rewario's permanent address.

For that reason this stage deliberately does **not** add a canonical URL, `og:url`, or sitemap. Add those together only after a public custom domain is attached, verified and reachable without deployment authentication. At that point the sitemap should list only genuinely public, indexable pages; account, admin, partner and recipient reveal routes must stay excluded.

## Validation

- Extended SEO regression tests to enforce social metadata, portal crawl exclusions and the prohibition on hard-coding the SSO-protected Vercel host as canonical.
- The SEO test runs in GitHub Actions. This is code-only; no Vercel protection setting, domain, production deployment or hosted Supabase resource was changed.

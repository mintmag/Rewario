# Rewario Public-Facing Copy Standard

This is an internal editorial and product-quality rule for every public customer, recipient and partner-facing screen, email, notification, receipt and document.

## The rule

Public copy must sound like a polished, established Nigerian consumer brand speaking directly to a customer. It must explain the service, the customer's choices, what to do next, the price or status where relevant, and any information the customer genuinely needs.

Never publish the language of our internal planning discussions, product prompts, architecture, engineering tasks or implementation notes.

## Do not expose internal language

Avoid references to:
- AI prompts, assistant suggestions, model-generated copy or conversations used to define the product.
- APIs, backends, databases, migrations, Edge Functions, service boundaries, configuration, integration work or deployment.
- Supplier identities, procurement arrangements, internal merchant/supplier controls, sourcing or staff-only operations.
- Browser memory, tabs, object URLs, local capture internals, implementation limitations or engineering workarounds.
- Unfunded drafts, internal ledger mechanics, idempotency keys, provider failover, reconciliation machinery or technical approval processes.
- Statements such as "we are reserving space", "planned as", "working interface preview", "integration pending", "awaiting configuration", or "not yet wired up".

These details belong in internal engineering documentation, not in the customer experience.

## How to write service availability

When a service is not open:
- State it simply: "Coming soon", "Not available just yet", or "Checkout is temporarily unavailable".
- Tell the customer what they can do now, if anything.
- Do not imply a provider partnership, payment, booking, fulfilment or delivery is active when it is not.
- Do not expose why the service is unavailable unless a customer needs that reason to make a decision.
- Do not show active-looking forms or buttons that invite a transaction if the transaction cannot be completed. Disable them and label them clearly.

## Recording, privacy and security

Explain only what the customer needs to know. Voice notes and videos should be recorded or selected and attached directly to the gift, then played from the gift. Do not require customers to download a recording before attaching it. Give clear consent and credential-safety guidance without discussing internal implementation.

## Voice and tone

- Use direct, natural, concise language.
- Address the customer as "you".
- Prefer clear verbs and practical next steps.
- Avoid technical jargon, corporate filler and over-explaining.
- Do not expose internal roles, procurement details or operational workflows.
- Be truthful about availability and status. Never hide a material limitation or imply that a transaction succeeded when it did not.
- Use "Rewario" as the customer-facing brand; keep internal names and architecture out of public copy.

## Review checklist

Before a public page or message is committed, ask:
1. Does this sound like a real premium consumer brand?
2. Does it tell the customer what the service does and what they can do?
3. Is every unavailable feature clearly and honestly labelled?
4. Does it contain any wording copied from an internal prompt, discussion or implementation plan?
5. Does it reveal supplier, procurement, API, backend, database, browser or staff-only details?
6. Can technical error messages reach the customer? If so, replace them with helpful public wording and keep the technical detail in logs.

A page is not ready for public release until it passes this review.

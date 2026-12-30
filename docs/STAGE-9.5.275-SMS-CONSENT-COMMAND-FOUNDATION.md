# Stage 9.5.275 — SMS consent command foundation

- Added a provider-neutral classifier for standard inbound SMS opt-out keywords (STOP, STOP ALL, STOPALL, UNSUBSCRIBE, CANCEL, END, QUIT) and opt-in keywords (START, UNSTOP, SUBSCRIBE, RESUME).
- Matching is exact after Unicode normalization, whitespace normalization and trailing punctuation removal. Ordinary sentences containing words such as “stop” or “start” do not change consent.
- The helper accepts only message text. A future SMS provider adapter must authenticate the webhook, validate the provider account and sender identity, deduplicate provider events, then call the classifier and record the event in the existing channel/purpose consent ledger.
- No SMS provider, webhook, sender identity, secrets, customer-facing SMS preference controls or outbound SMS capability is activated by this foundation. SMS remains unavailable in the customer preference centre until a provider-specific, authenticated integration is completed.
- The helper is not a delivery authorization by itself; outbound SMS must use the shared purpose-scoped delivery evaluator and fail closed on preference lookup errors.

# Stage 9.5.211 — Shared bill preview validation

Added a pure shared validation contract for customer bill-request previews. It enforces an allow-list of electricity, television and internet categories; bounds customer/meter references and NGN amounts; validates electricity meter type; and accepts only syntactically safe optional provider/package codes.

The customer bill preview page now uses this contract before rendering its summary. The contract returns an immutable `preview_only` request descriptor. It does not call a biller, validate an account with a provider, collect payment, or report a bill as paid. Provider and package catalogues remain unavailable until partner approval and a separately reviewed integration are complete.

Regression tests cover the shared validator, page integration and no-provider/no-payment boundary. CI verification remains pending; no hosted Supabase migration, provider activation or production deployment is included.

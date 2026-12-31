# Stage 9.5.204 — Customer VTU data-catalogue integration

## Delivered

- Added a browser-side service that invokes the authenticated `vtu-data-bundles` Edge Function using GET.
- The customer Data tab now requests the current bundle catalogue only after a mobile network is selected.
- Bundle names, codes and NGN catalogue amounts are taken from the server response and validated before rendering.
- A request sequence guard prevents a slower response for an earlier network selection from replacing the currently selected network's catalogue.
- Empty catalogues and provider/configuration errors are displayed as unavailable states; no sample plans or fabricated prices are inserted.
- Customers can prepare a data request preview containing the selected network, number, provider-returned bundle and catalogue amount.

## Transaction boundary

- This stage is catalogue retrieval and preview only.
- It does not initiate `vtu-purchase`, reserve wallet credit, collect payment, call a provider from the browser, or claim that data has been delivered.
- VTpass sandbox credentials remain server-side. If they are not configured, the catalogue endpoint returns its existing unavailable response and the UI explains that state.
- Live VTpass access and production purchases remain disabled pending approval, sandbox validation, payment/reconciliation readiness and separate release approval.

## Verification

- Extended the existing airtime/data customer regression test to cover the catalogue service, network-scoped request, provider-supplied amount validation, accessible loading status and preview-only boundary.
- The shared CI workflow already syntax-checks JavaScript under `js/` and `customer/` and runs the airtime/data regression test.
- Supabase JavaScript documentation confirms `functions.invoke` supports the GET method. No Supabase changelog breaking change relevant to this GET invocation was identified.

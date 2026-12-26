Deno.test("consumer gift creation permanently uses Rewario Signature branding", async () => {
  const html = await Deno.readTextFile(new URL("../../customer/gifts/create.html", import.meta.url));
  const ui = await Deno.readTextFile(new URL("../../js/gift-create.js", import.meta.url));
  const parser = await Deno.readTextFile(new URL("../../supabase/functions/_shared/gift-creation.ts", import.meta.url));
  const endpoint = await Deno.readTextFile(new URL("../../supabase/functions/create-gift/index.ts", import.meta.url));
  if (!html.includes("fixed brand packaging, not a customer-selectable design")) throw new Error("Consumer gift page must state the fixed Rewario envelope identity.");
  for (const forbidden of ["gift-envelope-options", "envelopeDesignId", "envelope_design_id"]) {
    if (html.includes(forbidden) || ui.includes(forbidden) || parser.includes(forbidden)) throw new Error("Consumer gift flow must not expose customer-controlled envelope design: " + forbidden);
  }
  if (!endpoint.includes("Consumer Digital Gifts always use the Rewario Signature envelope") || !endpoint.includes("customer_selectable: false")) throw new Error("Server-side consumer gift creation must enforce the signature envelope.");
});

Deno.test("Security Command Centre is global Super Admin only and uses server-side evidence", async () => {
  const api = await Deno.readTextFile(new URL("../../supabase/functions/admin-security-command-centre/index.ts", import.meta.url));
  const page = await Deno.readTextFile(new URL("../../admin/security/index.html", import.meta.url));
  const ui = await Deno.readTextFile(new URL("../../admin/security/security.js", import.meta.url));
  const migration = await Deno.readTextFile(new URL("../../supabase/migrations/20261225210955_security_command_centre.sql", import.meta.url));
  for (const fragment of ["requireAuthenticatedUser", "getUserAuthorization", "authorization.isSuperAdmin", "requireRateLimit", "safeEventMetadata", "SAFE_METADATA_KEYS", 'from("security_events")', 'from("security_event_reviews").insert']) {
    if (!api.includes(fragment)) throw new Error("Security API is missing safeguard: " + fragment);
  }
  for (const fragment of ["security_alert_outbox", "security_event_reviews", "queue_super_admin_security_alerts", "security_event_reviews_immutable"]) {
    if (!migration.includes(fragment)) throw new Error("Security migration is missing: " + fragment);
  }
  if (!page.includes("Global Super Admin only") || !ui.includes("admin-security-command-centre") || !ui.includes("Provider transaction ID") || !ui.includes("Actor reference")) throw new Error("Security UI must use the protected Super Admin API and show investigation context.");
  if (migration.includes("GRANT SELECT ON TABLE public.security_events TO authenticated")) throw new Error("Security events must never be directly readable by ordinary authenticated users.");
});

Deno.test("Edge request failures generate security telemetry without trusting browser identity", async () => {
  const handler = await Deno.readTextFile(new URL("../../supabase/functions/_shared/edge-handler.ts", import.meta.url));
  const authApi = await Deno.readTextFile(new URL("../../supabase/functions/security-auth-event/index.ts", import.meta.url));
  const authUi = await Deno.readTextFile(new URL("../../js/auth.js", import.meta.url));
  const paystack = await Deno.readTextFile(new URL("../../supabase/functions/paystack-webhook/index.ts", import.meta.url));
  const flutterwave = await Deno.readTextFile(new URL("../../supabase/functions/flutterwave-webhook/index.ts", import.meta.url));
  const signalHelper = await Deno.readTextFile(new URL("../../supabase/functions/_shared/security-telemetry.ts", import.meta.url));
  for (const fragment of ["record_security_event", "privilege_escalation_attempt", "webhook_signature_failure", "rate_limit_exceeded", "suspicious_session", "service.auth.getUser"]) {
    if (!handler.includes(fragment)) throw new Error("Edge telemetry is missing: " + fragment);
  }
  for (const fragment of ["client_reported_auth", "requireAuthenticatedUser", "getRequestIpIdentifier", "record_security_event"]) {
    if (!authApi.includes(fragment)) throw new Error("Authentication telemetry is missing: " + fragment);
  }
  if (!authUi.includes("security-auth-event") || !authUi.includes("login_failure") || !authUi.includes('"login_failure", "password", email') || !authUi.includes("password_reset_requested")) throw new Error("Password and passkey sign-in outcomes must be sent to security telemetry.");
  for (const fragment of ["attempted_super_admin_login", "attempted_super_admin_reset_request", "password_reset_requested", "role.role_key !== \"customer\"", "SUPABASE_SERVICE_ROLE_KEY", "HMAC", "client_reported_auth"]) {
    if (!authApi.includes(fragment)) throw new Error("Super Admin login targeting detection is missing: " + fragment);
  }
  for (const [source, provider] of [[paystack, "paystack"], [flutterwave, "flutterwave"]]) {
    if (!source.includes("recordSecuritySignal") || !source.includes("signed_success_webhook_without_matching_rewario_payment") || !source.includes("is_payment_checkout_initialized")) {
      throw new Error(provider + " unmatched provider payment must create a Super Admin fraud signal.");
    }
  }
  if (!signalHelper.includes("reference_fingerprint") || signalHelper.includes("p_metadata: {") && signalHelper.includes("raw_reference")) {
    throw new Error("Payment anomaly telemetry must fingerprint references and never store raw references.");
  }
});

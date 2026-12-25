Deno.test("consumer gift creation permanently uses Rewario Signature branding", async () => {
  const html = await Deno.readTextFile(new URL("../../customer/gifts/create.html", import.meta.url));
  const ui = await Deno.readTextFile(new URL("../../js/gift-create.js", import.meta.url));
  const parser = await Deno.readTextFile(new URL("../../supabase/functions/_shared/gift-creation.ts", import.meta.url));
  const endpoint = await Deno.readTextFile(new URL("../../supabase/functions/create-gift/index.ts", import.meta.url));

  if (!html.includes("Every Rewario Gift arrives in the unmistakable Rewario envelope")) {
    throw new Error("Consumer gift page must state the fixed Rewario envelope identity.");
  }
  for (const forbidden of ["gift-envelope-options", "envelopeDesignId", "envelope_design_id"]) {
    if (html.includes(forbidden) || ui.includes(forbidden) || parser.includes(forbidden)) {
      throw new Error("Consumer gift flow must not expose customer-controlled envelope design: " + forbidden);
    }
  }
  if (!endpoint.includes("Consumer Digital Gifts always use the Rewario Signature envelope")) {
    throw new Error("Server-side consumer gift creation must enforce the signature envelope.");
  }
});

Deno.test("Security Command Centre is global Super Admin only and uses server-side evidence", async () => {
  const api = await Deno.readTextFile(new URL("../../supabase/functions/admin-security-command-centre/index.ts", import.meta.url));
  const page = await Deno.readTextFile(new URL("../../admin/security/index.html", import.meta.url));
  const ui = await Deno.readTextFile(new URL("../../admin/security/security.js", import.meta.url));
  const migration = await Deno.readTextFile(new URL("../../supabase/migrations/114_security_command_centre.sql", import.meta.url));

  for (const fragment of [
    "requireAuthenticatedUser",
    "getUserAuthorization",
    "authorization.isSuperAdmin",
    "requireRateLimit",
    'from("security_events")',
    'from("security_event_reviews").insert',
  ]) {
    if (!api.includes(fragment)) throw new Error("Security API is missing safeguard: " + fragment);
  }
  for (const fragment of ["security_alert_outbox", "security_event_reviews", "queue_super_admin_security_alerts", "security_event_reviews_immutable"]) {
    if (!migration.includes(fragment)) throw new Error("Security migration is missing: " + fragment);
  }
  if (!page.includes("Global Super Admin only") || !ui.includes("admin-security-command-centre")) {
    throw new Error("Security UI must use the protected Super Admin API.");
  }
  if (migration.includes("GRANT SELECT ON TABLE public.security_events TO authenticated")) {
    throw new Error("Security events must never be directly readable by ordinary authenticated users.");
  }
});

Deno.test("Edge request failures generate security telemetry without trusting browser identity", async () => {
  const handler = await Deno.readTextFile(new URL("../../supabase/functions/_shared/edge-handler.ts", import.meta.url));
  const authApi = await Deno.readTextFile(new URL("../../supabase/functions/security-auth-event/index.ts", import.meta.url));
  const authUi = await Deno.readTextFile(new URL("../../js/auth.js", import.meta.url));

  for (const fragment of ["record_security_event", "privilege_escalation_attempt", "webhook_signature_failure", "rate_limit_exceeded", "service.auth.getUser"]) {
    if (!handler.includes(fragment)) throw new Error("Edge telemetry is missing: " + fragment);
  }
  for (const fragment of ["client_reported_auth", "requireAuthenticatedUser", "getRequestIpIdentifier", "record_security_event"]) {
    if (!authApi.includes(fragment)) throw new Error("Authentication telemetry is missing: " + fragment);
  }
  if (!authUi.includes("security-auth-event") || !authUi.includes("login_failure")) {
    throw new Error("Password and passkey sign-in outcomes must be sent to security telemetry.");
  }
});

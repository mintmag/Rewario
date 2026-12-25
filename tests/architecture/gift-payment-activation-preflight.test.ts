Deno.test("gift checkout fails closed before any payment reservation when activation secrets are invalid", async () => {
  const paymentPath = new URL("../../supabase/functions/create-payment/index.ts", import.meta.url);
  const activationPath = new URL("../../supabase/functions/_shared/gift-activation.ts", import.meta.url);
  const payment = await Deno.readTextFile(paymentPath);
  const activation = await Deno.readTextFile(activationPath);

  const preflight = payment.indexOf("if (!isGiftActivationConfigurationReady())");
  const idempotency = payment.indexOf("beginIdempotentOperation");
  const reservation = payment.indexOf('service.rpc("reserve_digital_gift_payment"');
  if (preflight < 0 || idempotency < 0 || reservation < 0 ||
      preflight > idempotency || preflight > reservation) {
    throw new Error("Gift activation preflight must run before payment reservation or provider checkout.");
  }

  for (const secret of [
    "GIFT_CREDENTIAL_HASH_PEPPER",
    "GIFT_CREDENTIAL_ENCRYPTION_KEY",
    "GIFT_CREDENTIAL_ENCRYPTION_KEY_VERSION",
  ]) {
    if (!activation.includes(secret)) throw new Error(`Gift activation readiness omits ${secret}.`);
  }

  if (!payment.includes("Payment checkout has not been started.")) {
    throw new Error("Checkout preflight must clearly confirm that no payment was started.");
  }
  if (payment.includes("console.log") || payment.includes("console.error")) {
    throw new Error("Payment handler must not log credential secret values.");
  }
});

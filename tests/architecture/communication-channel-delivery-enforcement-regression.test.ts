Deno.test("human-approved support reply endpoints use shared purpose-scoped consent enforcement", async () => {
  const email = await Deno.readTextFile(new URL("../../supabase/functions/admin-communications-email-reply/index.ts", import.meta.url));
  const whatsapp = await Deno.readTextFile(new URL("../../supabase/functions/admin-communications-whatsapp-reply/index.ts", import.meta.url));
  for (const [name, source] of [["email", email], ["WhatsApp", whatsapp]] as const) {
    if (!source.includes("evaluateCommunicationDelivery")) throw new Error(name + " reply endpoint must call the shared consent evaluator.");
    if (!source.includes('purpose: "support"')) throw new Error(name + " reply endpoint must use support purpose only.");
    if (!source.includes('reason==="lookup_failed"')) throw new Error(name + " reply endpoint must fail closed on preference lookup errors.");
  }
});

Deno.test("essential recipient delivery remains separate from optional support and marketing consent", async () => {
  const recipient = await Deno.readTextFile(new URL("../../supabase/functions/send-recipient-notification/index.ts", import.meta.url));
  const payment = await Deno.readTextFile(new URL("../../supabase/functions/send-notification/index.ts", import.meta.url));
  for (const [name, source] of [["recipient", recipient], ["payment", payment]] as const) {
    if (source.includes("evaluateCommunicationDelivery")) throw new Error("Do not apply optional support/marketing suppression to essential " + name + " notices.");
  }
  if (!recipient.includes("recipient notification")) throw new Error("Expected the existing recipient delivery pipeline to remain present.");
  if (!payment.includes("payment_purpose")) throw new Error("Expected the existing payment notification pipeline to remain present.");
});

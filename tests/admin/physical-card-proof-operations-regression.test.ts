function includes(source: string, value: string, label: string) {
  if (!source.includes(value)) throw new Error(label + ": missing " + value);
}

Deno.test("staff physical-card proof preview is authorised, audited and short-lived", async () => {
  const view = await Deno.readTextFile("supabase/functions/admin-physical-card-proof-view/index.ts");
  includes(view, "requireAuthenticatedUser", "authenticated staff session");
  includes(view, '"manage_physical_card_catalogue"', "global production permission");
  includes(view, "requireRateLimit", "staff proof preview rate limit");
  includes(view, "createSignedUrl(revision.preview_file_reference, TTL_SECONDS)", "short-lived private preview URL");
  includes(view, 'category: "printing"', "printing audit category");
  includes(view, 'action: "viewed"', "append-only proof preview audit action");
  includes(view, "expires_in_seconds: TTL_SECONDS", "preview expiry returned to UI");
  if (view.includes("storage_path: revision.preview_file_reference") ||
      view.includes("preview_file_reference: revision.preview_file_reference")) {
    throw new Error("The admin preview endpoint must not expose private storage paths.");
  }
});

Deno.test("physical-card proof is built from the paid order snapshot without manual re-entry", async () => {
  const generator = await Deno.readTextFile("supabase/functions/generate-physical-card-proof/index.ts");
  const compositor = await Deno.readTextFile("supabase/functions/_shared/signature-card-compositor.ts");
  const renderer = await Deno.readTextFile("supabase/functions/render-signature-card/index.ts");
  includes(generator, "card_message,card_sender_display_name,card_recipient_display_name,card_personalisation_snapshot", "paid order personalisation lookup");
  includes(generator, "orderPersonalisation.card_dedication", "saved recipient dedication");
  includes(generator, 'eq("attachment_role", "recipient_portrait")', "automatic recipient portrait attachment lookup");
  includes(generator, "OUTSIDE SPREAD — BACK LEFT / FRONT RIGHT", "correct outside spread order");
  includes(generator, "INSIDE SPREAD — RECIPIENT LEFT / SENDER RIGHT", "correct inside spread order");
  includes(generator, "proofMessage", "saved sender message");
  includes(generator, "proofSenderName", "saved sender signature");
  includes(generator, "proofRecipientName", "saved recipient name");
  includes(generator, 'gift_code: side === "back" ? giftCode : null', "unique public order reference is embedded on the back cover");
  includes(compositor, "renderCode128BBarcode", "real Code 128 barcode is composed into the back artwork");
  includes(renderer, '"gift_code"', "trusted renderer accepts the internal gift code field");
  includes(generator, 'key !== "print_job_id"', "proof generation cannot accept manual content overrides");
  includes(generator, 'job.order.reveal_sender_identity === false', "anonymous sender preference is enforced server-side");
});

Deno.test("physical Surprise checkout stores optional recipient dedication for print production", async () => {
  const html = await Deno.readTextFile("customer/surprises/index.html");
  const js = await Deno.readTextFile("customer/surprises/surprises.js");
  const contract = await Deno.readTextFile("supabase/functions/_shared/surprise-creation.ts");
  const create = await Deno.readTextFile("supabase/functions/create-surprise-order/index.ts");
  const service = await Deno.readTextFile("js/services/surprise.service.js");
  includes(html, 'id="surprise-card-dedication"', "optional dedication field");
  includes(js, 'cardDedication: String(data.get("cardDedication") || "").trim()', "dedication included in order payload");
  includes(contract, '"card_dedication"', "dedication accepted by server contract");
  includes(create, "card_dedication: input.cardDedication ?? null", "dedication saved in immutable order snapshot");
  includes(service, "card_dedication: input.cardDedication", "dedication passed through the physical order service");
});


Deno.test("admin Surprises queue exposes safe print job state and audited proof actions", async () => {
  const endpoint = await Deno.readTextFile("supabase/functions/admin-surprise-orders/index.ts");
  const html = await Deno.readTextFile("admin/surprises.html");
  const js = await Deno.readTextFile("admin/surprises.js");
  includes(endpoint, "surprise_print_jobs", "print job lookup");
  includes(endpoint, "surprise_print_revisions", "latest proof revision lookup");
  includes(endpoint, "sender_review_status", "sender approval state");
  includes(js, 'invokeAdminFunction("generate-physical-card-proof"', "staff proof generation action");
  includes(js, 'invokeAdminFunction("admin-physical-card-proof-view"', "private proof preview action");
  includes(js, 'invokeAdminFunction("approve-physical-card-production"', "independent production approval action");
  includes(html, 'sandbox', "sandboxed proof preview frame");
  includes(html, "Proof generation and production approval are separate audited actions", "separate print production gates");
});

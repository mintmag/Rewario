function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

Deno.test("physical print supplier setup records evidence and keeps new options hidden", async () => {
  const endpoint = await Deno.readTextFile("supabase/functions/admin-physical-card-catalogue/index.ts");
  const html = await Deno.readTextFile("admin/physical-cards.html");
  const script = await Deno.readTextFile("admin/physical-cards.js");
  assert(endpoint.includes('body.action === "create_specification"'), "Admin must be able to create supplier specifications.");
  assert(endpoint.includes('body.action === "create_print_option"'), "Admin must be able to create supplier print options.");
  assert(endpoint.includes("supplier_evidence"), "Supplier identity and evidence must be stored with each record.");
  assert(endpoint.includes("production_ready: false"), "New specifications must not be treated as production-ready.");
  assert(endpoint.includes("is_customer_selectable: false, is_temporarily_unavailable: true"), "New print options must remain hidden and unavailable.");
  assert(endpoint.includes("Production readiness blocked: record the supplier"), "Production readiness must require recorded supplier evidence.");
  assert(html.includes('id="pc-create-spec-form"'), "The admin page must expose supplier specification intake.");
  assert(html.includes('id="pc-create-option-form"'), "The admin page must expose print-option intake.");
  assert(script.includes('action:"create_specification"') && script.includes('action:"create_print_option"'), "The admin forms must submit both setup actions.");
});

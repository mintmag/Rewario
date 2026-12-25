Deno.test("pricing proposals require an independent maker-checker decision", async () => {
  const [migration, submit, decide, page, script, config] = await Promise.all([
    Deno.readTextFile(new URL("../../migrations/075_pricing_rule_maker_checker.sql", import.meta.url)),
    Deno.readTextFile(new URL("../admin-pricing-changes/index.ts", import.meta.url)),
    Deno.readTextFile(new URL("../admin-pricing-decisions/index.ts", import.meta.url)),
    Deno.readTextFile(new URL("../../../admin/pricing/index.html", import.meta.url)),
    Deno.readTextFile(new URL("../../../admin/pricing/pricing.js", import.meta.url)),
    Deno.readTextFile(new URL("../../config.toml", import.meta.url)),
  ]);
  if (!migration.includes("reviewed_by <> requested_by")) throw new Error("Database must enforce maker-checker separation.");
  if (!migration.includes("FOR UPDATE")) throw new Error("Pricing decisions must lock the pending request.");
  if (!migration.includes("request_status = 'pending_approval'")) throw new Error("Only pending pricing requests may be decided.");
  if (!migration.includes("PHYSICAL_CARD_PRICING_REQUIRES_ALL_COMPONENTS")) throw new Error("Physical Surprise rules must require all eight approved pricing components.");
  if (!migration.includes("PHYSICAL_CARD_PRICING_USES_COMPONENT_TOTAL_ONLY")) throw new Error("Physical card base amounts must not be silently ignored.");
  if (!migration.includes("idx_pricing_rule_pending_code")) throw new Error("Concurrent duplicate pending rule codes must be fenced.");
  if (!migration.includes("PRICING_COMPONENT_UNAVAILABLE_AT_APPROVAL")) throw new Error("Component availability must be rechecked at approval.");
  if (!migration.includes("v_rule IS NULL") || !migration.includes("v_components IS NULL")) throw new Error("Null proposal payloads must be rejected.");
  if (!migration.includes("REVOKE ALL ON FUNCTION public.decide_pricing_rule_change")) throw new Error("Decision RPC must not be callable by clients.");
  if (!submit.includes('"manage_pricing"') || !decide.includes('"manage_pricing"')) throw new Error("Both pricing endpoints must enforce the pricing permission.");
  if (!submit.includes('"submit_pricing_rule_change"') || !decide.includes('"decide_pricing_rule_change"')) throw new Error("Pricing endpoints must use the transactional database RPCs.");
  if (!page.includes('content="noindex,nofollow,noarchive"')) throw new Error("Pricing administration must remain private.");
  if (!script.includes("admin-pricing-changes") || !script.includes("admin-pricing-decisions")) throw new Error("Pricing workspace must connect proposal and decision workflows.");
  if (!script.includes('baseInput.disabled = componentOnly')) throw new Error("Physical card proposals must not expose an ignored base amount.");
  if (!config.includes("[functions.admin-pricing-changes]\nverify_jwt = true") || !config.includes("[functions.admin-pricing-decisions]\nverify_jwt = true")) throw new Error("Pricing change endpoints must require JWT verification.");
});

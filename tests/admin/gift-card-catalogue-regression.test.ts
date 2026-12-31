function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

Deno.test("card-design administration enforces commercial rights and private storage", async () => {
  const endpoint = await Deno.readTextFile("supabase/functions/admin-gift-card-catalogue/index.ts");
  const page = await Deno.readTextFile("admin/gift-cards.html");
  const script = await Deno.readTextFile("admin/gift-cards.js");
  assert(endpoint.includes('requirePermission(user.id, "manage_gift_operations"'), "Card-design administration must require the global gift-operations permission.");
  assert(endpoint.includes('const BUCKET = "rewario-gift-designs-private"'), "Card artwork must use the dedicated private bucket.");
  assert(endpoint.includes("commercial_use_confirmed"), "Every upload must record commercial-use confirmation.");
  assert(endpoint.includes("rights_provenance"), "Rights basis, licensor and licence metadata must be audited against the uploaded asset.");
  assert(endpoint.includes("Publication blocked: no verified commercial-use provenance"), "Publication must fail closed without rights evidence.");
  assert(endpoint.includes('publication_status: "published", is_active: true'), "Publication must activate only through the audited admin action.");
  assert(endpoint.includes('is_active: false, updated_by: user.id'), "The admin workflow must support pausing a published design.");
  assert(page.includes('id="gc-upload-form"'), "The admin page must include the artwork upload workflow.");
  assert(page.includes('name="commercial_use_confirmed"'), "The admin page must require a commercial-use attestation.");
  assert(script.includes('"/functions/v1/admin-gift-card-catalogue"'), "The admin UI must call the protected server endpoint.");
});


Deno.test("card-design audit records the permission checked instead of assuming a global-admin role", async () => {
  const endpoint = await Deno.readTextFile("supabase/functions/admin-gift-card-catalogue/index.ts");
  assert(endpoint.includes('actor_role_snapshot: null'), "Audit must not falsely label every permitted actor as global admin.");
  assert(endpoint.includes('permission: "manage_gift_operations"'), "Audit must retain the permission used to authorise the action.");
});

Deno.test("card artwork publication requires an independent rights review", async () => {
  const endpoint = await Deno.readTextFile("supabase/functions/admin-gift-card-catalogue/index.ts");
  const page = await Deno.readTextFile("admin/gift-cards.js");
  assert(endpoint.includes('action === "review_asset"'), "A separate artwork review action must exist.");
  assert(endpoint.includes("uploadAudit.data.actor_user_id === user.id"), "An uploader must not approve their own artwork.");
  assert(endpoint.includes("gift_card_design_asset_reviewed"), "Publication must rely on a durable review audit record.");
  assert(endpoint.includes("independent administrator's approval"), "Publication must fail closed until an independent review is approved.");
  assert(page.includes("Review preview rights"), "Administrators must have a distinct review control.");
  assert(page.includes("asset.uploaded_by === currentUserId"), "The UI must prevent self-approval.");
});

Deno.test("artwork approval requires a separate reviewer and an evidence reference", async () => {
  const endpoint = await Deno.readTextFile("supabase/functions/admin-gift-card-catalogue/index.ts");
  const page = await Deno.readTextFile("admin/gift-cards.js");
  assert(endpoint.includes('body.evidence_reference.trim().length < 8'), "Review must cite evidence actually checked.");
  assert(endpoint.includes('assetDesign?.publication_status !== "draft"'), "Only draft preview assets may enter review.");
  assert(endpoint.includes('reviewResult.data.metadata.evidence_reference.trim().length < 8'), "Publication must fail closed without reviewer evidence.");
  assert(page.includes("contract, licence, ownership proof or internal approval reference"), "The admin UI must ask the reviewer for evidence.");
});

Deno.test("artwork audit history uses the live audit_logs timestamp column", async () => {
  const endpoint = await Deno.readTextFile("supabase/functions/admin-gift-card-catalogue/index.ts");
  assert(endpoint.includes('metadata,occurred_at'), "Audit history must select the live occurred_at column.");
  assert(endpoint.includes('.order("occurred_at", { ascending: true })'), "Artwork review history must be ordered by occurred_at.");
  assert(endpoint.includes('.order("occurred_at", { ascending: false })'), "Publication and uploader checks must use occurred_at ordering.");
  assert(!endpoint.includes('.order("created_at"'), "audit_logs does not expose created_at; do not query it.");
});

Deno.test("administrators can record either approval or rejection of artwork", async () => {
  const endpoint = await Deno.readTextFile("supabase/functions/admin-gift-card-catalogue/index.ts");
  const page = await Deno.readTextFile("admin/gift-cards.js");
  assert(endpoint.includes('!["approved","rejected"].includes(String(body.decision))'), "The backend must accept explicit approval and rejection decisions.");
  assert(page.includes('reviewAsset(asset, "approved")'), "The admin UI must expose approval.");
  assert(page.includes('reviewAsset(asset, "rejected")'), "The admin UI must expose rejection.");
});

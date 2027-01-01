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
  assert(endpoint.includes("Publication blocked: no recorded commercial-use provenance"), "Publication must fail closed without rights evidence.");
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
  assert(page.includes("Approve preview rights") && page.includes("Reject artwork"), "Administrators must have distinct approval and rejection controls.");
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

Deno.test("preview replacement retires prior active versions and preserves their audit history", async () => {
  const endpoint = await Deno.readTextFile("supabase/functions/admin-gift-card-catalogue/index.ts");
  const page = await Deno.readTextFile("admin/gift-cards.js");
  assert(endpoint.includes('select("id")\n        .eq("design_id", designId).eq("asset_role", "preview").eq("is_active", true)'), "Replacement must identify prior active preview assets.");
  assert(endpoint.includes('update({ is_active: false })'), "A successful replacement must retire the previous active preview.");
  assert(endpoint.includes("supersedes_asset_ids: role === \"preview\" ? supersededAssetIds : []"), "The new upload audit must link superseded preview asset IDs.");
  assert(endpoint.includes('update({ is_active: true })'), "If the new upload audit fails, the previous active preview versions must be restored.");
  assert(page.includes("Previous preview versions:"), "The admin catalogue must show retained prior preview versions.");
});

Deno.test("replacement approval is bound to the exact active preview asset", async () => {
  const endpoint = await Deno.readTextFile("supabase/functions/admin-gift-card-catalogue/index.ts");
  assert(endpoint.includes('.eq("storage_path", design.preview_storage_path)'), "Publication must match the design pointer to the exact uploaded asset path.");
  assert(endpoint.includes('.eq("is_active", true)'), "Publication must reject superseded inactive preview versions.");
  assert(endpoint.includes('.eq("target_id", preview.data.id)'), "Rights and review records must be scoped to the exact preview asset ID.");
});

Deno.test("preview replacement uses compare-and-set to prevent concurrent pointer swaps", async () => {
  const endpoint = await Deno.readTextFile("supabase/functions/admin-gift-card-catalogue/index.ts");
  assert(endpoint.includes('previewUpdate.is("preview_bucket", null)'), "A previously empty preview bucket must be matched explicitly.");
  assert(endpoint.includes('previewUpdate.eq("preview_bucket", previousPreviewBucket)'), "A non-empty preview bucket must match the previously read value.");
  assert(endpoint.includes('previewUpdate.is("preview_storage_path", null)'), "A previously empty preview path must be matched explicitly.");
  assert(endpoint.includes('previewUpdate.eq("preview_storage_path", previousPreviewPath)'), "A non-empty preview path must match the previously read value.");
  assert(endpoint.includes("The design preview could not be linked; the upload was rolled back."), "A stale concurrent replacement must fail closed.");
});


Deno.test("administrator artwork history exposes immutable upload and review audit events", async () => {
  const endpoint = await Deno.readTextFile("supabase/functions/admin-gift-card-catalogue/index.ts");
  const page = await Deno.readTextFile("admin/gift-cards.js");
  assert(endpoint.includes("version_history:"), "The admin API must return a version-specific audit timeline.");
  assert(endpoint.includes("rights_provenance: upload.metadata?.rights_provenance"), "The upload's recorded rights provenance must remain visible in its history.");
  assert(endpoint.includes("evidence_reference: entry.metadata?.evidence_reference"), "Every review event must retain its evidence reference.");
  assert(endpoint.includes("occurred_at: entry.occurred_at"), "Every history event must expose its recorded timestamp.");
  assert(page.includes("gc-asset-history"), "Administrators must be able to expand artwork version history.");
  assert(page.includes("entry.reason"), "The interface must show the reason for each upload or review.");
  assert(page.includes("entry.evidence_reference"), "The interface must show the review evidence reference.");
  assert(page.includes("retained version"), "Retired artwork must be explicitly labelled as retained, not deleted.");
});


Deno.test("catalogue retirement preserves artwork objects and has no administrator hard-delete action", async () => {
  const endpoint = await Deno.readTextFile("supabase/functions/admin-gift-card-catalogue/index.ts");
  assert(!endpoint.includes('action === "delete"'), "The catalogue API must not expose an artwork or design hard-delete action.");
  const archiveAt = endpoint.indexOf('} else {\n      const changed = await service.from("gift_card_designs").update({\n        publication_status: "archived"');
  assert(archiveAt >= 0, "Archive must use a state transition on the design record.");
  const archiveEnd = endpoint.indexOf('const logged = await audit', archiveAt);
  const archiveBlock = endpoint.slice(archiveAt, archiveEnd);
  assert(archiveBlock.includes('publication_status: "archived", is_active: false'), "Archive must deactivate and retain the design record.");
  assert(!archiveBlock.includes('gift_design_assets").delete'), "Archive must never delete artwork-version metadata.");
  assert(!archiveBlock.includes('storage.from('), "Archive must never delete private artwork objects.");
});


Deno.test("publication, pause and archive use compare-and-set state transitions", async () => {
  const endpoint = await Deno.readTextFile("supabase/functions/admin-gift-card-catalogue/index.ts");
  assert(endpoint.includes('.eq("publication_status", design.publication_status)'), "Publication must match the state read before validation.");
  assert(endpoint.includes('.eq("is_active", design.is_active)'), "Publication must match the previous active flag.");
  assert(endpoint.includes('.eq("publication_status", "published").eq("is_active", true)'), "Pause must only transition an active published design.");
  assert(endpoint.includes("The design changed during publication."), "A stale publication attempt must fail with a conflict.");
  assert(endpoint.includes("The design changed during archiving."), "A stale archive attempt must fail with a conflict.");
});

Deno.test("catalogue state changes are rolled back when their audit record cannot be confirmed", async () => {
  const endpoint = await Deno.readTextFile("supabase/functions/admin-gift-card-catalogue/index.ts");
  assert(endpoint.includes("if (logged.error) {\n      const previousStatus = design.publication_status;"), "Every state-changing action must retain the prior state for rollback.");
  assert(endpoint.includes("publication_status: previousStatus, is_active: previousActive"), "Rollback must restore both publication status and active state.");
  assert(endpoint.includes("The catalogue action was rolled back because its audit record could not be confirmed."), "The API must report an audit failure after restoring state.");
  assert(endpoint.includes("Manual administrator reconciliation is required."), "Failed compensation must explicitly require manual reconciliation.");
});


Deno.test("audit-failure compensation verifies that the previous catalogue state was restored", async () => {
  const endpoint = await Deno.readTextFile("supabase/functions/admin-gift-card-catalogue/index.ts");
  assert(endpoint.includes('.select("id").maybeSingle();\n      if (restore.error || !restore.data)'), "A zero-row rollback must not be reported as successful.");
  assert(endpoint.includes("The catalogue audit failed and the previous design state could not be restored automatically."), "A failed rollback must require manual reconciliation.");
});


Deno.test("catalogue action feedback is based on a fresh authoritative server read", async () => {
  const page = await Deno.readTextFile("admin/gift-cards.js");
  assert(page.includes("if (busy) return false;"), "A skipped overlapping refresh must not be mistaken for a successful state reload.");
  assert(page.includes("return true;") && page.includes("return false;"), "The refresh routine must report whether authoritative state was loaded.");
  assert(page.includes("const refreshed = await load();"), "State-changing actions must reload the catalogue after the server accepts the mutation.");
  assert(page.includes("its displayed status now reflects the server catalogue"), "The UI must only confirm displayed state after the authoritative reload.");
  assert(page.includes("current catalogue state could not be reloaded"), "A successful mutation followed by a failed refresh must be reported distinctly.");
});

Deno.test("catalogue administration prevents duplicate in-flight actions per design and asset", async () => {
  const page = await Deno.readTextFile("admin/gift-cards.js");
  assert(page.includes("const pendingActions = new Set();"), "The UI must track in-flight administrative actions.");
  assert(page.includes('const lockKey = "design:" + designId;'), "Publish, pause and archive must share one per-design lock.");
  assert(page.includes('const lockKey = "review:" + asset.id;'), "Artwork review must prevent duplicate submissions for the same asset.");
  assert(page.includes("pendingActions.delete(lockKey);"), "Action locks must always be released in finally blocks.");
});


Deno.test("failed artwork replacement restores the previous preview with compare-and-set protection", async () => {
  const endpoint = await Deno.readTextFile("supabase/functions/admin-gift-card-catalogue/index.ts");
  assert(endpoint.includes("async function restorePreviewAfterFailedUpload("), "Artwork replacement rollback must use one shared recovery routine.");
  assert(endpoint.includes('.eq("preview_bucket", BUCKET).eq("preview_storage_path", failedPreviewPath)'), "Rollback must only restore the pointer if it still references the failed upload.");
  assert(endpoint.includes("preview_bucket: previousPreviewBucket, preview_storage_path: previousPreviewPath"), "Rollback must restore the exact previously read pointer values, including nulls.");
  assert(endpoint.includes("(reactivated.data ?? []).length !== supersededAssetIds.length"), "Rollback must verify every superseded preview version was reactivated.");
  assert(endpoint.includes("retiredAgain.error || (retiredAgain.data ?? []).length !== supersededAssetIds.length"), "If a concurrent replacement wins, rollback must re-retire the old versions and verify that compensation.");
  assert(endpoint.includes("The newer preview was preserved; manual administrator reconciliation is required."), "A concurrent replacement must never be overwritten silently.");
});

Deno.test("both artwork replacement failure paths use the verified rollback routine", async () => {
  const endpoint = await Deno.readTextFile("supabase/functions/admin-gift-card-catalogue/index.ts");
  const calls = endpoint.match(/restorePreviewAfterFailedUpload\(service, designId, path, previousPreviewBucket, previousPreviewPath, supersededAssetIds\)/g) ?? [];
  assert(calls.length === 2, "Retirement failure and rights-audit failure must both use the shared rollback routine.");
});


Deno.test("draft creation and artwork upload prevent duplicate form submissions", async () => {
  const page = await Deno.readTextFile("admin/gift-cards.js");
  assert(page.includes('pendingActions.has("create-design")'), "The create-draft form must reject a second in-flight submission.");
  assert(page.includes('pendingActions.has("upload-artwork")'), "The artwork form must reject a second in-flight upload.");
  assert(page.includes('pendingActions.delete("create-design")'), "The create-draft lock must be released after success or failure.");
  assert(page.includes('pendingActions.delete("upload-artwork")'), "The artwork-upload lock must be released after success or failure.");
  assert(page.includes("submitButton.disabled = true;") && page.includes("submitButton.disabled = false;"), "Submit controls must be disabled while their request is in flight and restored in finally.");
  assert(page.includes("The artwork upload was accepted, but the catalogue could not be reloaded."), "A successful upload followed by a failed refresh must not be presented as fully confirmed.");
});


Deno.test("an artwork version can receive only one independent review decision", async () => {
  const endpoint = await Deno.readTextFile("supabase/functions/admin-gift-card-catalogue/index.ts");
  const reviewStart = endpoint.indexOf('if (action === "review_asset")');
  const publishStart = endpoint.indexOf('if (action === "publish" || action === "pause" || action === "archive")');
  const review = endpoint.slice(reviewStart, publishStart);
  assert(review.includes('const priorReview = await service.from("audit_logs").select("id")'), "The review endpoint must check whether this exact asset version already has a decision.");
  assert(review.includes('.eq("target_id", body.asset_id)'), "The prior-review check must be scoped to the exact asset.");
  assert(review.includes('if (priorReview.error) throw new Error("The existing artwork review state could not be verified.")'), "Review must fail closed when prior state cannot be read.");
  assert(review.includes("This artwork version has already been reviewed."), "A reviewed asset must not accept a second conflicting decision.");
});


Deno.test("database uniqueness prevents concurrent conflicting artwork review decisions", async () => {
  const endpoint = await Deno.readTextFile("supabase/functions/admin-gift-card-catalogue/index.ts");
  const migration = await Deno.readTextFile("supabase/migrations/20270101090000_unique_card_artwork_review_decision.sql");
  const reviewStart = endpoint.indexOf('if (action === "review_asset")');
  const publishStart = endpoint.indexOf('if (action === "publish" || action === "pause" || action === "archive")');
  const review = endpoint.slice(reviewStart, publishStart);
  assert(migration.includes("create unique index if not exists audit_logs_one_card_artwork_review_per_asset"), "The database must atomically allow only one successful review event per asset.");
  assert(migration.includes("action = 'gift_card_design_asset_reviewed'"), "The unique constraint must target review events only.");
  assert(review.includes('if (logged.error?.code === "23505")'), "A concurrent duplicate review must return a conflict instead of a server error.");
});

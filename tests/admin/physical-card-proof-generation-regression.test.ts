import { assert, assertStringIncludes } from "jsr:@std/assert@1";

const ROOT = new URL("../../", import.meta.url);
const read = (path: string) => Deno.readTextFile(new URL(path, ROOT));
Deno.test("private proof generation requires authenticated permission and paid eligible order", async () => {
  const source = await read("supabase/functions/generate-physical-card-proof/index.ts");
  assertStringIncludes(source, "requireAuthenticatedUser");
  assertStringIncludes(source, "manage_physical_card_catalogue");
  assertStringIncludes(source, 'job.order?.payment_status !== "paid"');
  assertStringIncludes(source, 'job.order?.includes_physical_card !== true');
});
Deno.test("proof artifacts are stored privately and never receive public URLs", async () => {
  const source = await read("supabase/functions/generate-physical-card-proof/index.ts");
  assertStringIncludes(source, 'public: false');
  assertStringIncludes(source, 'upsert: false');
  assertStringIncludes(source, 'rewario-physical-card-proofs-private');
  assertStringIncludes(source, 'contentType: "image/svg+xml"');
});
Deno.test("proof generation never approves or dispatches printing", async () => {
  const source = await read("supabase/functions/generate-physical-card-proof/index.ts");
  assertStringIncludes(source, 'revision_status: "submitted"');
  assertStringIncludes(source, 'approval_status: "pending"');
  assertStringIncludes(source, 'print_dispatch_enabled: false');
  assert(!/job_status:\s*["']queued["']/.test(source));
});
Deno.test("all three canonical card faces are rendered for the proof review", async () => {
  const source = await read("supabase/functions/generate-physical-card-proof/index.ts");
  assertStringIncludes(source, 'renderSide("front")');
  assertStringIncludes(source, 'renderSide("inside")');
  assertStringIncludes(source, 'renderSide("back")');
  assertStringIncludes(source, "preserveAspectRatio=\\"xMidYMid meet\\"");
  assertStringIncludes(source, "proofSheet([front, inside, back]");
});

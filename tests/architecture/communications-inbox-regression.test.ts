import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import assert from "node:assert/strict";

const migration = readFileSync("supabase/migrations/20261228230000_unified_communications_inbox.sql", "utf8");
const endpoint = readFileSync("supabase/functions/whatsapp-inbound-webhook/index.ts", "utf8");

describe("unified communications inbox security", () => {
  it("keeps conversation and message tables private to trusted server functions", () => {
    assert.match(migration, /ENABLE ROW LEVEL SECURITY/);
    assert.match(migration, /REVOKE ALL ON public\.communication_messages FROM PUBLIC, anon, authenticated/);
    assert.match(migration, /GRANT ALL ON public\.communication_messages TO service_role/);
  });
  it("verifies Meta's raw-body signature before parsing and persisting inbound messages", () => {
    const signatureCheck = endpoint.indexOf("verifySignature(raw");
    const parsePayload = endpoint.indexOf("JSON.parse");
    const persist = endpoint.indexOf('from("communication_conversations")');
    assert.ok(signatureCheck > -1 && signatureCheck < parsePayload);
    assert.ok(parsePayload < persist);
    assert.match(endpoint, /META_APP_SECRET/);
    assert.match(endpoint, /META_WHATSAPP_VERIFY_TOKEN/);
  });
  it("uses provider message IDs for duplicate suppression", () => {
    assert.match(endpoint, /onConflict: "provider_code,provider_message_id"/);
    assert.match(migration, /UNIQUE\(provider_code, provider_message_id\)/);
  });
});

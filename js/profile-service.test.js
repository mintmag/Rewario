import { createProfileService } from "./services/profile.service.js";

function makeClient({ user = { id: "user-123" }, profile = { id: "user-123" }, authError = null } = {}) {
  const calls = { selectedId: null, updatedId: null, changes: null };
  const supabase = {
    auth: { getUser: async () => ({ data: { user }, error: authError }) },
    from(table) {
      if (table !== "profiles") throw new Error("Unexpected table.");
      return {
        select() {
          return { eq(column, value) {
            if (column !== "id") throw new Error("Profile query must be scoped by id.");
            calls.selectedId = value;
            return { maybeSingle: async () => ({ data: profile, error: null }) };
          }};
        },
        update(changes) {
          calls.changes = changes;
          return { eq(column, value) {
            if (column !== "id") throw new Error("Profile update must be scoped by id.");
            calls.updatedId = value;
            return { select() {
              return { maybeSingle: async () => ({ data: { id: value, ...changes }, error: null }) };
            }};
          }};
        },
      };
    },
  };
  return { supabase, calls };
}

Deno.test("profile reads use the authenticated user from the injected client", async () => {
  const { supabase, calls } = makeClient();
  const service = createProfileService({ supabase });
  const result = await service.currentProfile();
  if (calls.selectedId !== "user-123" || result.id !== "user-123") throw new Error("Profile read was not scoped to the verified user.");
});

Deno.test("profile updates allow-list fields and ignore a submitted account id or role", async () => {
  const { supabase, calls } = makeClient();
  const service = createProfileService({ supabase });
  await service.updateProfile({
    id: "attacker-id", role: "super_admin", first_name: "Ada", last_name: "Okafor",
    display_name: "Ada", phone_e164: "08031234567", preferred_language: "en",
    time_zone: "Africa/Lagos",
  });
  if (calls.updatedId !== "user-123") throw new Error("Update was not scoped to the authenticated user.");
  if ("id" in calls.changes || "role" in calls.changes) throw new Error("Untrusted fields entered the update payload.");
  if (calls.changes.phone_e164 !== "+2348031234567") throw new Error("Nigerian phone was not normalized.");
});

Deno.test("profile service rejects malformed identity and phone inputs", async () => {
  const { supabase } = makeClient();
  const service = createProfileService({ supabase });
  for (const input of [
    { display_name: " ", phone_e164: "" },
    { display_name: "Ada", phone_e164: "12345" },
  ]) {
    let rejected = false;
    try { await service.updateProfile(input); } catch (error) {
      rejected = error instanceof TypeError;
    }
    if (!rejected) throw new Error("Invalid profile input was accepted.");
  }
});

Deno.test("profile service rejects unauthenticated updates", async () => {
  const { supabase } = makeClient({ user: null });
  const service = createProfileService({ supabase });
  let rejected = false;
  try { await service.updateProfile({ display_name: "Ada" }); } catch { rejected = true; }
  if (!rejected) throw new Error("Unauthenticated profile update was accepted.");
});

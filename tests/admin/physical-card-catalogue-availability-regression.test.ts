import { assertEquals, assertStringIncludes } from "https://deno.land/std@0.224.0/assert/mod.ts";

Deno.test("physical card catalogue supports audited temporary stock pause and resume", async () => {
  const migration = await Deno.readTextFile(new URL("../../supabase/migrations/093_physical_card_print_option_availability.sql", import.meta.url));
  const admin = await Deno.readTextFile(new URL("../../supabase/functions/admin-physical-card-catalogue/index.ts", import.meta.url));
  const listing = await Deno.readTextFile(new URL("../../supabase/functions/list-physical-card-catalogue/index.ts", import.meta.url));
  const ui = await Deno.readTextFile(new URL("../../admin/physical-cards.js", import.meta.url));
  assertStringIncludes(migration, "is_temporarily_unavailable");
  assertStringIncludes(migration, "print_option_paused");
  assertStringIncludes(migration, "print_option_resumed");
  assertStringIncludes(admin, "set_print_option_availability");
  assertStringIncludes(admin, "print_option_paused");
  assertStringIncludes(listing, '.eq("is_temporarily_unavailable", false)');
  assertStringIncludes(ui, "Pause availability");
  assertStringIncludes(ui, "Resume availability");
  assertStringIncludes(ui, "temporarily unavailable");
});

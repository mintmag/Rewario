import { assertEquals, assertThrows } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { buildRewardsCatalogueEligibility, serializeRewardsCatalogueItem } from "./rewards-catalogue.ts";

const base = {
  id: "9b2b2b2b-2b2b-4b2b-8b2b-2b2b2b2b2b2b", item_code: "AIRTIME_500",
  item_name: "₦500 Airtime", description: "Airtime reward", item_type: "airtime",
  points_cost: "1200", available_quantity: "4", country_code: "NG",
  starts_at: null, ends_at: null,
};

Deno.test("rewards catalogue exposes only safe public fields and evaluates availability", () => {
  const item = serializeRewardsCatalogueItem({ ...base, item_configuration: { supplier: "private" } }, 1);
  assertEquals(item.availability, "available");
  assertEquals(item.points_cost, "1200");
  assertEquals("item_configuration" in item, false);
  assertEquals("available_quantity" in item, false);
  assertEquals("monetary_value_minor" in item, false);
});

Deno.test("rewards catalogue marks stock, date and region restrictions", () => {
  assertEquals(serializeRewardsCatalogueItem({ ...base, available_quantity: "0" }, 1).availability, "out_of_stock");
  assertEquals(serializeRewardsCatalogueItem({ ...base, starts_at: "2099-01-01T00:00:00.000Z" }, 1).availability, "not_started");
  assertEquals(serializeRewardsCatalogueItem({ ...base, ends_at: "2000-01-01T00:00:00.000Z" }, 1).availability, "ended");
  assertEquals(serializeRewardsCatalogueItem({ ...base, country_code: "GH" }, 1).availability, "region_unavailable");
});

Deno.test("rewards catalogue eligibility is informational and never enables redemption", () => {
  const item = serializeRewardsCatalogueItem(base, 1);
  assertEquals(buildRewardsCatalogueEligibility({ account_status: "active", points_balance: "1500" }, item), {
    account_eligible: true, catalogue_available: true, points_sufficient: true,
    points_shortfall: "0", redemption_enabled: false,
  });
  assertEquals(buildRewardsCatalogueEligibility({ account_status: "suspended", points_balance: "100" }, item), {
    account_eligible: false, catalogue_available: true, points_sufficient: false,
    points_shortfall: "1100", redemption_enabled: false,
  });
});

Deno.test("rewards catalogue rejects malformed point costs and identifiers", () => {
  assertThrows(() => serializeRewardsCatalogueItem({ ...base, points_cost: "0" }, 1));
  assertThrows(() => serializeRewardsCatalogueItem({ ...base, item_code: "private code" }, 1));
});

Deno.test("Surprises delivery policy launches locally and reserves inter-state activation for the Global Super Admin", async () => {
  const migration = await Deno.readTextFile(new URL("../../supabase/migrations/20261226030000_global_surprise_delivery_policy.sql", import.meta.url));
  const endpoint = await Deno.readTextFile(new URL("../../supabase/functions/admin-surprise-delivery-policy/index.ts", import.meta.url));
  const adminHtml = await Deno.readTextFile(new URL("../../admin/surprises.html", import.meta.url));
  const adminJs = await Deno.readTextFile(new URL("../../admin/surprises.js", import.meta.url));
  for (const expected of [
    "same_state_only", "selected_inter_state_routes",
    "inter_state_delivery_enabled BOOLEAN NOT NULL DEFAULT FALSE",
    "surprise_delivery_route_rules", "surprise_delivery_policy_audit",
    "globally_approved", "maximum_business_days",
    "delivery_estimate_earliest_at", "delivery_estimate_latest_at",
  ]) {
    if (!migration.includes(expected)) throw new Error("Missing delivery-policy migration contract: " + expected);
  }
  if (!endpoint.includes('hasRole(user.id, "super_admin"') ||
      !endpoint.includes("operational_capacity_confirmed") ||
      !endpoint.includes("globally_approved: true") ||
      !endpoint.includes("official Rewario location registry")) {
    throw new Error("Only the Global Super Admin may authorise a route, and state codes must be validated.");
  }
  if (!adminHtml.includes("Global Super Admin") ||
      !adminHtml.includes("operational capacity") ||
      !adminJs.includes("admin-surprise-delivery-policy")) {
    throw new Error("Global delivery policy controls are missing from the Surprises administration page.");
  }
});


Deno.test("Surprises checkout revalidates approved routes and calculates estimates from configured state calendars", async () => {
  const resolver = await Deno.readTextFile(new URL("../../supabase/functions/_shared/surprise-delivery.ts", import.meta.url));
  const cardOrder = await Deno.readTextFile(new URL("../../supabase/functions/create-surprise-order/index.ts", import.meta.url));
  const productOrder = await Deno.readTextFile(new URL("../../supabase/functions/create-surprise-product-order/index.ts", import.meta.url));
  const productContract = await Deno.readTextFile(new URL("../../supabase/functions/_shared/surprise-product-order.ts", import.meta.url));
  const quoteEndpoint = await Deno.readTextFile(new URL("../../supabase/functions/quote-surprise-delivery/index.ts", import.meta.url));
  const calendarEndpoint = await Deno.readTextFile(new URL("../../supabase/functions/admin-surprise-delivery-calendar/index.ts", import.meta.url));
  const zonesEndpoint = await Deno.readTextFile(new URL("../../supabase/functions/admin-surprise-delivery-zones/index.ts", import.meta.url));
  const calendarMigration = await Deno.readTextFile(new URL("../../supabase/migrations/20261226040000_surprise_delivery_calendar_and_quote.sql", import.meta.url));
  for (const expected of [
    "surprise_delivery_state_schedules", "surprise_delivery_calendar_exceptions",
    "order_cutoff_local", "working_days", "addBusinessDays",
    "capacity_status", "globally_approved", "same_state_delivery_enabled",
  ]) {
    if (!resolver.includes(expected) && !calendarMigration.includes(expected)) {
      throw new Error("Missing delivery-estimate control: " + expected);
    }
  }
  if (!resolver.includes("an unlisted town is not a separate launch gate") ||
      !resolver.includes("const resolvedCity = city.data ??")) {
    throw new Error("A delivery town absent from the directory must still use state-wide coverage and address-level delivery details.");
  }
  if (!resolver.includes("const statewideZones = zones.filter") ||
      !resolver.includes("const statewideSchedule = schedules.find((row: any) => row.city_code === \"*\")") ||
      !resolver.includes("Statewide delivery operations are not yet configured")) {
    throw new Error("A city-only delivery zone or calendar must never activate physical service for only part of a state.");
  }
  if (!resolver.includes("activeRoutes.length > 1") ||
      !resolver.includes("must select a single active fulfilment route")) {
    throw new Error("Inter-state quotes must fail closed when more than one dispatch origin is active for the destination.");
  }
  if (!cardOrder.includes("resolveSurpriseDeliveryQuote") ||
      !productOrder.includes("resolveSurpriseDeliveryQuote") ||
      !quoteEndpoint.includes("resolveSurpriseDeliveryQuote")) {
    throw new Error("Both physical order types and checkout quotes must use the trusted delivery resolver.");
  }
  if (productContract.includes("preferred_delivery_date") || productContract.includes("preferredDeliveryDate")) {
    throw new Error("The customer contract must not accept a preferred delivery date.");
  }
  if (!calendarEndpoint.includes('hasRole(user.id, "super_admin"') ||
      !calendarEndpoint.includes("calendar_updated") ||
      !calendarEndpoint.includes("exception_date") || !zonesEndpoint.includes("capacity_confirmed") || !zonesEndpoint.includes("local_capacity_updated")) {
    throw new Error("Global Super Admin calendar and holiday governance is missing.");
  }
});

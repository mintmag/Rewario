import { ValidationError } from "./validation.ts";

type DeliveryQuoteInput = { countryCode?: unknown; state?: unknown; city?: unknown };

function locationText(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim().length < 2 || value.trim().length > 100) {
    throw new ValidationError("Enter the recipient's " + label + ".");
  }
  return value.trim();
}

function dateParts(date: string): { year: number; month: number; day: number } {
  const [year, month, day] = date.split("-").map(Number);
  return { year, month, day };
}

function addCalendarDay(date: string): string {
  const p = dateParts(date);
  const d = new Date(Date.UTC(p.year, p.month - 1, p.day + 1));
  return d.toISOString().slice(0, 10);
}

function weekday(date: string): number {
  const p = dateParts(date);
  const day = new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay();
  return day === 0 ? 7 : day;
}

function localParts(now: Date, timezone: string) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(now);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return { date: get("year") + "-" + get("month") + "-" + get("day"), time: get("hour") + ":" + get("minute") };
}

function addBusinessDays(start: string, count: number, workingDays: number[], exceptions: Map<string, boolean>): string {
  let cursor = start;
  let remaining = count;
  let guard = 0;
  while (remaining > 0 && guard < 550) {
    cursor = addCalendarDay(cursor);
    const override = exceptions.get(cursor);
    const isWorking = override === undefined ? workingDays.includes(weekday(cursor)) : override;
    if (isWorking) remaining--;
    guard++;
  }
  if (remaining > 0) throw new Error("The configured delivery calendar could not produce an estimate.");
  return cursor;
}

export async function resolveSurpriseDeliveryQuote(service: any, input: DeliveryQuoteInput, now = new Date()) {
  const countryCode = typeof input.countryCode === "string" ? input.countryCode.trim().toUpperCase() : "NG";
  if (!/^[A-Z]{2}$/.test(countryCode)) throw new ValidationError("Choose a valid delivery country.");
  const stateInput = locationText(input.state, "state");
  const cityInput = locationText(input.city, "city or town");

  const country = await service.from("countries").select("id,iso2").eq("iso2", countryCode).eq("is_active", true).maybeSingle();
  if (country.error || !country.data) throw new ValidationError("This delivery country is not active in Rewario.");
  const state = await service.from("states").select("id,code,name").eq("country_id", country.data.id).eq("is_active", true).ilike("name", stateInput).maybeSingle()
    .then(async (result: any) => {
      if (result.data || result.error) return result;
      return await service.from("states").select("id,code,name").eq("country_id", country.data.id).eq("is_active", true).eq("code", stateInput.toUpperCase()).maybeSingle();
    });
  if (state.error || !state.data) throw new ValidationError("That state or region is not in Rewario's location directory.");
  const launchResult = await service.rpc("get_state_customer_launch_status", {
    p_country_code: countryCode,
    p_state_code: state.data.code,
  });
  if (launchResult.error || !launchResult.data || launchResult.data.available !== true) {
    throw new ValidationError("Rewario Surprises is not yet available in " + state.data.name + ". Statewide digital redemption and physical fulfilment must both be approved before launch.");
  }
  // The recipient supplies a real delivery town/address. The directory match
  // enriches discovery, but an unlisted town is not a separate launch gate.
  const city = await service.from("cities").select("id,name,slug").eq("state_id", state.data.id).eq("is_active", true).ilike("name", cityInput).maybeSingle();
  if (city.error) throw new Error("Delivery city metadata could not be checked.");
  const resolvedCity = city.data ?? {
    id: null,
    name: cityInput,
    slug: cityInput.toLowerCase().replace(/[^\p{L}\p{M}0-9]+/gu, "-").replace(/^-|-$/g, ""),
  };

  const policyResult = await service.from("surprise_delivery_policy_settings").select("*").eq("country_code", countryCode).maybeSingle();
  if (policyResult.error || !policyResult.data) throw new ValidationError("Surprises delivery policy is not configured for this country.");
  const policy = policyResult.data;
  let routeType: "same_state" | "inter_state" = "same_state";
  let routeId: string | null = null;
  let feeMinor: number | null = null;
  let currencyCode = countryCode === "NG" ? "NGN" : null;
  let minimumDays: number | null = null;
  let maximumDays: number | null = null;
  let routeSnapshot: Record<string, unknown> = {};

  const zoneResult = await service.from("surprise_delivery_zones")
    .select("id,zone_code,zone_name,state_code,city_code,zone_status,delivery_zone_options:surprise_delivery_zone_options!inner(id,zone_fee_adjustment_minor,is_available,capacity_confirmed,delivery_option:surprise_delivery_options!inner(id,option_code,option_name,option_status,currency_code,base_fee_minor,minimum_delivery_days,maximum_delivery_days))")
    .eq("country_code", countryCode).eq("state_code", state.data.code).eq("zone_status", "active")
    .eq("delivery_zone_options.is_available", true).eq("delivery_zone_options.capacity_confirmed", true).eq("delivery_zone_options.delivery_option.option_status", "active");
  if (zoneResult.error) throw new Error("Local delivery coverage could not be verified.");
  // A null/empty city code and the explicit "*" code both represent
  // statewide operating coverage. City-specific zones remain optional
  // operational overrides; they are not separate customer launch gates.
  const zones = (zoneResult.data ?? []).filter((zone: any) => {
    const cityCode = typeof zone.city_code === "string" ? zone.city_code.trim() : "";
    if (!cityCode || cityCode === "*") return true;
    return [resolvedCity.slug, resolvedCity.name, resolvedCity.id]
      .some((value) => String(value).toLowerCase() === cityCode.toLowerCase());
  });
  // Customer availability is established by a statewide zone. City zones
  // may refine internal operations, but cannot independently launch service
  // in one town while the rest of the state is not covered.
  const statewideZones = zones.filter((zone: any) => {
    const cityCode = typeof zone.city_code === "string" ? zone.city_code.trim() : "";
    return !cityCode || cityCode === "*";
  });
  const localOption = policy.same_state_delivery_enabled === true ? statewideZones.flatMap((zone: any) => (zone.delivery_zone_options ?? []).map((link: any) => ({ zone, link })))
    .sort((a: any, b: any) => Number(a.link.delivery_option.minimum_delivery_days ?? 999) - Number(b.link.delivery_option.minimum_delivery_days ?? 999))[0] : undefined;

  if (localOption) {
    const option = localOption.link.delivery_option;
    feeMinor = Math.max(0, Number(option.base_fee_minor ?? 0) + Number(localOption.link.zone_fee_adjustment_minor ?? 0));
    currencyCode = String(option.currency_code ?? currencyCode ?? "NGN").trim();
    minimumDays = option.minimum_delivery_days === null ? null : Number(option.minimum_delivery_days);
    maximumDays = option.maximum_delivery_days === null ? null : Number(option.maximum_delivery_days);
    routeSnapshot = { zone_code: localOption.zone.zone_code, delivery_option_code: option.option_code };
  } else if (policy.inter_state_delivery_enabled === true && policy.policy_mode === "selected_inter_state_routes") {
    const routeResult = await service.from("surprise_delivery_route_rules").select("*")
      .eq("country_code", countryCode).eq("route_type", "inter_state")
      .eq("destination_state_code", state.data.code).eq("route_status", "active")
      .eq("capacity_status", "available").eq("globally_approved", true)
      .order("minimum_business_days", { ascending: true }).limit(50);
    if (routeResult.error) throw new Error("Inter-state delivery routes could not be verified.");
    const activeRoutes = (routeResult.data ?? []).filter((route: any) =>
      (!route.effective_from || Date.parse(route.effective_from) <= now.getTime()) &&
      (!route.effective_until || Date.parse(route.effective_until) > now.getTime()));
    if (activeRoutes.length > 1) {
      throw new ValidationError("More than one approved dispatch route currently serves " + state.data.name + ". Rewario operations must select a single active fulfilment route before accepting this order.");
    }
    const activeRoute = activeRoutes[0];
    if (activeRoute) {
      routeType = "inter_state";
      routeId = activeRoute.id;
      feeMinor = activeRoute.delivery_fee_minor === null ? null : Number(activeRoute.delivery_fee_minor);
      currencyCode = String(activeRoute.currency_code ?? "NGN").trim();
      minimumDays = activeRoute.minimum_business_days === null ? null : Number(activeRoute.minimum_business_days);
      maximumDays = activeRoute.maximum_business_days === null ? null : Number(activeRoute.maximum_business_days);
      routeSnapshot = { origin_state_code: activeRoute.origin_state_code, destination_state_code: state.data.code, route_rule_id: routeId };
    }
  }

  if (!localOption && !routeId) {
    throw new ValidationError("Rewario Surprises delivery is not currently available in " + resolvedCity.name + ", " + state.data.name + ". We cannot accept this physical delivery location yet.");
  }

  if (feeMinor !== null && (!Number.isSafeInteger(feeMinor) || feeMinor < 0)) {
    throw new ValidationError("The configured delivery charge is outside the supported pricing range. Rewario must review this route.");
  }

  const scheduleResult = await service.from("surprise_delivery_state_schedules").select("*")
    .eq("country_code", countryCode).eq("state_code", state.data.code).eq("schedule_status", "active")
    .in("city_code", [resolvedCity.slug, "*"]);
  if (scheduleResult.error) throw new Error("The local delivery calendar could not be checked.");
  const schedules = scheduleResult.data ?? [];
  // A city-specific calendar overrides the state-wide fallback. The city code
  // represents the whole activated city, not individual streets or districts.
  const statewideSchedule = schedules.find((row: any) => row.city_code === "*") ?? null;
  if (!statewideSchedule) {
    throw new ValidationError("Statewide delivery operations are not yet configured for " + state.data.name + ". Rewario cannot accept this physical delivery location yet.");
  }
  const schedule = schedules.find((row: any) => row.city_code === resolvedCity.slug)
    ?? statewideSchedule;
  let earliestDate: string | null = null;
  let latestDate: string | null = null;
  let estimateStatus = "pending_operational_review";
  let timezone = schedule?.timezone_name ?? null;

  if (schedule && minimumDays !== null && maximumDays !== null && Number.isSafeInteger(minimumDays) && Number.isSafeInteger(maximumDays)) {
    try {
      const local = localParts(now, schedule.timezone_name);
      let start = local.date;
      if (local.time >= String(schedule.order_cutoff_local).slice(0, 5)) start = addCalendarDay(start);
      const exceptionResult = await service.from("surprise_delivery_calendar_exceptions")
        .select("exception_date,is_working_day,city_code").eq("country_code", countryCode).eq("state_code", state.data.code)
        .in("city_code", ["*", resolvedCity.slug])
        .gte("exception_date", start).lte("exception_date", addBusinessDays(start, Number(schedule.preparation_maximum_business_days) + maximumDays + 45, schedule.working_days, new Map()));
      if (exceptionResult.error) throw new Error("Calendar exceptions could not be loaded.");
      const exceptions = new Map<string, boolean>();
      // Apply state-wide exceptions first; a city-specific exception wins.
      for (const row of (exceptionResult.data ?? []).filter((item: any) => item.city_code === "*")) {
        exceptions.set(String(row.exception_date), row.is_working_day === true);
      }
      for (const row of (exceptionResult.data ?? []).filter((item: any) => item.city_code === resolvedCity.slug)) {
        exceptions.set(String(row.exception_date), row.is_working_day === true);
      }
      const workingDays = (schedule.working_days as number[]).map(Number);
      const prepMin = Number(schedule.preparation_minimum_business_days);
      const prepMax = Number(schedule.preparation_maximum_business_days);
      earliestDate = addBusinessDays(addBusinessDays(start, prepMin, workingDays, exceptions), minimumDays, workingDays, exceptions);
      latestDate = addBusinessDays(addBusinessDays(start, prepMax, workingDays, exceptions), maximumDays, workingDays, exceptions);
      estimateStatus = "estimated";
    } catch {
      earliestDate = null;
      latestDate = null;
      estimateStatus = "pending_operational_review";
    }
  }

  return {
    available: true,
    country_code: countryCode,
    state_code: state.data.code,
    state_name: state.data.name,
    city_name: resolvedCity.name,
    route_type: routeType,
    route_rule_id: routeId,
    estimate_status: estimateStatus,
    earliest_delivery_date: earliestDate,
    latest_delivery_date: latestDate,
    timezone,
    delivery_fee_minor: feeMinor,
    currency_code: currencyCode,
    policy_version: Number(policy.policy_version ?? 1),
    policy_snapshot: { policy_mode: policy.policy_mode, policy_version: Number(policy.policy_version ?? 1), route: routeSnapshot, estimate_status: estimateStatus },
    message: estimateStatus === "estimated"
      ? "This is an estimated delivery window. Rewario will confirm it after operational review."
      : "Delivery coverage is available, but the delivery calendar is not fully configured. Rewario must confirm the delivery window before payment.",
  };
}

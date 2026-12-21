import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { requirePermission } from "../_shared/permissions.ts";
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { getUserRateLimitIdentifier, requireRateLimit } from "../_shared/rate-limit.ts";
import { successResponse } from "../_shared/response.ts";

const POLICY = { name: "admin-pricing-read", limit: 60, windowSeconds: 900 };
const handler = createEdgeHandler(async (request, context) => {
  const userClient = createSupabaseUserClient(request);
  const user = await requireAuthenticatedUser(request, userClient);
  const service = createSupabaseServiceRoleClient();
  await requirePermission(user.id, "manage_pricing", service, { scopeType: "global", scopeId: "*" });
  await requireRateLimit({ policy: POLICY, identifier: getUserRateLimitIdentifier(user.id), store: createSupabaseRateLimitStore(service) });

  const [categoriesResult, rulesResult, availableComponentsResult] = await Promise.all([
    service.from("pricing_categories").select("id,category_code,category_name,description,service_type,is_active").order("category_name").limit(100),
    service.from("pricing_rules").select("id,rule_code,rule_name,description,category_id,country_code,state_code,city_code,currency_code,pricing_method,base_amount_minor,percentage_rate,minimum_amount_minor,maximum_amount_minor,priority,valid_from,valid_until,is_active,created_at,updated_at").order("priority", { ascending: true }).order("created_at", { ascending: false }).limit(200),
    service.from("pricing_components").select("id,component_code,component_name,component_type,calculation_method,is_customer_visible,is_taxable,is_active").eq("is_active", true).in("calculation_method", ["fixed","per_unit"]).order("component_name").limit(200),
  ]);
  if (categoriesResult.error || rulesResult.error || availableComponentsResult.error) throw new Error("Pricing configuration could not be loaded.");
  const rules = rulesResult.data || [];
  const ruleIds = rules.map((rule) => rule.id);
  let ruleComponents: Record<string, unknown>[] = [];
  if (ruleIds.length) {
    const { data, error } = await service.from("pricing_rule_components")
      .select("id,pricing_rule_id,component_id,calculation_order,amount_minor,percentage_rate,minimum_amount_minor,maximum_amount_minor,is_mandatory,is_active")
      .in("pricing_rule_id", ruleIds).order("calculation_order", { ascending: true }).limit(2000);
    if (error) throw new Error("Pricing components could not be loaded.");
    ruleComponents = data || [];
  }
  const componentIds = [...new Set(ruleComponents.map((item) => String(item.component_id)))];
  let components: Record<string, unknown>[] = [];
  if (componentIds.length) {
    const { data, error } = await service.from("pricing_components")
      .select("id,component_code,component_name,component_type,calculation_method,is_customer_visible,is_taxable,is_active")
      .in("id", componentIds).limit(500);
    if (error) throw new Error("Pricing component details could not be loaded.");
    components = data || [];
  }
  const categoryById = new Map((categoriesResult.data || []).map((item) => [item.id, item]));
  const componentById = new Map(components.map((item) => [item.id, item]));
  const componentsByRule = new Map<string, Record<string, unknown>[]>();
  for (const item of ruleComponents) {
    const key = String(item.pricing_rule_id);
    const list = componentsByRule.get(key) || [];
    const component = componentById.get(String(item.component_id));
    if (component) list.push({
      id: item.id,
      componentId: item.component_id,
      code: component.component_code,
      name: component.component_name,
      type: component.component_type,
      calculationMethod: component.calculation_method,
      amountMinor: String(item.amount_minor),
      percentageRate: item.percentage_rate,
      calculationOrder: item.calculation_order,
      mandatory: item.is_mandatory,
      active: item.is_active && component.is_active,
      customerVisible: component.is_customer_visible,
      taxable: component.is_taxable,
    });
    componentsByRule.set(key, list);
  }
  const versionsResult = ruleIds.length ? await service.from("pricing_rule_versions").select("pricing_rule_id,version_number,change_action,recorded_at").in("pricing_rule_id", ruleIds).order("version_number", { ascending: false }).limit(2000) : { data: [], error: null };
  if (versionsResult.error) throw new Error("Pricing history could not be loaded.");
  const latestVersion = new Map<string, number>();
  for (const version of versionsResult.data || []) if (!latestVersion.has(version.pricing_rule_id)) latestVersion.set(version.pricing_rule_id, version.version_number);
  const output = rules.map((rule) => ({
    ...rule,
    currentVersion: latestVersion.get(rule.id) || 0,
    category: categoryById.get(rule.category_id) || null,
    components: componentsByRule.get(rule.id) || [],
  }));
  return successResponse({
    generatedAt: new Date().toISOString(),
    categories: categoriesResult.data || [],
    availableComponents: availableComponentsResult.data || [],
    rules: output,
    summary: {
      totalRules: output.length,
      activeRules: output.filter((rule) => rule.is_active).length,
      inactiveRules: output.filter((rule) => !rule.is_active).length,
      activeCategories: (categoriesResult.data || []).filter((category) => category.is_active).length,
    },
  }, "Pricing configuration loaded.", { requestId: context.requestId, cacheControl: "no-store" });
}, { functionName: "admin-pricing", allowedMethods: ["GET"] });
Deno.serve(handler);

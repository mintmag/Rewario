import { assert } from "https://deno.land/std@0.224.0/assert/mod.ts";

const policy = await Deno.readTextFile("docs/STAGE-9.5.243-PROGRESSIVE-PARTNER-ONBOARDING-PILOT-POLICY.md");
const terms = await Deno.readTextFile("partner-pilot-terms.html");
const supplierHtml = await Deno.readTextFile("admin/suppliers/index.html");
const migration = await Deno.readTextFile("supabase/migrations/20261226060000_progressive_partner_pilot_participation.sql");
const merchant = await Deno.readTextFile("supabase/functions/admin-merchant-agreements/index.ts");
const supplier = await Deno.readTextFile("supabase/functions/admin-supplier-agreements/index.ts");
const supplierOnboarding = await Deno.readTextFile("supabase/functions/admin-supplier-onboarding/index.ts");
const merchantRegister = await Deno.readTextFile("supabase/functions/admin-merchant-governance/index.ts");
const supplierRegister = await Deno.readTextFile("supabase/functions/admin-supplier-governance/index.ts");
const merchantUi = await Deno.readTextFile("admin/merchants/merchants.js");
const supplierUi = await Deno.readTextFile("admin/suppliers/suppliers.js");
const partnerBase = await Deno.readTextFile("supabase/migrations/016_partner_services.sql");
const partnerEndpoint = await Deno.readTextFile("supabase/functions/admin-partner-services-directory/index.ts");
const partnerUi = await Deno.readTextFile("admin/partner-services/partner-services.js");
const portalMigration = migration;
const merchantPortal = await Deno.readTextFile("supabase/functions/merchant-portal-access/index.ts");
const supplierPortal = await Deno.readTextFile("supabase/functions/supplier-portal-access/index.ts");

Deno.test("pilot participation is a proportionate alternative, not a removal of standard agreements", () => {
  assert(policy.includes("progressive trust model"));
  assert(policy.includes("One Rewario customer policy"));
  assert(policy.includes("Funds and settlement integrity"));
  assert(policy.includes("Supplier identity, wholesale costs and private procurement arrangements remain hidden"));
  assert(policy.includes("Existing signed-PDF merchant and supplier agreement workflows remain available"));
  assert(terms.includes("rewario-pilot-terms-v1"));
  assert(terms.includes("One Rewario customer policy"));
  assert(terms.includes("Do not substitute another merchant, a different variant or a different price through this gift redemption flow"));
  assert(migration.includes("verification_level IN ('pilot_basic','standard','enhanced')"));
  assert(migration.includes("review_due_at TIMESTAMPTZ NOT NULL DEFAULT (now() + interval '90 days')"));
  assert(migration.includes("v_business_email := NULLIF(lower(trim(COALESCE(p_business_email,''))),'')"));
  assert(migration.includes("v_business_email IS NULL AND v_business_phone IS NULL"));
  assert(migration.includes("rewario-pilot-terms-v1"));
  assert(migration.includes("record_marketplace_merchant_pilot_acceptance"));
  assert(migration.includes("record_supplier_pilot_acceptance"));
  assert(migration.includes("revoke_marketplace_merchant_pilot_acceptance"));
  assert(migration.includes("revoke_supplier_pilot_acceptance"));
  assert(migration.includes("revoke_partner_service_provider_pilot_acceptance"));
  assert(migration.includes("standard verification is required"));
  assert(migration.includes("INSERT INTO public.supplier_verification_cases(case_reference,supplier_id,case_status,opened_by)"));
  assert(migration.includes("partner_service_provider_pilot_acceptances"));
  assert(migration.includes("record_partner_service_provider_pilot_acceptance"));
  assert(migration.includes("OR v_country !~ '^[A-Z]{2}$'"));
  assert(migration.includes("ALTER TABLE public.partner_service_providers"));
  assert(migration.includes("verification_level='pilot_basic'"));
  assert(migration.includes("UPDATE public.partner_service_offers SET offer_status='paused'"));
  assert(partnerEndpoint.includes("verification_level"));
  assert(partnerUi.includes('provider.verification_level==="pilot_basic"?"pilot_basic"'));
});

Deno.test("pilot acceptance records contact consent, channel, basic checks and staff accountability", () => {
  for (const table of ["marketplace_merchant_pilot_acceptances", "supplier_pilot_acceptances"]) {
    assert(migration.includes(`CREATE TABLE IF NOT EXISTS public.${table}`));
    assert(migration.includes("acceptance_channel TEXT NOT NULL CHECK"));
    assert(migration.includes("identity_check_method TEXT NOT NULL CHECK"));
    assert(migration.includes("identity_check_note TEXT NOT NULL"));
    assert(migration.includes("accepted_by_admin_user_id UUID NOT NULL"));
  }
  assert(migration.includes("REVOKE ALL ON TABLE public.marketplace_merchant_pilot_acceptances, public.supplier_pilot_acceptances"));
  assert(migration.includes("GRANT SELECT ON TABLE public.marketplace_merchant_pilot_acceptances, public.supplier_pilot_acceptances TO service_role"));
  assert(migration.includes("The staff member who recorded pilot acceptance cannot activate the merchant."));
  assert(migration.includes("The staff member who recorded pilot acceptance cannot activate the supplier."));
});

Deno.test("merchant and supplier admin endpoints expose separately authorised pilot acceptance actions", () => {
  assert(merchant.includes('action === "record-pilot-acceptance"'));
  assert(merchant.includes("value.termsConfirmed !== true"));
  assert(supplier.includes("value.termsConfirmed !== true"));
  assert(partnerEndpoint.includes("value.termsConfirmed !== true"));
  assert(merchant.includes('action === "revoke-pilot-acceptance"'));
  assert(supplier.includes('action === "revoke-pilot-acceptance"'));
  assert(merchant.includes('service.rpc("revoke_marketplace_merchant_pilot_acceptance"'));
  assert(supplier.includes('service.rpc("revoke_supplier_pilot_acceptance"'));
  assert(merchant.includes('requirePermission(user.id, "manage_marketplace_agreements"'));
  assert(merchant.includes('service.rpc("record_marketplace_merchant_pilot_acceptance"'));
  assert(supplier.includes('action === "record-pilot-acceptance"'));
  assert(supplier.includes('requirePermission(user.id, "manage_supplier_agreements"'));
  assert(supplier.includes('service.rpc("record_supplier_pilot_acceptance"'));
  assert(supplierOnboarding.includes('(!email && !phone)'));
  assert(supplierOnboarding.includes('p_business_email: email || null'));
  assert(supplierHtml.includes("optional if a phone / WhatsApp contact is provided"));
  assert(merchant.includes("pilotAcceptance: pilotResult.data"));
  assert(supplier.includes("pilotAcceptance: pilotResult.data"));
  assert(merchantRegister.includes("verification_level: merchant.verification_level"));
  assert(supplierRegister.includes("verification_level: supplier.verification_level"));
  assert(merchantUi.includes('item.verification_level === "pilot_basic" ? "pilot_accepted"'));
  assert(supplierUi.includes('item.verification_level === "pilot_basic" ? "pilot_accepted"'));
  assert(merchantUi.includes('action: "record-pilot-acceptance"') || merchantUi.includes('"X-Rewario-Action": "record-pilot-acceptance"'));
  assert(supplierUi.includes('supplierAgreementRequest("record-pilot-acceptance"'));
  assert(merchant.includes('requirePermission(user.id, "activate_marketplace_merchants"'));
  assert(supplier.includes('requirePermission(user.id, "activate_suppliers"'));
});

Deno.test("service partners retain the simpler existing commercial agreement model", () => {
  assert(partnerBase.includes("create table public.partner_service_agreements"));
  assert(partnerBase.includes("agreement_document_path text"));
  assert(partnerBase.includes("'active'"));
  assert(policy.includes("use the existing partner-provider and partner-agreement framework"));
  assert(partnerEndpoint.includes('action === "create-pilot-prospect"'));
  assert(partnerEndpoint.includes('service.rpc("create_partner_service_provider_prospect"'));
  assert(partnerUi.includes('X-Rewario-Action":"create-pilot-prospect'));
  assert(partnerEndpoint.includes('action === "record-pilot-acceptance"'));
  assert(partnerEndpoint.includes('service.rpc("record_partner_service_provider_pilot_acceptance"'));
  assert(partnerEndpoint.includes('action === "move-to-standard"'));
  assert(partnerEndpoint.includes('service.rpc("revoke_partner_service_provider_pilot_acceptance"'));
  assert(partnerEndpoint.includes("pilot_acceptance: (pilotAcceptanceResult.data ?? []).find"));
  assert(partnerUi.includes('X-Rewario-Action":"record-pilot-acceptance'));
  assert(partnerUi.includes("function pilotAcceptanceForm(provider)"));
  assert(portalMigration.includes("block_pilot_merchant_portal_access"));
  assert(portalMigration.includes("block_pilot_supplier_portal_access"));
  assert(merchantPortal.includes('merchant.verification_level === "pilot_basic"'));
  assert(supplierPortal.includes('supplier.verification_level==="pilot_basic"'));
});
"));
  assert(migration.includes("v_business_email IS NULL AND v_business_phone IS NULL"));
  assert(migration.includes("ALTER TABLE public.partner_service_providers"));
  assert(migration.includes("verification_level='pilot_basic'"));
  assert(migration.includes("UPDATE public.partner_service_offers SET offer_status='paused'"));
  assert(partnerEndpoint.includes("verification_level"));
  assert(partnerUi.includes('provider.verification_level==="pilot_basic"?"pilot_basic"'));
});

Deno.test("pilot acceptance records contact consent, channel, basic checks and staff accountability", () => {
  for (const table of ["marketplace_merchant_pilot_acceptances", "supplier_pilot_acceptances"]) {
    assert(migration.includes(`CREATE TABLE IF NOT EXISTS public.${table}`));
    assert(migration.includes("acceptance_channel TEXT NOT NULL CHECK"));
    assert(migration.includes("identity_check_method TEXT NOT NULL CHECK"));
    assert(migration.includes("identity_check_note TEXT NOT NULL"));
    assert(migration.includes("accepted_by_admin_user_id UUID NOT NULL"));
  }
  assert(migration.includes("REVOKE ALL ON TABLE public.marketplace_merchant_pilot_acceptances, public.supplier_pilot_acceptances"));
  assert(migration.includes("GRANT SELECT ON TABLE public.marketplace_merchant_pilot_acceptances, public.supplier_pilot_acceptances TO service_role"));
  assert(migration.includes("The staff member who recorded pilot acceptance cannot activate the merchant."));
  assert(migration.includes("The staff member who recorded pilot acceptance cannot activate the supplier."));
});

Deno.test("merchant and supplier admin endpoints expose separately authorised pilot acceptance actions", () => {
  assert(merchant.includes('action === "record-pilot-acceptance"'));
  assert(merchant.includes("value.termsConfirmed !== true"));
  assert(supplier.includes("value.termsConfirmed !== true"));
  assert(partnerEndpoint.includes("value.termsConfirmed !== true"));
  assert(merchant.includes('action === "revoke-pilot-acceptance"'));
  assert(supplier.includes('action === "revoke-pilot-acceptance"'));
  assert(merchant.includes('service.rpc("revoke_marketplace_merchant_pilot_acceptance"'));
  assert(supplier.includes('service.rpc("revoke_supplier_pilot_acceptance"'));
  assert(merchant.includes('requirePermission(user.id, "manage_marketplace_agreements"'));
  assert(merchant.includes('service.rpc("record_marketplace_merchant_pilot_acceptance"'));
  assert(supplier.includes('action === "record-pilot-acceptance"'));
  assert(supplier.includes('requirePermission(user.id, "manage_supplier_agreements"'));
  assert(supplier.includes('service.rpc("record_supplier_pilot_acceptance"'));
  assert(supplierOnboarding.includes('(!email && !phone)'));
  assert(supplierOnboarding.includes('p_business_email: email || null'));
  assert(supplierHtml.includes("optional if a phone / WhatsApp contact is provided"));
  assert(merchant.includes("pilotAcceptance: pilotResult.data"));
  assert(supplier.includes("pilotAcceptance: pilotResult.data"));
  assert(merchantRegister.includes("verification_level: merchant.verification_level"));
  assert(supplierRegister.includes("verification_level: supplier.verification_level"));
  assert(merchantUi.includes('item.verification_level === "pilot_basic" ? "pilot_accepted"'));
  assert(supplierUi.includes('item.verification_level === "pilot_basic" ? "pilot_accepted"'));
  assert(merchantUi.includes('action: "record-pilot-acceptance"') || merchantUi.includes('"X-Rewario-Action": "record-pilot-acceptance"'));
  assert(supplierUi.includes('supplierAgreementRequest("record-pilot-acceptance"'));
  assert(merchant.includes('requirePermission(user.id, "activate_marketplace_merchants"'));
  assert(supplier.includes('requirePermission(user.id, "activate_suppliers"'));
});

Deno.test("service partners retain the simpler existing commercial agreement model", () => {
  assert(partnerBase.includes("create table public.partner_service_agreements"));
  assert(partnerBase.includes("agreement_document_path text"));
  assert(partnerBase.includes("'active'"));
  assert(policy.includes("use the existing partner-provider and partner-agreement framework"));
  assert(partnerEndpoint.includes('action === "create-pilot-prospect"'));
  assert(partnerEndpoint.includes('service.rpc("create_partner_service_provider_prospect"'));
  assert(partnerUi.includes('X-Rewario-Action":"create-pilot-prospect'));
  assert(partnerEndpoint.includes('action === "record-pilot-acceptance"'));
  assert(partnerEndpoint.includes('service.rpc("record_partner_service_provider_pilot_acceptance"'));
  assert(partnerEndpoint.includes('action === "move-to-standard"'));
  assert(partnerEndpoint.includes('service.rpc("revoke_partner_service_provider_pilot_acceptance"'));
  assert(partnerEndpoint.includes("pilot_acceptance: (pilotAcceptanceResult.data ?? []).find"));
  assert(partnerUi.includes('X-Rewario-Action":"record-pilot-acceptance'));
  assert(partnerUi.includes("function pilotAcceptanceForm(provider)"));
  assert(portalMigration.includes("block_pilot_merchant_portal_access"));
  assert(portalMigration.includes("block_pilot_supplier_portal_access"));
  assert(merchantPortal.includes('merchant.verification_level === "pilot_basic"'));
  assert(supplierPortal.includes('supplier.verification_level==="pilot_basic"'));
});

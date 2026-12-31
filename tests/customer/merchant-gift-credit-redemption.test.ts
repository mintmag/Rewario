import { assertStringIncludes } from "https://deno.land/std@0.224.0/assert/mod.ts";

Deno.test("merchant Credits voucher redemption is isolated from paid product collection", async () => {
 const migration=await Deno.readTextFile("supabase/migrations/20261231060000_merchant_gift_credit_redemption.sql");
 const create=await Deno.readTextFile("supabase/functions/create-merchant-gift-credit-redemption/index.ts");
 const issue=await Deno.readTextFile("supabase/functions/issue-merchant-gift-credit-collection-pass/index.ts");
 const catalogue=await Deno.readTextFile("supabase/functions/list-merchant-credits-redemption-products/index.ts");
 const merchant=await Deno.readTextFile("supabase/functions/merchant-gift-credit-redemption-orders/index.ts");
 const generic=await Deno.readTextFile("supabase/functions/create-gift-redemption-order/index.ts");
 const portal=await Deno.readTextFile("merchant/merchant.js");
 const html=await Deno.readTextFile("merchant/index.html");
 assertStringIncludes(migration,"reserve_gift_redemption_order");
 assertStringIncludes(migration,"recipient_city_id");
 assertStringIncludes(migration,"merchant_transition_gift_credit_redemption_atomic");
 assertStringIncludes(migration,"fulfill_gift_redemption_order");
 assertStringIncludes(migration,"release_gift_redemption_order");
 assertStringIncludes(migration,"collection_pass_expires_at");
 assertStringIncludes(create,"create_merchant_gift_credit_redemption_atomic");
 assertStringIncludes(issue,"issue_merchant_gift_credit_collection_pass_atomic");
 assertStringIncludes(catalogue,"gift_access_sessions");
 assertStringIncludes(catalogue,"availability_checked_at");
 assertStringIncludes(catalogue,"recipient-selected");
 assertStringIncludes(merchant,"marketplace_merchant_memberships");
 assertStringIncludes(merchant,"merchant_transition_gift_credit_redemption_atomic");
 assertStringIncludes(generic,"Merchant Credits redemptions must use the verified listing checkout");
 assertStringIncludes(portal,"merchant-gift-credit-redemption-orders");
 assertStringIncludes(portal,"recipient voucher redemptions");
 assertStringIncludes(html,"merchant-credit-redemption-panel");
});

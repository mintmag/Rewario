-- Migration 109: consolidate equivalent customer SELECT scopes for promotion redemptions.
-- Preserve the existing access model exactly: a signed-in user may read a
-- redemption they own OR a redemption belonging to a corporate account in
-- which they are an active member. One policy avoids overlapping permissive
-- policy evaluation without broadening either access path.

DROP POLICY IF EXISTS promotion_redemptions_select_own
  ON public.promotion_redemptions;
DROP POLICY IF EXISTS promotion_redemptions_select_corporate_member
  ON public.promotion_redemptions;

CREATE POLICY promotion_redemptions_select_customer_scope
ON public.promotion_redemptions
FOR SELECT
TO authenticated
USING (
  user_id = (SELECT auth.uid())
  OR EXISTS (
    SELECT 1
    FROM public.corporate_members AS cm
    WHERE cm.corporate_account_id = promotion_redemptions.corporate_account_id
      AND cm.user_id = (SELECT auth.uid())
      AND cm.member_status = 'active'
  )
);

COMMENT ON POLICY promotion_redemptions_select_customer_scope
ON public.promotion_redemptions IS
'Allows an authenticated user to read their own promotion redemption or an active corporate-member redemption; preserves the two original scopes in one policy.';

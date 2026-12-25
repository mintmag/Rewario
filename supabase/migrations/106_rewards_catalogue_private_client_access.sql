-- REWARIO — MIGRATION 106
-- Keep internal Rewards catalogue configuration behind the trusted read API.
BEGIN;

-- The original catalogue grant exposed every column to authenticated users.
-- Row-level security limits rows, not columns, so it did not protect private
-- item_configuration or procurement metadata from direct table queries.
DROP POLICY IF EXISTS reward_catalogue_select_active
  ON public.reward_catalogue_items;

REVOKE ALL ON TABLE public.reward_catalogue_items
  FROM PUBLIC, anon, authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.reward_catalogue_items
  TO service_role;

COMMENT ON TABLE public.reward_catalogue_items IS
  'Internal Rewards catalogue. Customer reads must use the authenticated customer-rewards-catalogue projection; direct client table access is prohibited.';

COMMIT;

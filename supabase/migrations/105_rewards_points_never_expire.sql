-- REWARIO — MIGRATION 105
-- Rewards points are permanent loyalty points and never decay or expire.
BEGIN;

DO $preflight$
DECLARE
  v_expiring_ledger bigint;
  v_expiration_entries bigint;
  v_expiring_rules bigint;
  v_expiring_campaigns bigint;
BEGIN
  SELECT count(*) INTO v_expiring_ledger
  FROM public.reward_points_ledger WHERE expires_at IS NOT NULL;
  SELECT count(*) INTO v_expiration_entries
  FROM public.reward_points_ledger WHERE entry_type = 'expiration';
  SELECT count(*) INTO v_expiring_rules
  FROM public.reward_earning_rules WHERE points_expiry_days IS NOT NULL;
  SELECT count(*) INTO v_expiring_campaigns
  FROM public.reward_campaigns WHERE points_expiry_days IS NOT NULL;

  IF v_expiring_ledger + v_expiration_entries + v_expiring_rules + v_expiring_campaigns > 0 THEN
    RAISE EXCEPTION
      'Migration 105 stopped: existing rewards expiry configuration or entries require review (ledger expiry %, expiration entries %, earning rules %, campaigns %). No points or programme settings were changed.',
      v_expiring_ledger, v_expiration_entries, v_expiring_rules, v_expiring_campaigns;
  END IF;
END;
$preflight$;

ALTER TABLE public.reward_points_ledger
  ADD CONSTRAINT reward_points_never_expire
  CHECK (expires_at IS NULL AND entry_type <> 'expiration') NOT VALID;
ALTER TABLE public.reward_points_ledger
  VALIDATE CONSTRAINT reward_points_never_expire;

ALTER TABLE public.reward_earning_rules
  ADD CONSTRAINT reward_earning_rules_points_never_expire
  CHECK (points_expiry_days IS NULL) NOT VALID;
ALTER TABLE public.reward_earning_rules
  VALIDATE CONSTRAINT reward_earning_rules_points_never_expire;

ALTER TABLE public.reward_campaigns
  ADD CONSTRAINT reward_campaigns_points_never_expire
  CHECK (points_expiry_days IS NULL) NOT VALID;
ALTER TABLE public.reward_campaigns
  VALIDATE CONSTRAINT reward_campaigns_points_never_expire;

COMMENT ON CONSTRAINT reward_points_never_expire
  ON public.reward_points_ledger IS
  'Rewario loyalty points do not expire. Expiration ledger entries and expiry timestamps are prohibited.';

COMMENT ON CONSTRAINT reward_earning_rules_points_never_expire
  ON public.reward_earning_rules IS
  'Reward earning rules cannot configure points expiry.';

COMMENT ON CONSTRAINT reward_campaigns_points_never_expire
  ON public.reward_campaigns IS
  'Reward campaigns cannot configure points expiry.';

COMMIT;

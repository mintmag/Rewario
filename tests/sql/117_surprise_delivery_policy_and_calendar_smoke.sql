-- Verify state-only launch policy, Global Super Admin governance and private calendar data.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.surprise_delivery_policy_settings
    WHERE country_code = 'NG' AND policy_mode = 'same_state_only'
      AND same_state_delivery_enabled = TRUE
      AND inter_state_delivery_enabled = FALSE
      AND cross_border_delivery_enabled = FALSE
  ) THEN RAISE EXCEPTION 'Nigeria must launch with same-state-only Surprises delivery'; END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.role_permissions
    WHERE role_key = 'super_admin' AND permission_key = 'manage_surprise_delivery_policy'
  ) THEN RAISE EXCEPTION 'Global Super Admin delivery policy permission is missing'; END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_class
    WHERE oid = 'public.surprise_delivery_state_schedules'::regclass AND relrowsecurity
  ) OR has_table_privilege('anon','public.surprise_delivery_state_schedules','SELECT')
    OR has_table_privilege('authenticated','public.surprise_delivery_state_schedules','SELECT') THEN
    RAISE EXCEPTION 'Delivery calendar must be private to trusted service operations';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='surprise_orders'
      AND column_name='delivery_estimate_earliest_date'
  ) THEN RAISE EXCEPTION 'Surprise order estimate date columns are missing'; END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='surprise_delivery_zone_options'
      AND column_name='capacity_confirmed'
  ) THEN RAISE EXCEPTION 'Local delivery capacity confirmation is missing'; END IF;
END $$;

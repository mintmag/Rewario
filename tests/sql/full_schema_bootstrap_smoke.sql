-- Rewario full migration-chain bootstrap smoke test.
-- Executed only against the disposable local Supabase database in CI.

DO $bootstrap$
DECLARE
  v_migration_count INTEGER;
  v_missing_tables TEXT;
  v_unprotected_tables TEXT;
BEGIN
  SELECT COUNT(*)
  INTO v_migration_count
  FROM supabase_migrations.schema_migrations;

  IF v_migration_count <> 124 THEN
    RAISE EXCEPTION
      'Expected all 124 ordered migrations to be recorded; found %.',
      v_migration_count;
  END IF;


  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='partner_service_providers' AND column_name='verification_level'
  ) THEN
    RAISE EXCEPTION 'Service partner verification level is missing.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='marketplace_merchants' AND column_name='verification_level'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='suppliers' AND column_name='verification_level'
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc
    WHERE oid='public.record_marketplace_merchant_pilot_acceptance(uuid,text,uuid,text,text,text,text,text,text,text,text,text,text)'::regprocedure
      AND prosecdef=TRUE AND pg_catalog.array_to_string(proconfig,',') LIKE '%search_path=""%'
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc
    WHERE oid='public.record_supplier_pilot_acceptance(uuid,text,uuid,text,text,text,text,text,text,text,text,text,text)'::regprocedure
      AND prosecdef=TRUE AND pg_catalog.array_to_string(proconfig,',') LIKE '%search_path=""%'
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc
    WHERE oid='public.record_partner_service_provider_pilot_acceptance(uuid,uuid,text,text,text,text,text,text,text,text,text,text)'::regprocedure
      AND prosecdef=TRUE AND pg_catalog.array_to_string(proconfig,',') LIKE '%search_path=""%'
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc
    WHERE oid='public.create_partner_service_provider_prospect(uuid,text,text,text,text,text,text)'::regprocedure
      AND prosecdef=TRUE AND pg_catalog.array_to_string(proconfig,',') LIKE '%search_path=""%'
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc
    WHERE oid='public.revoke_marketplace_merchant_pilot_acceptance(uuid,text,uuid,text,text)'::regprocedure
      AND prosecdef=TRUE AND pg_catalog.array_to_string(proconfig,',') LIKE '%search_path=""%'
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc
    WHERE oid='public.revoke_supplier_pilot_acceptance(uuid,text,uuid,text,text)'::regprocedure
      AND prosecdef=TRUE AND pg_catalog.array_to_string(proconfig,',') LIKE '%search_path=""%'
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc
    WHERE oid='public.revoke_partner_service_provider_pilot_acceptance(uuid,uuid,text,text)'::regprocedure
      AND prosecdef=TRUE AND pg_catalog.array_to_string(proconfig,',') LIKE '%search_path=""%'
  ) THEN
    RAISE EXCEPTION 'Progressive merchant, supplier and service-partner pilot participation controls are missing or insecure.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.role_permissions
    WHERE role_key = 'regional_admin' AND permission_key = 'manage_delivery'
  ) THEN
    RAISE EXCEPTION 'Regional administrators must have the scoped delivery-management permission.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'surprise_delivery_state_schedules'
      AND column_name = 'city_code'
  ) THEN
    RAISE EXCEPTION 'City-wide delivery calendar scope is missing.';
  END IF;

  SELECT string_agg(required.table_name, ', ' ORDER BY required.table_name)
  INTO v_missing_tables
  FROM (
    VALUES
      ('app_roles'),
      ('permissions'),
      ('role_permissions'),
      ('currencies'),
      ('digital_gifts'),
      ('gift_events'),
      ('gift_value_accounts'),
      ('gift_value_ledger_entries'),
      ('payment_transactions'),
      ('audit_logs'),
      ('gift_redemption_orders'),
      ('reward_accounts'),
      ('reward_points_ledger'),
      ('reward_catalogue_items'),
      ('reward_redemptions'),
      ('reward_redemption_reservations'),
      ('reward_redemption_events'),
      ('reward_redemption_fulfilment_jobs'),
      ('marketplace_merchants'),
      ('marketplace_merchant_stores'),
      ('marketplace_merchant_store_create_requests'),
      ('marketplace_merchant_listing_create_requests'),
      ('marketplace_merchant_memberships'),
      ('marketplace_merchant_invitations'),
      ('marketplace_merchant_activity_events'),
      ('marketplace_merchant_portal_submission_requests'),
      ('supplier_verification_cases'),
      ('supplier_onboarding_requests'),
      ('supplier_activity_events'),
      ('supplier_members'),
      ('supplier_member_invitations'),
      ('supplier_verification_evidence'),
      ('supplier_verification_upload_sessions'),
      ('supplier_verification_decision_proposals'),
      ('supplier_agreements'),
      ('supplier_agreement_upload_sessions'),
      ('marketplace_merchant_product_listings'),
      ('marketplace_merchant_onboarding_requests'),
      ('marketplace_merchant_verification_cases'),
      ('marketplace_merchant_verification_evidence'),
      ('marketplace_merchant_verification_upload_sessions'),
      ('marketplace_merchant_verification_decision_proposals'),
      ('marketplace_merchant_agreements'),
      ('marketplace_merchant_agreement_upload_sessions'),
      ('marketplace_merchant_pilot_acceptances'),
      ('supplier_pilot_acceptances'),
      ('partner_service_provider_pilot_acceptances'),
      ('recipient_portrait_access_events'),
      ('payment_provider_routing_audit'),
      ('service_media_verification_challenges'),
      ('pricing_rule_change_requests'),
      ('support_ticket_action_requests'),
      ('support_ticket_escalation_requests'),
      ('support_sla_policies'),
      ('support_ticket_sla'),
      ('support_ticket_sla_pauses'),
      ('support_sla_policy_requests'),
      ('support_sla_monitor_runs')
  ) AS required(table_name)
  WHERE to_regclass('public.' || required.table_name) IS NULL;

  IF v_missing_tables IS NOT NULL THEN
    RAISE EXCEPTION
      'Full migration bootstrap is missing required public tables: %.',
      v_missing_tables;
  END IF;

  SELECT string_agg(format('%I.%I', n.nspname, c.relname), ', ' ORDER BY c.relname)
  INTO v_unprotected_tables
  FROM pg_catalog.pg_class AS c
  JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public'
    AND c.relkind IN ('r', 'p')
    AND NOT c.relispartition
    AND c.relrowsecurity IS DISTINCT FROM TRUE;

  IF v_unprotected_tables IS NOT NULL THEN
    RAISE EXCEPTION
      'Public application tables without Row Level Security: %.',
      v_unprotected_tables;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.currencies
    WHERE currency_code = 'NGN'
  ) THEN
    RAISE EXCEPTION 'Nigeria-first bootstrap must include the NGN currency.';
  END IF;

  IF (
    SELECT pg_catalog.count(*)
    FROM private.service_launch_readiness
    WHERE enforcement_ready = TRUE
      AND enforcement_version = '054_service_launch_transaction_guards'
      AND verified_at IS NOT NULL
  ) <> 2 THEN
    RAISE EXCEPTION 'Both services must have migration 054 transaction-entry readiness promoted.';
  END IF;

  IF EXISTS (
    SELECT 1 FROM private.service_launch_config
    WHERE service_code IN ('digital_gift_cards', 'rewario_surprises')
      AND launch_state = 'enabled'
  ) THEN
    RAISE EXCEPTION 'Fresh bootstrap must not enable a customer-facing service.';
  END IF;


  -- The atomic gift reservation entry point must be SECURITY DEFINER,
  -- have an empty search_path, and be callable only by service_role.
  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_proc AS p
    JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname = 'reserve_digital_gift_payment'
      AND p.prosecdef = TRUE
      AND pg_catalog.array_to_string(p.proconfig, ',') LIKE '%search_path=%'
      AND pg_catalog.array_to_string(p.proconfig, ',') LIKE '%search_path=""%'
  ) THEN
    RAISE EXCEPTION
      'Atomic gift reservation function is missing SECURITY DEFINER or empty search_path.';
  END IF;

  IF pg_catalog.has_function_privilege(
    'anon',
    'public.reserve_digital_gift_payment(uuid,uuid,uuid,text,text,text)',
    'EXECUTE'
  ) OR pg_catalog.has_function_privilege(
    'authenticated',
    'public.reserve_digital_gift_payment(uuid,uuid,uuid,text,text,text)',
    'EXECUTE'
  ) OR NOT pg_catalog.has_function_privilege(
    'service_role',
    'public.reserve_digital_gift_payment(uuid,uuid,uuid,text,text,text)',
    'EXECUTE'
  ) THEN
    RAISE EXCEPTION
      'Atomic gift reservation function has incorrect execution privileges.';
  END IF;

  -- Payment event lifecycle RPCs must be SECURITY DEFINER with empty
  -- search_path and restricted to the trusted service role.
  IF (
    SELECT COUNT(*)
    FROM pg_catalog.pg_proc AS p
    JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname IN (
        'claim_payment_event',
        'complete_payment_event',
        'fail_payment_event',
        'requeue_exhausted_payment_event'
      )
      AND p.prosecdef = TRUE
      AND pg_catalog.array_to_string(p.proconfig, ',') LIKE '%search_path=""%'
  ) <> 4 THEN
    RAISE EXCEPTION
      'Payment event lifecycle RPCs are missing SECURITY DEFINER or empty search_path.';
  END IF;

  IF pg_catalog.has_function_privilege(
    'anon',
    'public.claim_payment_event(uuid,uuid,integer,integer)',
    'EXECUTE'
  ) OR pg_catalog.has_function_privilege(
    'authenticated',
    'public.claim_payment_event(uuid,uuid,integer,integer)',
    'EXECUTE'
  ) OR NOT pg_catalog.has_function_privilege(
    'service_role',
    'public.claim_payment_event(uuid,uuid,integer,integer)',
    'EXECUTE'
  ) THEN
    RAISE EXCEPTION 'Payment event claim RPC has incorrect execution privileges.';
  END IF;

  IF pg_catalog.has_function_privilege(
    'anon',
    'public.requeue_exhausted_payment_event(uuid,uuid,text,text)',
    'EXECUTE'
  ) OR pg_catalog.has_function_privilege(
    'authenticated',
    'public.requeue_exhausted_payment_event(uuid,uuid,text,text)',
    'EXECUTE'
  ) OR NOT pg_catalog.has_function_privilege(
    'service_role',
    'public.requeue_exhausted_payment_event(uuid,uuid,text,text)',
    'EXECUTE'
  ) THEN
    RAISE EXCEPTION 'Manual payment event recovery RPC has incorrect execution privileges.';
  END IF;

  IF (
    SELECT COUNT(*)
    FROM pg_catalog.pg_proc AS p
    JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname IN (
        'claim_payment_checkout_initialization',
        'complete_payment_checkout_initialization',
        'mark_payment_checkout_initialization_unknown'
      )
      AND p.prosecdef = TRUE
      AND pg_catalog.array_to_string(p.proconfig, ',') LIKE '%search_path=""%'
  ) <> 3 THEN
    RAISE EXCEPTION 'Checkout initialization RPCs are missing SECURITY DEFINER or empty search_path.';
  END IF;

  IF pg_catalog.has_function_privilege(
    'anon',
    'public.claim_payment_checkout_initialization(uuid,uuid,integer)',
    'EXECUTE'
  ) OR pg_catalog.has_function_privilege(
    'authenticated',
    'public.claim_payment_checkout_initialization(uuid,uuid,integer)',
    'EXECUTE'
  ) OR NOT pg_catalog.has_function_privilege(
    'service_role',
    'public.claim_payment_checkout_initialization(uuid,uuid,integer)',
    'EXECUTE'
  ) THEN
    RAISE EXCEPTION 'Checkout initialization RPC has incorrect execution privileges.';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc WHERE oid='public.reserve_reward_redemption_atomic(uuid,uuid,text)'::regprocedure AND prosecdef=TRUE AND pg_catalog.array_to_string(proconfig,',') LIKE '%search_path=""%')
     OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc WHERE oid='public.cancel_reward_redemption_atomic(uuid,uuid)'::regprocedure AND prosecdef=TRUE AND pg_catalog.array_to_string(proconfig,',') LIKE '%search_path=""%') THEN
    RAISE EXCEPTION 'Atomic Rewards reservation and cancellation RPCs are missing security hardening.';
  END IF;

  RAISE NOTICE
    'Rewario full bootstrap passed: 124 migrations, required gift/payment/audit, merchant, supplier and pricing governance tables, NGN, RLS, and fenced checkout initialization.';

  IF NOT (SELECT relrowsecurity FROM pg_catalog.pg_class WHERE oid='public.payment_provider_routing_audit'::regclass) THEN
    RAISE EXCEPTION 'Payment provider routing audit RLS is disabled.';
  END IF;
  IF has_table_privilege('anon','public.payment_provider_routing_audit','SELECT')
     OR has_table_privilege('authenticated','public.payment_provider_routing_audit','SELECT')
     OR has_table_privilege('anon','public.payment_provider_routing_audit','INSERT')
     OR has_table_privilege('authenticated','public.payment_provider_routing_audit','INSERT') THEN
    RAISE EXCEPTION 'Payment provider routing audit is exposed to client roles.';
  END IF;
  IF has_function_privilege('anon','public.admin_set_primary_payment_route(uuid,uuid,text,text,timestamp with time zone)','EXECUTE')
     OR has_function_privilege('authenticated','public.admin_set_primary_payment_route(uuid,uuid,text,text,timestamp with time zone)','EXECUTE')
     OR has_function_privilege('anon','public.admin_set_payment_route_enabled(uuid,uuid,boolean,text,text,timestamp with time zone)','EXECUTE')
     OR has_function_privilege('authenticated','public.admin_set_payment_route_enabled(uuid,uuid,boolean,text,text,timestamp with time zone)','EXECUTE')
     OR has_function_privilege('anon','public.admin_register_payment_gateway_route(uuid,text,text,text,uuid,text,text,text,text,text)','EXECUTE')
     OR has_function_privilege('authenticated','public.admin_register_payment_gateway_route(uuid,text,text,text,uuid,text,text,text,text,text)','EXECUTE') THEN
    RAISE EXCEPTION 'Payment gateway administration RPC is exposed to client roles.';
  END IF;

END;
$bootstrap$;

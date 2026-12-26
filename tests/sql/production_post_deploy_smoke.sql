-- Read-only production verification after the controlled migration push.
-- This query deliberately returns booleans rather than changing database state.
SELECT
  (SELECT count(*) = 125 FROM supabase_migrations.schema_migrations) AS migration_count_ok,
  (SELECT count(*) FROM supabase_migrations.schema_migrations) AS migration_count_actual,
  (SELECT relrowsecurity FROM pg_catalog.pg_class WHERE oid='private.state_customer_launch'::regclass) IS TRUE
    AND (SELECT relrowsecurity FROM pg_catalog.pg_class WHERE oid='private.state_customer_launch_events'::regclass) IS TRUE
    AND NOT has_table_privilege('anon','private.state_customer_launch','SELECT')
    AND NOT has_table_privilege('authenticated','private.state_customer_launch','SELECT')
    AND NOT has_table_privilege('service_role','private.state_customer_launch','SELECT')
    AND NOT has_table_privilege('anon','private.state_customer_launch_events','SELECT')
    AND NOT has_table_privilege('authenticated','private.state_customer_launch_events','SELECT')
    AND NOT has_table_privilege('service_role','private.state_customer_launch_events','SELECT')
    AND (SELECT count(*) = 37 FROM public.states s JOIN public.countries c ON c.id=s.country_id JOIN private.state_customer_launch l ON l.state_id=s.id WHERE c.iso2='NG' AND l.launch_state='disabled' AND l.digital_redemption_ready=FALSE AND l.surprises_fulfilment_ready=FALSE)
    AND NOT has_function_privilege('anon','public.change_state_customer_launch(uuid,text,boolean,text,boolean,text,text,bigint,uuid,uuid,text)','EXECUTE')
    AND NOT has_function_privilege('authenticated','public.change_state_customer_launch(uuid,text,boolean,text,boolean,text,text,bigint,uuid,uuid,text)','EXECUTE')
    AND has_function_privilege('service_role','public.change_state_customer_launch(uuid,text,boolean,text,boolean,text,text,bigint,uuid,uuid,text)','EXECUTE')
    AND NOT has_function_privilege('anon','public.get_state_customer_launch_admin_list(uuid)','EXECUTE')
    AND NOT has_function_privilege('authenticated','public.get_state_customer_launch_admin_list(uuid)','EXECUTE')
    AND has_function_privilege('service_role','public.get_state_customer_launch_admin_list(uuid)','EXECUTE')
    AND NOT has_function_privilege('anon','public.get_state_customer_launch_status(text,text)','EXECUTE')
    AND NOT has_function_privilege('authenticated','public.get_state_customer_launch_status(text,text)','EXECUTE')
    AND has_function_privilege('service_role','public.get_state_customer_launch_status(text,text)','EXECUTE')
    AND EXISTS (SELECT 1 FROM pg_catalog.pg_trigger WHERE tgname='enforce_digital_gift_state_launch_on_insert' AND tgrelid='public.digital_gifts'::regclass AND NOT tgisinternal)
    AND EXISTS (SELECT 1 FROM pg_catalog.pg_trigger WHERE tgname='enforce_surprise_order_state_launch_on_insert' AND tgrelid='public.surprise_orders'::regclass AND NOT tgisinternal)
    AND EXISTS (SELECT 1 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='private' AND p.proname='require_state_customer_launch_enabled' AND p.prosecdef=TRUE AND pg_catalog.array_to_string(p.proconfig,',') LIKE '%search_path=""%')
    AND NOT has_function_privilege('anon','private.require_state_customer_launch_enabled(text,text)','EXECUTE')
    AND NOT has_function_privilege('authenticated','private.require_state_customer_launch_enabled(text,text)','EXECUTE')
    AND NOT has_function_privilege('service_role','private.require_state_customer_launch_enabled(text,text)','EXECUTE')
    AS state_customer_launch_security_ok,
  (SELECT relrowsecurity FROM pg_catalog.pg_class WHERE oid='public.marketplace_merchant_pilot_acceptances'::regclass)
    AND (SELECT relrowsecurity FROM pg_catalog.pg_class WHERE oid='public.supplier_pilot_acceptances'::regclass)
    AND (SELECT relrowsecurity FROM pg_catalog.pg_class WHERE oid='public.partner_service_provider_pilot_acceptances'::regclass)
    AND NOT has_table_privilege('anon','public.marketplace_merchant_pilot_acceptances','SELECT')
    AND NOT has_table_privilege('authenticated','public.marketplace_merchant_pilot_acceptances','SELECT')
    AND NOT has_table_privilege('anon','public.supplier_pilot_acceptances','SELECT')
    AND NOT has_table_privilege('authenticated','public.supplier_pilot_acceptances','SELECT')
    AND NOT has_table_privilege('anon','public.partner_service_provider_pilot_acceptances','SELECT')
    AND NOT has_table_privilege('authenticated','public.partner_service_provider_pilot_acceptances','SELECT')
    AS pilot_acceptance_privacy_ok,
  EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='digital_gifts' AND column_name='recipient_country_code')
    AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='digital_gifts' AND column_name='recipient_state_code')
    AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='digital_gifts' AND column_name='recipient_location_snapshot')
    AS digital_gift_recipient_region_ok,
  (SELECT relrowsecurity FROM pg_catalog.pg_class WHERE oid='public.surprise_delivery_policy_settings'::regclass)
    AND (SELECT relrowsecurity FROM pg_catalog.pg_class WHERE oid='public.surprise_delivery_route_rules'::regclass)
    AND NOT has_table_privilege('anon','public.surprise_delivery_policy_settings','SELECT')
    AND NOT has_table_privilege('authenticated','public.surprise_delivery_policy_settings','SELECT')
    AND NOT has_table_privilege('anon','public.surprise_delivery_route_rules','SELECT')
    AND NOT has_table_privilege('authenticated','public.surprise_delivery_route_rules','SELECT')
    AND EXISTS (SELECT 1 FROM public.surprise_delivery_policy_settings WHERE country_code='NG' AND policy_mode='same_state_only' AND inter_state_delivery_enabled=FALSE)
    AS surprise_delivery_policy_security_ok,
  (SELECT relrowsecurity FROM pg_catalog.pg_class WHERE oid='public.surprise_delivery_state_schedules'::regclass)
    AND (SELECT relrowsecurity FROM pg_catalog.pg_class WHERE oid='public.surprise_delivery_calendar_exceptions'::regclass)
    AND NOT has_table_privilege('anon','public.surprise_delivery_state_schedules','SELECT')
    AND NOT has_table_privilege('authenticated','public.surprise_delivery_state_schedules','SELECT')
    AND NOT has_table_privilege('anon','public.surprise_delivery_calendar_exceptions','SELECT')
    AND NOT has_table_privilege('authenticated','public.surprise_delivery_calendar_exceptions','SELECT')
    AS surprise_delivery_calendar_security_ok,
  EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='surprise_delivery_zone_options' AND column_name='capacity_confirmed')
    AS surprise_delivery_local_capacity_ok,
  (SELECT relrowsecurity FROM pg_catalog.pg_class WHERE oid='public.reward_redemption_fulfilment_jobs'::regclass)
    AND NOT has_table_privilege('anon','public.reward_redemption_fulfilment_jobs','SELECT')
    AND NOT has_table_privilege('authenticated','public.reward_redemption_fulfilment_jobs','SELECT') AS rewards_fulfilment_private_ok,
  EXISTS (
    SELECT 1 FROM public.currencies WHERE currency_code = 'NGN'
  ) AS ngn_currency_ok,
  NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_class AS c
    JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relkind IN ('r', 'p')
      AND NOT c.relispartition
      AND c.relrowsecurity IS DISTINCT FROM TRUE
  ) AS public_rls_ok,
  (
    SELECT count(*) = 2
    FROM private.service_launch_config
    WHERE service_code IN ('digital_gift_cards', 'rewario_surprises')
      AND launch_state = 'disabled'
  ) AS services_disabled,
  (
    EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conrelid='public.reward_points_ledger'::regclass AND conname='reward_points_never_expire')
    AND EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conrelid='public.reward_earning_rules'::regclass AND conname='reward_earning_rules_points_never_expire')
    AND EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conrelid='public.reward_campaigns'::regclass AND conname='reward_campaigns_points_never_expire')
    AND NOT EXISTS (SELECT 1 FROM public.reward_points_ledger WHERE expires_at IS NOT NULL OR entry_type='expiration')
    AND NOT EXISTS (SELECT 1 FROM public.reward_earning_rules WHERE points_expiry_days IS NOT NULL)
    AND NOT EXISTS (SELECT 1 FROM public.reward_campaigns WHERE points_expiry_days IS NOT NULL)
  ) AS reward_points_never_expire_ok,
  (
    SELECT count(*) = 2
    FROM private.service_launch_readiness
    WHERE service_code IN ('digital_gift_cards', 'rewario_surprises')
      AND enforcement_ready = TRUE
      AND enforcement_version = '054_service_launch_transaction_guards'
      AND verified_at IS NOT NULL
  ) AS enforcement_readiness_ok,
  (
    SELECT count(*) = 11
    FROM information_schema.tables
    WHERE table_schema = 'public'
      AND table_name IN (
        'app_roles', 'permissions', 'role_permissions', 'currencies',
        'digital_gifts', 'gift_events', 'gift_value_accounts',
        'gift_value_ledger_entries', 'payment_transactions',
        'audit_logs', 'gift_redemption_orders'
      )
  ) AS core_tables_count,
  EXISTS (
    SELECT 1 FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname IN ('pricing_rule_change_requests','pricing_rule_versions','pricing_rule_revision_requests') AND c.relrowsecurity
  ) AND (
    SELECT count(*) = 3 FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname IN ('pricing_rule_change_requests','pricing_rule_versions','pricing_rule_revision_requests') AND c.relrowsecurity
  ) AS pricing_governance_rls_ok,
  (
    SELECT count(*) = 1
    FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'vtu_transactions'
      AND c.relrowsecurity = TRUE
  ) AS vtu_transaction_rls_ok,
  (SELECT relrowsecurity FROM pg_catalog.pg_class WHERE oid='public.support_ticket_action_requests'::regclass) AS support_actions_rls_ok,
  (SELECT relrowsecurity FROM pg_catalog.pg_class WHERE oid='public.support_ticket_assignment_requests'::regclass) AS support_assignment_rls_ok,
  (SELECT relrowsecurity FROM pg_catalog.pg_class WHERE oid='public.support_ticket_escalation_requests'::regclass) AS support_escalation_rls_ok,
  (SELECT relrowsecurity FROM pg_catalog.pg_class WHERE oid='public.support_sla_policies'::regclass) AS support_sla_policies_rls_ok,
  (SELECT relrowsecurity FROM pg_catalog.pg_class WHERE oid='public.support_ticket_sla'::regclass) AS support_ticket_sla_rls_ok,
  (SELECT relrowsecurity FROM pg_catalog.pg_class WHERE oid='public.support_sla_policy_requests'::regclass) AS support_sla_policy_requests_rls_ok,
  (SELECT relrowsecurity FROM pg_catalog.pg_class WHERE oid='public.support_sla_monitor_runs'::regclass) AS support_sla_monitor_runs_rls_ok,
  EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='support_sla_policies' AND column_name='sla_clock_mode')
    AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='support_ticket_sla' AND column_name='regional_setting_id')
    AND EXISTS (SELECT 1 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='private' AND p.proname='support_sla_add_business_minutes' AND p.prosecdef=TRUE AND pg_catalog.array_to_string(p.proconfig,',') LIKE '%search_path=""%') AS support_sla_business_clock_ok,
  EXISTS (SELECT 1 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname='admin_support_sla_policy_save_with_clock_atomic' AND p.prosecdef=TRUE AND pg_catalog.array_to_string(p.proconfig,',') LIKE '%search_path=""%') AS support_sla_clock_admin_ok,
  EXISTS (SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relname='support_ticket_sla_pauses' AND c.relrowsecurity=TRUE)
    AND NOT has_table_privilege('anon','public.support_ticket_sla_pauses','SELECT')
    AND NOT has_table_privilege('authenticated','public.support_ticket_sla_pauses','SELECT') AS support_sla_pause_private_ok,
  EXISTS (SELECT 1 FROM pg_catalog.pg_trigger t JOIN pg_catalog.pg_class c ON c.oid=t.tgrelid WHERE c.relname='support_tickets' AND t.tgname='manage_support_ticket_sla_customer_pause' AND NOT t.tgisinternal) AS support_sla_pause_trigger_ok,
  NOT has_table_privilege('anon','public.support_sla_monitor_runs','SELECT')
    AND NOT has_table_privilege('authenticated','public.support_sla_monitor_runs','SELECT') AS support_sla_monitor_runs_private_ok,
  NOT has_table_privilege('anon','public.support_sla_policy_requests','SELECT')
    AND NOT has_table_privilege('authenticated','public.support_sla_policy_requests','SELECT') AS support_sla_policy_requests_private_ok,
  NOT has_table_privilege('anon','public.support_sla_policies','SELECT')
    AND NOT has_table_privilege('authenticated','public.support_sla_policies','SELECT')
    AND NOT has_table_privilege('anon','public.support_ticket_sla','SELECT')
    AND NOT has_table_privilege('authenticated','public.support_ticket_sla','SELECT') AS support_sla_private_ok,
  NOT has_table_privilege('anon','public.support_ticket_escalation_requests','SELECT')
    AND NOT has_table_privilege('authenticated','public.support_ticket_escalation_requests','SELECT') AS support_escalation_private_ok,
  NOT has_table_privilege('anon','public.support_ticket_assignment_requests','SELECT')
    AND NOT has_table_privilege('authenticated','public.support_ticket_assignment_requests','SELECT') AS support_assignment_private_ok,
  NOT has_table_privilege('anon','public.support_ticket_action_requests','SELECT')
    AND NOT has_table_privilege('authenticated','public.support_ticket_action_requests','SELECT') AS support_actions_private_ok,
  (SELECT relrowsecurity FROM pg_catalog.pg_class WHERE oid='public.support_sla_warning_policies'::regclass) AS support_sla_warning_policies_rls_ok,
  NOT has_table_privilege('anon','public.support_sla_warning_policies','SELECT')
    AND NOT has_table_privilege('authenticated','public.support_sla_warning_policies','SELECT')
    AND NOT has_table_privilege('anon','public.support_sla_warning_policies','INSERT')
    AND NOT has_table_privilege('authenticated','public.support_sla_warning_policies','INSERT') AS support_sla_warning_policies_private_ok,
  EXISTS (SELECT 1 FROM pg_catalog.pg_trigger t JOIN pg_catalog.pg_class c ON c.oid=t.tgrelid
    WHERE c.relname='support_ticket_events' AND t.tgname='notify_support_sla_warning_staff_only' AND NOT t.tgisinternal)
    AS support_sla_warning_trigger_ok,

  (SELECT prosecdef FROM pg_catalog.pg_proc WHERE oid='public.admin_support_sla_performance_report(uuid,timestamp with time zone,timestamp with time zone)'::regprocedure) AS support_sla_report_security_definer,
  NOT has_function_privilege('anon','public.admin_support_sla_performance_report(uuid,timestamp with time zone,timestamp with time zone)','EXECUTE')
   AND NOT has_function_privilege('authenticated','public.admin_support_sla_performance_report(uuid,timestamp with time zone,timestamp with time zone)','EXECUTE')
   AS support_sla_report_private_execution,
  EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='surprise_print_options' AND column_name='is_temporarily_unavailable') AS physical_card_pause_column_ok,
  position('print_option_paused' in pg_get_functiondef('public.apply_physical_card_catalogue_admin_action(uuid,text,uuid,text,text)'::regprocedure)) > 0
   AND position('print_option_resumed' in pg_get_functiondef('public.apply_physical_card_catalogue_admin_action(uuid,text,uuid,text,text)'::regprocedure)) > 0 AS physical_card_pause_rpc_ok,
  (SELECT relrowsecurity FROM pg_catalog.pg_class WHERE oid='public.partner_service_admin_action_requests'::regclass) AS partner_service_action_requests_rls_ok,
  NOT has_table_privilege('anon','public.partner_service_admin_action_requests','SELECT')
    AND NOT has_table_privilege('authenticated','public.partner_service_admin_action_requests','SELECT')
    AND NOT has_table_privilege('service_role','public.partner_service_admin_action_requests','INSERT') AS partner_service_action_requests_private_ok,
  EXISTS (SELECT 1 FROM pg_catalog.pg_proc p WHERE p.oid='public.admin_partner_service_availability_action_atomic(uuid,text,uuid,text,text,timestamp with time zone,uuid,text,text)'::regprocedure AND p.prosecdef=TRUE AND pg_catalog.array_to_string(p.proconfig,',') LIKE '%search_path=""%') AS partner_service_action_rpc_security_definer,
  NOT has_function_privilege('anon','public.admin_partner_service_availability_action_atomic(uuid,text,uuid,text,text,timestamp with time zone,uuid,text,text)','EXECUTE')
    AND NOT has_function_privilege('authenticated','public.admin_partner_service_availability_action_atomic(uuid,text,uuid,text,text,timestamp with time zone,uuid,text,text)','EXECUTE') AS partner_service_action_rpc_private,
  (SELECT relrowsecurity FROM pg_catalog.pg_class WHERE oid='public.payment_provider_routing_audit'::regclass) AS payment_gateway_audit_rls_ok,
  NOT has_table_privilege('anon','public.payment_provider_routing_audit','SELECT')
    AND NOT has_table_privilege('authenticated','public.payment_provider_routing_audit','SELECT')
    AND NOT has_table_privilege('anon','public.payment_provider_routing_audit','INSERT')
    AND NOT has_table_privilege('authenticated','public.payment_provider_routing_audit','INSERT') AS payment_gateway_audit_private_ok,
  NOT has_function_privilege('anon','public.admin_set_primary_payment_route(uuid,uuid,text,text,timestamp with time zone)','EXECUTE')
    AND NOT has_function_privilege('authenticated','public.admin_set_primary_payment_route(uuid,uuid,text,text,timestamp with time zone)','EXECUTE')
    AND NOT has_function_privilege('anon','public.admin_set_payment_route_enabled(uuid,uuid,boolean,text,text,timestamp with time zone)','EXECUTE')
    AND NOT has_function_privilege('authenticated','public.admin_set_payment_route_enabled(uuid,uuid,boolean,text,text,timestamp with time zone)','EXECUTE')
    AND NOT has_function_privilege('anon','public.admin_register_payment_gateway_route(uuid,text,text,text,uuid,text,text,text,text,text)','EXECUTE')
    AND NOT has_function_privilege('authenticated','public.admin_register_payment_gateway_route(uuid,text,text,text,uuid,text,text,text,text,text)','EXECUTE') AS payment_gateway_rpc_private_ok,
  (SELECT relrowsecurity FROM pg_catalog.pg_class WHERE oid='public.recipient_portrait_access_events'::regclass) AS recipient_portrait_access_audit_rls_ok,
  NOT has_table_privilege('anon','public.recipient_portrait_access_events','SELECT')
    AND NOT has_table_privilege('authenticated','public.recipient_portrait_access_events','SELECT')
    AND NOT has_table_privilege('anon','public.recipient_portrait_access_events','INSERT')
    AND NOT has_table_privilege('authenticated','public.recipient_portrait_access_events','INSERT')
    AND NOT has_table_privilege('service_role','public.recipient_portrait_access_events','UPDATE')
    AND NOT has_table_privilege('service_role','public.recipient_portrait_access_events','DELETE') AS recipient_portrait_access_audit_private_ok,
  NOT has_table_privilege('anon','public.vtu_transactions','SELECT')
    AND NOT has_table_privilege('authenticated','public.vtu_transactions','SELECT')
    AS vtu_transaction_private_ok,
  (SELECT relrowsecurity FROM pg_catalog.pg_class WHERE oid='public.reward_redemption_reservations'::regclass)
    AND (SELECT relrowsecurity FROM pg_catalog.pg_class WHERE oid='public.reward_redemption_events'::regclass)
    AND NOT has_table_privilege('anon','public.reward_redemption_reservations','SELECT')
    AND NOT has_table_privilege('authenticated','public.reward_redemption_reservations','SELECT')
    AND NOT has_table_privilege('anon','public.reward_redemption_events','SELECT')
    AND NOT has_table_privilege('authenticated','public.reward_redemption_events','SELECT')
    AND NOT has_table_privilege('service_role','public.reward_redemption_events','UPDATE')
    AND NOT has_table_privilege('service_role','public.reward_redemption_events','DELETE')
    AND has_function_privilege('service_role','public.reserve_reward_redemption_atomic(uuid,uuid,text)','EXECUTE')
    AND has_function_privilege('service_role','public.cancel_reward_redemption_atomic(uuid,uuid)','EXECUTE')
    AND NOT has_function_privilege('authenticated','public.reserve_reward_redemption_atomic(uuid,uuid,text)','EXECUTE')
    AND NOT has_function_privilege('authenticated','public.cancel_reward_redemption_atomic(uuid,uuid)','EXECUTE')
    AS rewards_reservation_security_ok,
  (SELECT relrowsecurity FROM pg_catalog.pg_class WHERE oid='public.reward_catalogue_items'::regclass)
    AND NOT has_table_privilege('anon','public.reward_catalogue_items','SELECT')
    AND NOT has_table_privilege('authenticated','public.reward_catalogue_items','SELECT')
    AND has_table_privilege('service_role','public.reward_catalogue_items','SELECT')
    AS reward_catalogue_private_ok;

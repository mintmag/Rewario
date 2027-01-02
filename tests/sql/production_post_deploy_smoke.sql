-- Read-only production verification after the controlled migration push.
-- This query deliberately returns booleans rather than changing database state.
SELECT
  (SELECT count(*) = 125 FROM supabase_migrations.schema_migrations) AS migration_count_ok,
  (SELECT relrowsecurity FROM pg_catalog.pg_class WHERE oid='public.supplier_invoices'::regclass)
    AND NOT has_table_privilege('anon','public.supplier_invoices','SELECT')
    AND NOT has_table_privilege('authenticated','public.supplier_invoices','SELECT') AS supplier_invoice_private_ok,
  (SELECT relrowsecurity FROM pg_catalog.pg_class WHERE oid='public.supplier_invoice_upload_sessions'::regclass)
    AND NOT has_table_privilege('anon','public.supplier_invoice_upload_sessions','SELECT')
    AND NOT has_table_privilege('authenticated','public.supplier_invoice_upload_sessions','SELECT') AS supplier_invoice_upload_sessions_private_ok,
  EXISTS (SELECT 1 FROM storage.buckets WHERE id='rewario-supplier-invoices-private' AND public=false AND file_size_limit=10485760
    AND allowed_mime_types @> ARRAY['application/pdf']::text[]) AS supplier_invoice_bucket_private_ok,
  NOT has_function_privilege('anon','public.create_supplier_invoice_upload_session(uuid,uuid,text,uuid,uuid,text,date,text,bigint,text,bigint,text,text)','EXECUTE')
    AND NOT has_function_privilege('authenticated','public.create_supplier_invoice_upload_session(uuid,uuid,text,uuid,uuid,text,date,text,bigint,text,bigint,text,text)','EXECUTE')
    AND has_function_privilege('service_role','public.create_supplier_invoice_upload_session(uuid,uuid,text,uuid,uuid,text,date,text,bigint,text,bigint,text,text)','EXECUTE')
    AND NOT has_function_privilege('anon','public.complete_supplier_invoice_upload(uuid,text,uuid,boolean,text)','EXECUTE')
    AND NOT has_function_privilege('authenticated','public.complete_supplier_invoice_upload(uuid,text,uuid,boolean,text)','EXECUTE')
    AND has_function_privilege('service_role','public.complete_supplier_invoice_upload(uuid,text,uuid,boolean,text)','EXECUTE')
    AND NOT has_function_privilege('anon','public.review_supplier_invoice_atomic(uuid,text,uuid,text,text,text)','EXECUTE')
    AND NOT has_function_privilege('authenticated','public.review_supplier_invoice_atomic(uuid,text,uuid,text,text,text)','EXECUTE')
    AND has_function_privilege('service_role','public.review_supplier_invoice_atomic(uuid,text,uuid,text,text,text)','EXECUTE')
    AND NOT has_function_privilege('anon','public.approve_supplier_invoice_atomic(uuid,text,uuid,text,text)','EXECUTE')
    AND NOT has_function_privilege('authenticated','public.approve_supplier_invoice_atomic(uuid,text,uuid,text,text)','EXECUTE')
    AND has_function_privilege('service_role','public.approve_supplier_invoice_atomic(uuid,text,uuid,text,text)','EXECUTE') AS supplier_invoice_rpc_private_ok,
  EXISTS (SELECT 1 FROM pg_constraint WHERE conname='communication_conversations_provider_thread_unique') AS communications_email_thread_unique_ok,
  EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='communication_messages' AND column_name='email_message_id') AS communications_email_message_headers_ok,
  (SELECT relrowsecurity FROM pg_catalog.pg_class WHERE oid='public.communication_message_attachments'::regclass) AND NOT has_table_privilege('anon','public.communication_message_attachments','SELECT') AND NOT has_table_privilege('authenticated','public.communication_message_attachments','SELECT') AS communications_attachments_private_ok,
  (SELECT relrowsecurity FROM pg_catalog.pg_class WHERE oid='public.communication_channel_preferences'::regclass) AND NOT has_table_privilege('anon','public.communication_channel_preferences','SELECT') AND NOT has_table_privilege('authenticated','public.communication_channel_preferences','SELECT') AS communications_channel_preferences_private_ok,
  (SELECT relrowsecurity FROM pg_catalog.pg_class WHERE oid='public.communication_channel_preference_events'::regclass) AND NOT has_table_privilege('anon','public.communication_channel_preference_events','SELECT') AND NOT has_table_privilege('authenticated','public.communication_channel_preference_events','SELECT') AND NOT has_table_privilege('service_role','public.communication_channel_preference_events','UPDATE') AND NOT has_table_privilege('service_role','public.communication_channel_preference_events','DELETE') AS communications_channel_preference_events_private_ok,
  NOT has_function_privilege('anon','public.record_communication_channel_preference(text,text,text,text,text,text,text,text,timestamptz,text,uuid)','EXECUTE') AND NOT has_function_privilege('authenticated','public.record_communication_channel_preference(text,text,text,text,text,text,text,text,timestamptz,text,uuid)','EXECUTE') AND has_function_privilege('service_role','public.record_communication_channel_preference(text,text,text,text,text,text,text,text,timestamptz,text,uuid)','EXECUTE') AS communications_channel_preference_rpc_private_ok,
  (SELECT relrowsecurity FROM pg_catalog.pg_class WHERE oid='public.communication_outbound_replies'::regclass) AND NOT has_table_privilege('anon','public.communication_outbound_replies','SELECT') AND NOT has_table_privilege('authenticated','public.communication_outbound_replies','SELECT') AS communications_outbound_replies_private_ok,
  (SELECT relrowsecurity FROM pg_catalog.pg_class WHERE oid='public.communication_outbound_reply_events'::regclass) AND NOT has_table_privilege('anon','public.communication_outbound_reply_events','SELECT') AND NOT has_table_privilege('authenticated','public.communication_outbound_reply_events','SELECT') AS communications_outbound_events_private_ok,
  EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid='public.communication_outbound_reply_events'::regclass AND tgname='communication_outbound_reply_events_append_only' AND NOT tgisinternal) AS communications_outbound_events_append_only_ok,
  EXISTS (SELECT 1 FROM storage.buckets WHERE id='communication-quarantine' AND public=false AND file_size_limit=8388608) AS communications_quarantine_bucket_private_ok,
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
    AS reward_catalogue_private_ok,
  (SELECT relrowsecurity FROM pg_catalog.pg_class WHERE oid='public.communication_conversation_assignments'::regclass)
    AND NOT has_table_privilege('anon','public.communication_conversation_assignments','SELECT')
    AND NOT has_table_privilege('authenticated','public.communication_conversation_assignments','SELECT') AS communications_assignment_private_ok,
  (SELECT relrowsecurity FROM pg_catalog.pg_class WHERE oid='public.communication_conversation_assignment_events'::regclass)
    AND NOT has_table_privilege('anon','public.communication_conversation_assignment_events','SELECT')
    AND NOT has_table_privilege('authenticated','public.communication_conversation_assignment_events','SELECT') AS communications_assignment_events_private_ok,
  NOT has_function_privilege('anon','public.admin_communication_conversation_assign_atomic(uuid,uuid,uuid,uuid,text,text)','EXECUTE')
    AND NOT has_function_privilege('authenticated','public.admin_communication_conversation_assign_atomic(uuid,uuid,uuid,uuid,text,text)','EXECUTE')
    AND has_function_privilege('service_role','public.admin_communication_conversation_assign_atomic(uuid,uuid,uuid,uuid,text,text)','EXECUTE') AS communications_assignment_rpc_private_ok,
  (SELECT relrowsecurity FROM pg_catalog.pg_class WHERE oid='public.communication_outbound_whatsapp_replies'::regclass)
    AND NOT has_table_privilege('anon','public.communication_outbound_whatsapp_replies','SELECT')
    AND NOT has_table_privilege('authenticated','public.communication_outbound_whatsapp_replies','SELECT') AS communications_whatsapp_outbound_private_ok,
(SELECT relrowsecurity FROM pg_catalog.pg_class WHERE oid='public.communication_outbound_whatsapp_events'::regclass)
    AND NOT has_table_privilege('anon','public.communication_outbound_whatsapp_events','SELECT')
    AND NOT has_table_privilege('authenticated','public.communication_outbound_whatsapp_events','SELECT') AS communications_whatsapp_events_private_ok,
  (SELECT relrowsecurity FROM pg_catalog.pg_class WHERE oid='public.communication_whatsapp_preferences'::regclass)
    AND NOT has_table_privilege('anon','public.communication_whatsapp_preferences','SELECT')
    AND NOT has_table_privilege('authenticated','public.communication_whatsapp_preferences','SELECT') AS communications_whatsapp_preferences_private_ok,
  (SELECT relrowsecurity FROM pg_catalog.pg_class WHERE oid='public.communication_whatsapp_preference_events'::regclass)
    AND NOT has_table_privilege('anon','public.communication_whatsapp_preference_events','SELECT')
    AND NOT has_table_privilege('authenticated','public.communication_whatsapp_preference_events','SELECT')
    AND NOT has_table_privilege('service_role','public.communication_whatsapp_preference_events','UPDATE')
    AND NOT has_table_privilege('service_role','public.communication_whatsapp_preference_events','DELETE') AS communications_whatsapp_preference_events_private_ok,
  NOT has_function_privilege('anon','public.record_communication_whatsapp_support_preference(text,text,text,text,timestamptz)','EXECUTE')
    AND NOT has_function_privilege('authenticated','public.record_communication_whatsapp_support_preference(text,text,text,text,timestamptz)','EXECUTE')
    AND has_function_privilege('service_role','public.record_communication_whatsapp_support_preference(text,text,text,text,timestamptz)','EXECUTE') AS communications_whatsapp_preference_rpc_private_ok,
  EXISTS (SELECT 1 FROM pg_catalog.pg_trigger t JOIN pg_catalog.pg_class c ON c.oid=t.tgrelid
    WHERE c.relname='communication_whatsapp_preference_events' AND t.tgname='communication_whatsapp_preference_events_append_only' AND NOT t.tgisinternal)
    AS communications_whatsapp_preference_events_append_only_ok,
  (SELECT relrowsecurity FROM pg_catalog.pg_class WHERE oid='public.communication_identity_link_events'::regclass)
    AND NOT has_table_privilege('anon','public.communication_identity_link_events','SELECT')
    AND NOT has_table_privilege('authenticated','public.communication_identity_link_events','SELECT') AS communications_identity_events_private_ok,
  NOT has_function_privilege('anon','public.admin_match_communication_customer_atomic(uuid,uuid,text,text)','EXECUTE')
    AND NOT has_function_privilege('authenticated','public.admin_match_communication_customer_atomic(uuid,uuid,text,text)','EXECUTE')
    AND has_function_privilege('service_role','public.admin_match_communication_customer_atomic(uuid,uuid,text,text)','EXECUTE') AS communications_identity_rpc_private_ok,
  EXISTS (SELECT 1 FROM pg_catalog.pg_trigger t JOIN pg_catalog.pg_class c ON c.oid=t.tgrelid
    WHERE c.relname='communication_identity_link_events' AND t.tgname='communication_identity_link_events_append_only' AND NOT t.tgisinternal)
    AS communications_identity_audit_append_only_ok;

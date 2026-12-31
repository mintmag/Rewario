-- Stage 9.5.195 — SLA pause/resume and waiting-state isolation smoke test.
DO $$
DECLARE
  v_region_id UUID := gen_random_uuid();
  v_policy_id UUID := gen_random_uuid();
  v_ticket_id UUID := gen_random_uuid();
  v_business_policy_id UUID := gen_random_uuid();
  v_business_ticket_id UUID := gen_random_uuid();
  v_created_at TIMESTAMPTZ := pg_catalog.now()-INTERVAL '2 hours';
  v_original_due TIMESTAMPTZ;
  v_first_due TIMESTAMPTZ;
  v_business_due TIMESTAMPTZ;
  v_business_first_due TIMESTAMPTZ;
  v_business_seconds BIGINT;
  v_pause public.support_ticket_sla_pauses%ROWTYPE;
  v_sla public.support_ticket_sla%ROWTYPE;
BEGIN
  INSERT INTO public.regional_operating_settings(
    id,country_code,state_code,region_name,region_scope,currency_code,
    timezone_name,support_enabled,region_status
  ) VALUES (
    v_region_id,'NG','PAUSE-TEST','SLA pause smoke region','state','NGN',
    'Africa/Lagos',TRUE,'active'
  );
  INSERT INTO public.regional_support_hours(
    regional_setting_id,day_of_week,is_open,opens_at,closes_at,timezone_name,break_starts_at,break_ends_at
  )
  SELECT v_region_id,d,TRUE,'09:00','17:00','Africa/Lagos','12:00','13:00'
  FROM generate_series(0,6) d;

  SELECT private.support_sla_business_seconds_between(
    '2026-12-21 11:00:00+01'::TIMESTAMPTZ,
    '2026-12-21 14:00:00+01'::TIMESTAMPTZ,v_region_id
  ) INTO v_business_seconds;
  IF v_business_seconds<>7200 THEN
    RAISE EXCEPTION 'Business-time accounting must subtract the regional lunch break; expected 7200 seconds, received %.',v_business_seconds;
  END IF;

  INSERT INTO public.support_sla_policies(
    id,policy_code,policy_name,country_code,state_code,ticket_category,
    first_response_minutes,resolution_minutes,sla_clock_mode,is_active
  ) VALUES (
    v_policy_id,'sla-pause-smoke-'||pg_catalog.substr(v_policy_id::TEXT,1,8),
    'Pause smoke policy','NG','PAUSE-TEST','technical',30,240,'calendar_minutes',TRUE
  );

  INSERT INTO public.support_tickets(
    id,ticket_reference,country_code,state_code,regional_setting_id,
    ticket_category,subject,initial_message,priority,ticket_status,created_at,updated_at
  ) VALUES (
    v_ticket_id,'SLA-PAUSE-SMOKE-'||pg_catalog.substr(v_ticket_id::TEXT,1,8),
    'NG','PAUSE-TEST',v_region_id,'technical','SLA pause smoke test',
    'Verify resolution SLA pause/resume.','normal','open',v_created_at,v_created_at
  );

  SELECT resolution_due_at,first_response_due_at INTO v_original_due,v_first_due
  FROM public.support_ticket_sla WHERE ticket_id=v_ticket_id;
  IF v_original_due IS NULL OR v_first_due IS NULL THEN RAISE EXCEPTION 'Ticket SLA snapshot missing.'; END IF;

  -- Waiting for an internal team must not pause either SLA clock.
  UPDATE public.support_tickets SET ticket_status='waiting_for_internal_team',updated_at=pg_catalog.now()
  WHERE id=v_ticket_id;
  IF EXISTS(SELECT 1 FROM public.support_ticket_sla_pauses WHERE ticket_id=v_ticket_id AND resumed_at IS NULL) THEN
    RAISE EXCEPTION 'Internal-team waiting incorrectly paused the resolution SLA.';
  END IF;

  -- Customer waiting pauses resolution only; first-response due time is unchanged.
  UPDATE public.support_tickets SET ticket_status='waiting_for_customer',updated_at=pg_catalog.now()
  WHERE id=v_ticket_id;
  SELECT * INTO v_pause FROM public.support_ticket_sla_pauses
  WHERE ticket_id=v_ticket_id AND resumed_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'Customer waiting did not create an active SLA pause.'; END IF;
  SELECT * INTO v_sla FROM public.support_ticket_sla WHERE ticket_id=v_ticket_id;
  IF v_sla.resolution_due_at<>'infinity'::TIMESTAMPTZ THEN
    RAISE EXCEPTION 'Resolution deadline was not suspended while waiting for customer.';
  END IF;

  PERFORM pg_catalog.pg_sleep(1.1);
  UPDATE public.support_tickets SET ticket_status='in_progress',updated_at=pg_catalog.now()
  WHERE id=v_ticket_id;
  SELECT * INTO v_pause FROM public.support_ticket_sla_pauses WHERE id=v_pause.id;
  SELECT * INTO v_sla FROM public.support_ticket_sla WHERE ticket_id=v_ticket_id;
  IF v_pause.resumed_at IS NULL OR v_pause.paused_seconds<1
     OR v_sla.resolution_due_at<=v_pause.prior_resolution_due_at
     OR v_sla.resolution_due_at='infinity'::TIMESTAMPTZ THEN
    RAISE EXCEPTION 'Customer waiting did not resume and extend the resolution deadline.';
  END IF;
  IF v_sla.first_response_due_at IS DISTINCT FROM v_first_due THEN
    RAISE EXCEPTION 'First-response SLA deadline changed during a resolution pause.';
  END IF;
  IF NOT EXISTS(SELECT 1 FROM public.support_ticket_events WHERE ticket_id=v_ticket_id AND event_type='sla_resolution_paused')
     OR NOT EXISTS(SELECT 1 FROM public.support_ticket_events WHERE ticket_id=v_ticket_id AND event_type='sla_resolution_resumed') THEN
    RAISE EXCEPTION 'SLA pause/resume history events were not recorded.';
  END IF;
  IF (
    SELECT count(*) FROM public.audit_logs
    WHERE target_type='support_ticket' AND target_id=v_ticket_id::TEXT
      AND action IN ('support.sla_resolution_paused','support.sla_resolution_resumed')
  )<>2 THEN
    RAISE EXCEPTION 'System audit records for SLA pause and resume were not written.';
  END IF;
  IF (
    SELECT count(*) FROM public.administrative_activity_logs
    WHERE target_type='support_ticket' AND target_id=v_ticket_id::TEXT
      AND change_summary IN ('Resolution SLA paused while awaiting customer.','Resolution SLA resumed after customer wait.')
  )<>2 THEN
    RAISE EXCEPTION 'Administrative activity records for SLA pause and resume were not written.';
  END IF;


  INSERT INTO public.support_sla_policies(
    id,policy_code,policy_name,country_code,state_code,ticket_category,
    first_response_minutes,resolution_minutes,sla_clock_mode,is_active
  ) VALUES (
    v_business_policy_id,'sla-business-pause-'||pg_catalog.substr(v_business_policy_id::TEXT,1,8),
    'Business-minute pause policy','NG','PAUSE-TEST','mobility',30,240,'business_minutes',TRUE
  );

  INSERT INTO public.support_tickets(
    id,ticket_reference,country_code,state_code,regional_setting_id,
    ticket_category,subject,initial_message,priority,ticket_status,created_at,updated_at
  ) VALUES (
    v_business_ticket_id,'SLA-BUSINESS-PAUSE-'||pg_catalog.substr(v_business_ticket_id::TEXT,1,8),
    'NG','PAUSE-TEST',v_region_id,'mobility','Business SLA pause smoke test',
    'Verify regional working-time pause/resume.','normal','open',v_created_at,v_created_at
  );

  SELECT resolution_due_at,first_response_due_at INTO v_business_due,v_business_first_due
  FROM public.support_ticket_sla WHERE ticket_id=v_business_ticket_id;
  IF v_business_due IS NULL OR v_business_first_due IS NULL THEN
    RAISE EXCEPTION 'Business-minute ticket SLA snapshot missing.';
  END IF;

  UPDATE public.support_tickets SET ticket_status='waiting_for_customer',updated_at=pg_catalog.now()
  WHERE id=v_business_ticket_id;
  SELECT * INTO v_pause FROM public.support_ticket_sla_pauses
  WHERE ticket_id=v_business_ticket_id AND resumed_at IS NULL;
  IF NOT FOUND OR v_pause.clock_mode<>'business_minutes' THEN
    RAISE EXCEPTION 'Business-minute customer waiting did not create a regional SLA pause.';
  END IF;

  UPDATE public.support_tickets SET ticket_status='in_progress',updated_at=pg_catalog.now()
  WHERE id=v_business_ticket_id;
  SELECT * INTO v_pause FROM public.support_ticket_sla_pauses
  WHERE ticket_id=v_business_ticket_id ORDER BY started_at DESC LIMIT 1;
  SELECT * INTO v_sla FROM public.support_ticket_sla WHERE ticket_id=v_business_ticket_id;
  IF v_pause.resumed_at IS NULL OR v_pause.paused_business_seconds IS NULL
     OR v_sla.sla_clock_mode<>'business_minutes'
     OR v_sla.resolution_due_at='infinity'::TIMESTAMPTZ
     OR v_sla.first_response_due_at IS DISTINCT FROM v_business_first_due THEN
    RAISE EXCEPTION 'Business-minute SLA did not resume with its regional working-time snapshot.';
  END IF;

  DELETE FROM public.support_ticket_events WHERE ticket_id IN (v_ticket_id,v_business_ticket_id);
  DELETE FROM public.support_ticket_sla_pauses WHERE ticket_id IN (v_ticket_id,v_business_ticket_id);
  DELETE FROM public.support_ticket_sla WHERE ticket_id IN (v_ticket_id,v_business_ticket_id);
  DELETE FROM public.support_tickets WHERE id IN (v_ticket_id,v_business_ticket_id);
  DELETE FROM public.support_sla_policies WHERE id IN (v_policy_id,v_business_policy_id);
  DELETE FROM public.regional_support_hours WHERE regional_setting_id=v_region_id;
  DELETE FROM public.regional_operating_settings WHERE id=v_region_id;
END $$;

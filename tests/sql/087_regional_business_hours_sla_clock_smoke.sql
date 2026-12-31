-- Stage 9.5.193 — regional business-minute SLA clock and holiday override smoke test.
DO $$
DECLARE
  v_region_id UUID := gen_random_uuid();
  v_policy_id UUID := gen_random_uuid();
  v_ticket_id UUID := gen_random_uuid();
  v_created_at TIMESTAMPTZ := '2026-12-21 16:00:00+01'::TIMESTAMPTZ;
  v_sla public.support_ticket_sla%ROWTYPE;
BEGIN
  INSERT INTO public.regional_operating_settings(
    id,country_code,state_code,region_name,region_scope,currency_code,
    timezone_name,support_enabled,region_status
  ) VALUES (
    v_region_id,'NG','TEST-STATE','SLA business-hours smoke region','state','NGN',
    'Africa/Lagos',TRUE,'active'
  );

  INSERT INTO public.regional_support_hours(
    regional_setting_id,day_of_week,is_open,opens_at,closes_at,
    break_starts_at,break_ends_at,timezone_name
  ) VALUES
    (v_region_id,1,TRUE,'09:00','17:00','12:00','13:00','Africa/Lagos'),
    (v_region_id,2,TRUE,'09:00','17:00',NULL,NULL,'Africa/Lagos'),
    (v_region_id,3,TRUE,'09:00','17:00',NULL,NULL,'Africa/Lagos');

  INSERT INTO public.regional_support_holidays(
    country_code,state_code,holiday_name,holiday_date,closure_type,holiday_status
  ) VALUES (
    'NG','TEST-STATE','SLA smoke full-day closure','2026-12-22','full_day','active'
  );

  INSERT INTO public.support_sla_policies(
    id,policy_code,policy_name,country_code,state_code,ticket_category,
    first_response_minutes,resolution_minutes,sla_clock_mode,is_active
  ) VALUES (
    v_policy_id,'sla-business-smoke-'||pg_catalog.substr(v_policy_id::TEXT,1,8),
    'Business-minute smoke policy','NG','TEST-STATE','technical',
    120,240,'business_minutes',TRUE
  );

  INSERT INTO public.support_tickets(
    id,ticket_reference,country_code,state_code,regional_setting_id,
    ticket_category,subject,initial_message,priority,ticket_status,created_at,updated_at
  ) VALUES (
    v_ticket_id,'SLA-BUSINESS-SMOKE-'||pg_catalog.substr(v_ticket_id::TEXT,1,8),
    'NG','TEST-STATE',v_region_id,'technical','Business SLA smoke test',
    'Verify regional hours, breaks and holiday overrides.','normal','open',
    v_created_at,v_created_at
  );

  SELECT * INTO v_sla FROM public.support_ticket_sla WHERE ticket_id=v_ticket_id;
  IF NOT FOUND
     OR v_sla.sla_clock_mode <> 'business_minutes'
     OR v_sla.regional_setting_id <> v_region_id
     OR v_sla.timezone_name <> 'Africa/Lagos'
     OR v_sla.first_response_due_at <> '2026-12-23 10:00:00+01'::TIMESTAMPTZ
     OR v_sla.resolution_due_at <> '2026-12-23 12:00:00+01'::TIMESTAMPTZ THEN
    RAISE EXCEPTION 'Business-minute SLA did not account for regional hours, break and full-day holiday.';
  END IF;

  DELETE FROM public.support_ticket_events WHERE ticket_id=v_ticket_id;
  DELETE FROM public.support_ticket_messages WHERE ticket_id=v_ticket_id;
  DELETE FROM public.support_ticket_sla WHERE ticket_id=v_ticket_id;
  DELETE FROM public.support_tickets WHERE id=v_ticket_id;
  DELETE FROM public.support_sla_policies WHERE id=v_policy_id;
  DELETE FROM public.regional_support_holidays
    WHERE holiday_name='SLA smoke full-day closure' AND state_code='TEST-STATE';
  DELETE FROM public.regional_support_hours WHERE regional_setting_id=v_region_id;
  DELETE FROM public.regional_operating_settings WHERE id=v_region_id;
END $$;

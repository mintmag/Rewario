-- Stage 9.5.195 — audited resolution-SLA pause/resume while awaiting the customer.
-- Only the resolution clock pauses. First-response deadlines continue independently.
BEGIN;

CREATE TABLE IF NOT EXISTS public.support_ticket_sla_pauses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id UUID NOT NULL REFERENCES public.support_tickets(id) ON DELETE RESTRICT,
  pause_reason TEXT NOT NULL CHECK (pause_reason = 'waiting_for_customer'),
  clock_mode TEXT NOT NULL CHECK (clock_mode IN ('calendar_minutes','business_minutes')),
  started_at TIMESTAMPTZ NOT NULL,
  resumed_at TIMESTAMPTZ,
  prior_resolution_due_at TIMESTAMPTZ NOT NULL,
  paused_seconds BIGINT,
  paused_business_seconds BIGINT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT support_ticket_sla_pause_interval_valid CHECK (
    resumed_at IS NULL OR resumed_at >= started_at
  ),
  CONSTRAINT support_ticket_sla_pause_seconds_valid CHECK (
    (resumed_at IS NULL AND paused_seconds IS NULL AND paused_business_seconds IS NULL)
    OR (resumed_at IS NOT NULL AND paused_seconds >= 0 AND paused_business_seconds >= 0)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_support_ticket_sla_one_active_pause
ON public.support_ticket_sla_pauses(ticket_id)
WHERE resumed_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_support_ticket_sla_pause_history
ON public.support_ticket_sla_pauses(ticket_id,started_at DESC);

ALTER TABLE public.support_ticket_sla_pauses ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.support_ticket_sla_pauses FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON TABLE public.support_ticket_sla_pauses TO service_role;

ALTER TABLE public.support_ticket_events
 DROP CONSTRAINT IF EXISTS support_ticket_events_event_type_check;
ALTER TABLE public.support_ticket_events
 ADD CONSTRAINT support_ticket_events_event_type_check CHECK (event_type IN (
  'ticket_created','ticket_assigned','ticket_reassigned','status_changed',
  'priority_changed','customer_replied','agent_replied','internal_note_added',
  'escalated','resolved','closed','reopened','rating_submitted','other',
  'sla_first_response_breached','sla_resolution_breached',
  'sla_resolution_paused','sla_resolution_resumed'
 ));

CREATE OR REPLACE FUNCTION private.support_sla_business_seconds_between(
  p_started_at TIMESTAMPTZ,
  p_ended_at TIMESTAMPTZ,
  p_regional_setting_id UUID
)
RETURNS BIGINT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_region public.regional_operating_settings%ROWTYPE;
  v_seconds NUMERIC;
BEGIN
  IF p_started_at IS NULL OR p_ended_at IS NULL OR p_regional_setting_id IS NULL THEN
    RAISE EXCEPTION 'A start, end and regional calendar are required.' USING ERRCODE='22023';
  END IF;
  IF p_ended_at <= p_started_at THEN RETURN 0; END IF;
  IF p_ended_at - p_started_at > INTERVAL '10 years' THEN
    RAISE EXCEPTION 'SLA pause interval exceeds the supported calendar range.' USING ERRCODE='22023';
  END IF;

  SELECT * INTO v_region
  FROM public.regional_operating_settings
  WHERE id=p_regional_setting_id;
  IF NOT FOUND OR v_region.timezone_name IS NULL OR NOT EXISTS(
    SELECT 1 FROM pg_catalog.pg_timezone_names WHERE name=v_region.timezone_name
  ) THEN
    RAISE EXCEPTION 'An active regional support calendar with a valid time zone is required.'
      USING ERRCODE='22023';
  END IF;

  WITH days AS (
    SELECT gs::DATE AS local_day
    FROM pg_catalog.generate_series(
      (p_started_at AT TIME ZONE v_region.timezone_name)::DATE,
      (p_ended_at AT TIME ZONE v_region.timezone_name)::DATE,
      INTERVAL '1 day'
    ) gs
  ), schedules AS (
    SELECT d.local_day,
      CASE
        WHEN holiday.closure_type='full_day' THEN NULL
        WHEN holiday.closure_type IN ('reduced_hours','special_hours') THEN holiday.opens_at
        WHEN weekly.is_open THEN weekly.opens_at
        ELSE NULL
      END AS opens_at,
      CASE
        WHEN holiday.closure_type='full_day' THEN NULL
        WHEN holiday.closure_type IN ('reduced_hours','special_hours') THEN holiday.closes_at
        WHEN weekly.is_open THEN weekly.closes_at
        ELSE NULL
      END AS closes_at,
      CASE WHEN holiday.closure_type IN ('reduced_hours','special_hours','full_day')
        THEN NULL ELSE weekly.break_starts_at END AS break_starts_at,
      CASE WHEN holiday.closure_type IN ('reduced_hours','special_hours','full_day')
        THEN NULL ELSE weekly.break_ends_at END AS break_ends_at
    FROM days d
    LEFT JOIN LATERAL (
      SELECT h.* FROM public.regional_support_hours h
      WHERE h.regional_setting_id=p_regional_setting_id
        AND h.day_of_week=EXTRACT(DOW FROM d.local_day)::SMALLINT
      LIMIT 1
    ) weekly ON TRUE
    LEFT JOIN LATERAL (
      SELECT h.closure_type,h.opens_at,h.closes_at
      FROM public.regional_support_holidays h
      WHERE h.holiday_date=d.local_day AND h.holiday_status='active'
        AND h.country_code=v_region.country_code
        AND (h.state_code IS NULL OR h.state_code=v_region.state_code)
        AND (h.city_code IS NULL OR h.city_code=v_region.city_code)
      ORDER BY (h.city_code IS NOT NULL) DESC,(h.state_code IS NOT NULL) DESC
      LIMIT 1
    ) holiday ON TRUE
  ), intervals AS (
    SELECT
      GREATEST(p_started_at,(s.local_day+s.opens_at) AT TIME ZONE v_region.timezone_name) AS work_start,
      LEAST(p_ended_at,(s.local_day+s.closes_at) AT TIME ZONE v_region.timezone_name) AS work_end,
      CASE WHEN s.break_starts_at IS NOT NULL AND s.break_ends_at IS NOT NULL
        THEN GREATEST(p_started_at,(s.local_day+s.break_starts_at) AT TIME ZONE v_region.timezone_name)
        ELSE NULL END AS break_start,
      CASE WHEN s.break_starts_at IS NOT NULL AND s.break_ends_at IS NOT NULL
        THEN LEAST(p_ended_at,(s.local_day+s.break_ends_at) AT TIME ZONE v_region.timezone_name)
        ELSE NULL END AS break_end
    FROM schedules s
    WHERE s.opens_at IS NOT NULL AND s.closes_at IS NOT NULL
      AND s.opens_at<s.closes_at
  )
  SELECT COALESCE(SUM(
    GREATEST(0,EXTRACT(EPOCH FROM (work_end-work_start)))
    - CASE WHEN break_start IS NOT NULL AND break_end IS NOT NULL
      THEN GREATEST(0,EXTRACT(EPOCH FROM (break_end-break_start)))
      ELSE 0 END
  ),0)
  INTO v_seconds
  FROM intervals
  WHERE work_end>work_start;

  RETURN GREATEST(0,CEIL(v_seconds))::BIGINT;
END;
$$;

REVOKE ALL ON FUNCTION private.support_sla_business_seconds_between(TIMESTAMPTZ,TIMESTAMPTZ,UUID)
 FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.manage_support_ticket_sla_customer_pause()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_sla public.support_ticket_sla%ROWTYPE;
  v_pause public.support_ticket_sla_pauses%ROWTYPE;
  v_now TIMESTAMPTZ := COALESCE(NEW.updated_at,pg_catalog.now());
  v_elapsed_seconds BIGINT;
  v_business_seconds BIGINT;
  v_remaining_business_seconds BIGINT;
  v_adjusted_due TIMESTAMPTZ;
  v_audit_id UUID;
  v_before JSONB;
  v_after JSONB;
  v_action TEXT;
  v_event_type TEXT;
BEGIN
  IF OLD.ticket_status IS NOT DISTINCT FROM NEW.ticket_status THEN RETURN NEW; END IF;

  IF NEW.ticket_status='waiting_for_customer' AND OLD.ticket_status<>'waiting_for_customer' THEN
    SELECT * INTO v_sla FROM public.support_ticket_sla
    WHERE ticket_id=NEW.id FOR UPDATE;
    IF NOT FOUND OR v_sla.resolution_met_at IS NOT NULL
       OR v_sla.resolution_breached_at IS NOT NULL
       OR v_sla.resolution_due_at<=v_now THEN
      RETURN NEW;
    END IF;

    INSERT INTO public.support_ticket_sla_pauses(
      ticket_id,pause_reason,clock_mode,started_at,prior_resolution_due_at
    ) VALUES (
      NEW.id,'waiting_for_customer',v_sla.sla_clock_mode,v_now,v_sla.resolution_due_at
    ) RETURNING * INTO v_pause;

    UPDATE public.support_ticket_sla
    SET resolution_due_at='infinity'::TIMESTAMPTZ,updated_at=v_now
    WHERE ticket_id=NEW.id;

    v_event_type:='sla_resolution_paused';
    v_action:='support.sla_resolution_paused';
    v_before:=jsonb_build_object('resolution_due_at',v_sla.resolution_due_at);
    v_after:=jsonb_build_object('pause_id',v_pause.id,'reason','waiting_for_customer','paused_at',v_now);
  ELSIF OLD.ticket_status='waiting_for_customer' AND NEW.ticket_status<>'waiting_for_customer' THEN
    SELECT * INTO v_pause FROM public.support_ticket_sla_pauses
    WHERE ticket_id=NEW.id AND resumed_at IS NULL
    ORDER BY started_at DESC LIMIT 1 FOR UPDATE;
    IF NOT FOUND THEN RETURN NEW; END IF;

    v_elapsed_seconds:=GREATEST(0,CEIL(EXTRACT(EPOCH FROM (v_now-v_pause.started_at))))::BIGINT;
    IF v_pause.clock_mode='business_minutes' THEN
      v_business_seconds:=private.support_sla_business_seconds_between(
        v_pause.started_at,v_now,(SELECT regional_setting_id FROM public.support_ticket_sla WHERE ticket_id=NEW.id)
      );
      IF v_pause.prior_resolution_due_at>v_pause.started_at THEN
        v_remaining_business_seconds:=private.support_sla_business_seconds_between(
          v_pause.started_at,v_pause.prior_resolution_due_at,
          (SELECT regional_setting_id FROM public.support_ticket_sla WHERE ticket_id=NEW.id)
        );
        IF v_remaining_business_seconds>0 THEN
          IF EXISTS(
            SELECT 1 FROM public.regional_operating_settings
            WHERE id=(SELECT regional_setting_id FROM public.support_ticket_sla WHERE ticket_id=NEW.id)
              AND region_status='active' AND support_enabled=TRUE
          ) THEN
            v_adjusted_due:=private.support_sla_add_business_minutes(
              v_now,GREATEST(1,CEIL(v_remaining_business_seconds::NUMERIC/60)::INTEGER),
              (SELECT regional_setting_id FROM public.support_ticket_sla WHERE ticket_id=NEW.id)
            );
          ELSE
            -- A region may be retired after a ticket was opened. Keep the
            -- ticket resumable and conservatively preserve the remaining
            -- wall-clock duration rather than failing the status transition.
            v_adjusted_due:=v_pause.prior_resolution_due_at
              + pg_catalog.make_interval(secs=>v_elapsed_seconds::DOUBLE PRECISION);
          END IF;
        ELSE
          v_adjusted_due:=v_now;
        END IF;
      ELSE
        -- A deadline already due before the pause is never erased by waiting status.
        v_adjusted_due:=v_pause.prior_resolution_due_at;
      END IF;
    ELSE
      v_business_seconds:=0;
      v_adjusted_due:=v_pause.prior_resolution_due_at + pg_catalog.make_interval(secs=>v_elapsed_seconds::DOUBLE PRECISION);
    END IF;

    UPDATE public.support_ticket_sla_pauses
    SET resumed_at=v_now,paused_seconds=v_elapsed_seconds,
        paused_business_seconds=COALESCE(v_business_seconds,0)
    WHERE id=v_pause.id;

    UPDATE public.support_ticket_sla
    SET resolution_due_at=v_adjusted_due,updated_at=v_now
    WHERE ticket_id=NEW.id;

    v_event_type:='sla_resolution_resumed';
    v_action:='support.sla_resolution_resumed';
    v_before:=jsonb_build_object('pause_id',v_pause.id,'paused_at',v_pause.started_at);
    v_after:=jsonb_build_object('resumed_at',v_now,'paused_seconds',v_elapsed_seconds,
      'paused_business_seconds',COALESCE(v_business_seconds,0),'resolution_due_at',v_adjusted_due);
  ELSE
    RETURN NEW;
  END IF;

  IF NOT private.audit_payload_is_safe(jsonb_build_object(
    'before',v_before,'after',v_after,'metadata',jsonb_build_object('ticket_id',NEW.id)
  )) THEN RAISE EXCEPTION 'SLA pause audit payload is not safe.'; END IF;

  INSERT INTO public.support_ticket_events(
    ticket_id,event_type,event_description,actor_user_id,event_metadata,created_at
  ) VALUES (
    NEW.id,v_event_type,
    CASE WHEN v_event_type='sla_resolution_paused'
      THEN 'Resolution SLA clock paused while awaiting the customer.'
      ELSE 'Resolution SLA clock resumed after the customer-waiting state ended.' END,
    NULL,jsonb_build_object('pause_id',v_pause.id,'clock_mode',v_pause.clock_mode),v_now
  );

  INSERT INTO public.audit_logs(
    event_category,action,action_description,actor_type,actor_reference,actor_role_snapshot,
    actor_scope_snapshot,target_type,target_id,result,request_id,metadata,occurred_at,recorded_at
  ) VALUES (
    'support',v_action,
    CASE WHEN v_event_type='sla_resolution_paused'
      THEN 'System paused the resolution SLA while the ticket awaited the customer.'
      ELSE 'System resumed the resolution SLA after the customer-waiting state ended.' END,
    'system','support-sla-pause-trigger','system_scheduler','{"scope":"system"}'::JSONB,
    'support_ticket',NEW.id::TEXT,'success',NULL,
    jsonb_build_object('pause_id',v_pause.id,'clock_mode',v_pause.clock_mode),v_now,v_now
  ) RETURNING id INTO v_audit_id;

  INSERT INTO public.administrative_activity_logs(
    audit_log_id,admin_user_id,admin_role_snapshot,admin_scope_snapshot,activity_type,
    module_name,target_type,target_id,change_summary,before_snapshot,after_snapshot,
    request_id,metadata,occurred_at,recorded_at
  ) VALUES (
    v_audit_id,NULL,'system_scheduler','{"scope":"system"}'::JSONB,'other',
    'support','support_ticket',NEW.id::TEXT,
    CASE WHEN v_event_type='sla_resolution_paused'
      THEN 'Resolution SLA paused while awaiting customer.'
      ELSE 'Resolution SLA resumed after customer wait.' END,
    v_before,v_after,NULL,jsonb_build_object('pause_id',v_pause.id),v_now,v_now
  );

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.manage_support_ticket_sla_customer_pause()
 FROM PUBLIC,anon,authenticated,service_role;

DROP TRIGGER IF EXISTS manage_support_ticket_sla_customer_pause ON public.support_tickets;
CREATE TRIGGER manage_support_ticket_sla_customer_pause
AFTER UPDATE OF ticket_status ON public.support_tickets
FOR EACH ROW
WHEN (OLD.ticket_status IS DISTINCT FROM NEW.ticket_status)
EXECUTE FUNCTION public.manage_support_ticket_sla_customer_pause();

COMMENT ON TABLE public.support_ticket_sla_pauses IS
'Private auditable history of resolution-SLA pauses while a ticket is waiting for the customer. First-response SLA clocks are never paused.';
COMMENT ON FUNCTION public.manage_support_ticket_sla_customer_pause() IS
'Automatically pauses only unresolved, not-yet-breached resolution SLAs during waiting_for_customer and resumes on the first transition out of that state.';

COMMIT;

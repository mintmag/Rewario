-- Stage 9.5.192 — system-authenticated scheduled support SLA monitoring.
BEGIN;

CREATE TABLE IF NOT EXISTS public.support_sla_monitor_runs (
  run_id UUID PRIMARY KEY,
  request_id TEXT,
  response_breaches INTEGER NOT NULL DEFAULT 0 CHECK (response_breaches >= 0),
  resolution_breaches INTEGER NOT NULL DEFAULT 0 CHECK (resolution_breaches >= 0),
  events_written INTEGER NOT NULL DEFAULT 0 CHECK (events_written >= 0),
  completed_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now()
);
ALTER TABLE public.support_sla_monitor_runs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.support_sla_monitor_runs FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.support_sla_monitor_runs TO service_role;

CREATE OR REPLACE FUNCTION public.system_support_sla_breach_sweep_atomic(
  p_run_id UUID,
  p_request_id TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path=''
AS $$
DECLARE
  v_existing public.support_sla_monitor_runs%ROWTYPE;
  v_now TIMESTAMPTZ:=pg_catalog.now();
  v_response_count INTEGER:=0;
  v_resolution_count INTEGER:=0;
  v_events INTEGER:=0;
  v_audit_id UUID;
  v_result JSONB;
BEGIN
  IF p_run_id IS NULL OR (p_request_id IS NOT NULL AND length(p_request_id)>100) THEN
    RAISE EXCEPTION 'Invalid scheduled support SLA monitor request.' USING ERRCODE='22023';
  END IF;

  -- Prevent overlapping scheduler runs. The request ID provides replay safety;
  -- the transaction lock keeps concurrent runs from racing over the same rows.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('rewario-support-sla-monitor'));

  SELECT * INTO v_existing FROM public.support_sla_monitor_runs
   WHERE run_id=p_run_id;
  IF FOUND THEN
    RETURN jsonb_build_object(
      'run_id',v_existing.run_id,'response_breaches',v_existing.response_breaches,
      'resolution_breaches',v_existing.resolution_breaches,
      'events_written',v_existing.events_written,'checked_at',v_existing.completed_at,
      'replayed',TRUE
    );
  END IF;

  WITH candidates AS (
    SELECT s.ticket_id FROM public.support_ticket_sla s
    JOIN public.support_tickets t ON t.id=s.ticket_id
    WHERE (
      (s.first_response_met_at IS NULL AND s.first_response_breached_at IS NULL AND s.first_response_due_at<=v_now)
      OR
      (s.resolution_met_at IS NULL AND s.resolution_breached_at IS NULL
       AND s.resolution_due_at<=v_now AND t.ticket_status NOT IN ('resolved','closed','cancelled'))
    )
    ORDER BY LEAST(s.first_response_due_at,s.resolution_due_at)
    LIMIT 500
    FOR UPDATE OF s SKIP LOCKED
  ), updated AS (
    UPDATE public.support_ticket_sla s
    SET first_response_breached_at=CASE
          WHEN s.first_response_met_at IS NULL AND s.first_response_breached_at IS NULL
           AND s.first_response_due_at<=v_now THEN v_now ELSE s.first_response_breached_at END,
        resolution_breached_at=CASE
          WHEN s.resolution_met_at IS NULL AND s.resolution_breached_at IS NULL
           AND s.resolution_due_at<=v_now
           AND t.ticket_status NOT IN ('resolved','closed','cancelled') THEN v_now
          ELSE s.resolution_breached_at END,
        updated_at=v_now
    FROM candidates c JOIN public.support_tickets t ON t.id=c.ticket_id
    WHERE s.ticket_id=c.ticket_id
    RETURNING s.ticket_id,
      (s.first_response_breached_at=v_now) AS response_breached,
      (s.resolution_breached_at=v_now) AS resolution_breached
  )
  INSERT INTO public.support_ticket_events(
    ticket_id,event_type,event_description,actor_user_id,event_metadata,created_at
  )
  SELECT u.ticket_id,x.event_type,x.description,NULL,
    jsonb_build_object('detected_at',v_now,'detection_mode','scheduled_system_monitor'),v_now
  FROM updated u
  CROSS JOIN LATERAL (VALUES
    (u.response_breached,'sla_first_response_breached','First-response SLA deadline was exceeded.'),
    (u.resolution_breached,'sla_resolution_breached','Resolution SLA deadline was exceeded.')
  ) AS x(is_breached,event_type,description)
  WHERE x.is_breached=TRUE;

  GET DIAGNOSTICS v_events=ROW_COUNT;
  SELECT count(*) FILTER(WHERE first_response_breached_at=v_now),
         count(*) FILTER(WHERE resolution_breached_at=v_now)
    INTO v_response_count,v_resolution_count
  FROM public.support_ticket_sla
  WHERE first_response_breached_at=v_now OR resolution_breached_at=v_now;

  IF NOT private.audit_payload_is_safe(jsonb_build_object(
    'metadata',jsonb_build_object('response_breaches',v_response_count,
      'resolution_breaches',v_resolution_count,'request_id',p_request_id,'run_id',p_run_id)
  )) THEN RAISE EXCEPTION 'Scheduled support SLA audit payload is not safe.'; END IF;

  INSERT INTO public.audit_logs(
    event_category,action,action_description,actor_type,actor_reference,actor_role_snapshot,
    actor_scope_snapshot,target_type,target_id,result,request_id,metadata,occurred_at,recorded_at
  ) VALUES (
    'support','support.sla_scheduled_breach_sweep',
    'System scheduler ran the bounded support SLA breach monitor.',
    'system','support-sla-scheduler','system_scheduler','{"scope":"global"}'::JSONB,
    'support_sla_monitor',p_run_id::TEXT,'success',p_request_id,
    jsonb_build_object('response_breaches',v_response_count,
      'resolution_breaches',v_resolution_count,'events_written',v_events),v_now,v_now
  ) RETURNING id INTO v_audit_id;

  INSERT INTO public.administrative_activity_logs(
    audit_log_id,admin_user_id,admin_role_snapshot,admin_scope_snapshot,activity_type,
    module_name,target_type,target_id,change_summary,before_snapshot,after_snapshot,
    request_id,metadata,occurred_at,recorded_at
  ) VALUES (
    v_audit_id,NULL,'system_scheduler','{"scope":"global"}'::JSONB,'other',
    'support','support_sla_monitor',p_run_id::TEXT,
    'Scheduled support SLA breach detection completed.','{}'::JSONB,
    jsonb_build_object('response_breaches',v_response_count,
      'resolution_breaches',v_resolution_count,'events_written',v_events),
    p_request_id,jsonb_build_object('batch_limit',500),v_now,v_now
  );

  INSERT INTO public.support_sla_monitor_runs(
    run_id,request_id,response_breaches,resolution_breaches,events_written,completed_at
  ) VALUES(p_run_id,p_request_id,v_response_count,v_resolution_count,v_events,v_now);

  v_result:=jsonb_build_object('run_id',p_run_id,'response_breaches',v_response_count,
    'resolution_breaches',v_resolution_count,'events_written',v_events,
    'checked_at',v_now,'replayed',FALSE);
  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.system_support_sla_breach_sweep_atomic(UUID,TEXT)
 FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.system_support_sla_breach_sweep_atomic(UUID,TEXT)
 TO service_role;

COMMIT;

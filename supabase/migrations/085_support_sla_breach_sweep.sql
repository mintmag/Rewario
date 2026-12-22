-- Stage 9.5.191 — Audited manual support SLA breach detection sweep.
BEGIN;

ALTER TABLE public.support_ticket_events
 DROP CONSTRAINT IF EXISTS support_ticket_events_event_type_check;
ALTER TABLE public.support_ticket_events
 ADD CONSTRAINT support_ticket_events_event_type_check CHECK (event_type IN (
  'ticket_created','ticket_assigned','ticket_reassigned','status_changed',
  'priority_changed','customer_replied','agent_replied','internal_note_added',
  'escalated','resolved','closed','reopened','rating_submitted','other',
  'sla_first_response_breached','sla_resolution_breached'
 ));

CREATE OR REPLACE FUNCTION public.admin_support_sla_breach_sweep_atomic(
 p_actor_user_id UUID,
 p_request_id TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path=''
AS $$
DECLARE
 v_is_super_admin BOOLEAN;
 v_now TIMESTAMPTZ:=pg_catalog.now();
 v_response_count INTEGER:=0;
 v_resolution_count INTEGER:=0;
 v_total INTEGER:=0;
 v_audit_id UUID;
 v_result JSONB;
BEGIN
 IF p_actor_user_id IS NULL OR (p_request_id IS NOT NULL AND length(p_request_id)>100) THEN
  RAISE EXCEPTION 'Invalid SLA breach sweep request.' USING ERRCODE='22023';
 END IF;
 SELECT EXISTS(SELECT 1 FROM public.user_roles WHERE user_id=p_actor_user_id
  AND role_key='super_admin' AND scope_type='global' AND scope_id='*') INTO v_is_super_admin;
 IF NOT v_is_super_admin THEN
  RAISE EXCEPTION 'Only the global Super Admin can run an SLA breach sweep.' USING ERRCODE='42501';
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
          AND s.first_response_due_at<=v_now THEN v_now
        ELSE s.first_response_breached_at END,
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
 SELECT u.ticket_id,x.event_type,x.description,
  p_actor_user_id,jsonb_build_object('detected_at',v_now,'detection_mode','manual_super_admin_sweep'),v_now
 FROM updated u
 CROSS JOIN LATERAL (VALUES
  (u.response_breached,'sla_first_response_breached','First-response SLA deadline was exceeded.'),
  (u.resolution_breached,'sla_resolution_breached','Resolution SLA deadline was exceeded.')
 ) AS x(is_breached,event_type,description)
 WHERE x.is_breached=TRUE;

 GET DIAGNOSTICS v_total=ROW_COUNT;
 -- Each ticket event is counted independently; derive response/resolution totals
 -- from the immutable breach markers written at this sweep timestamp.
 SELECT count(*) FILTER(WHERE first_response_breached_at=v_now),
        count(*) FILTER(WHERE resolution_breached_at=v_now)
 INTO v_response_count,v_resolution_count
 FROM public.support_ticket_sla
 WHERE first_response_breached_at=v_now OR resolution_breached_at=v_now;

 IF NOT private.audit_payload_is_safe(jsonb_build_object(
  'metadata',jsonb_build_object('response_breaches',v_response_count,
   'resolution_breaches',v_resolution_count,'request_id',p_request_id)
 )) THEN RAISE EXCEPTION 'SLA breach audit payload is not safe.'; END IF;

 INSERT INTO public.audit_logs(
  event_category,action,action_description,actor_type,actor_user_id,actor_role_snapshot,
  actor_scope_snapshot,target_type,target_id,result,request_id,metadata,occurred_at,recorded_at
 ) VALUES (
  'support','support.sla_breach_sweep','Global Super Admin ran a support SLA breach detection sweep.',
  'admin',p_actor_user_id,'super_admin','{"scope":"global"}'::JSONB,
  'support_sla_monitor','manual-sweep','success',p_request_id,
  jsonb_build_object('response_breaches',v_response_count,'resolution_breaches',v_resolution_count),v_now,v_now
 ) RETURNING id INTO v_audit_id;

 INSERT INTO public.administrative_activity_logs(
  audit_log_id,admin_user_id,admin_role_snapshot,admin_scope_snapshot,activity_type,
  module_name,target_type,target_id,change_summary,before_snapshot,after_snapshot,
  request_id,metadata,occurred_at,recorded_at
 ) VALUES (
  v_audit_id,p_actor_user_id,'super_admin','{"scope":"global"}'::JSONB,'other',
  'support','support_sla_monitor','manual-sweep','Support SLA breach detection sweep completed.',
  '{}'::JSONB,jsonb_build_object('response_breaches',v_response_count,'resolution_breaches',v_resolution_count),
  p_request_id,jsonb_build_object('batch_limit',500),v_now,v_now
 );

 v_result:=jsonb_build_object('response_breaches',v_response_count,
  'resolution_breaches',v_resolution_count,'events_written',v_total,'checked_at',v_now);
 RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_support_sla_breach_sweep_atomic(UUID,TEXT) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.admin_support_sla_breach_sweep_atomic(UUID,TEXT) TO service_role;

COMMIT;

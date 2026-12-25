-- Stage 9.5.197 — configurable staff-only pre-breach SLA warnings.
-- Warnings are emitted by an explicit bounded Super Admin sweep. The signed
-- scheduler remains separate and inactive; no customer delivery is introduced.
BEGIN;

CREATE TABLE IF NOT EXISTS public.support_sla_warning_policies (
  event_type TEXT PRIMARY KEY CHECK (event_type IN (
    'sla_first_response_warning','sla_resolution_warning'
  )),
  is_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  threshold_minutes INTEGER NOT NULL CHECK (threshold_minutes BETWEEN 1 AND 10080),
  notify_assigned_staff BOOLEAN NOT NULL DEFAULT TRUE,
  notify_team_leads BOOLEAN NOT NULL DEFAULT TRUE,
  notify_global_super_admins BOOLEAN NOT NULL DEFAULT TRUE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now()
);
ALTER TABLE public.support_sla_warning_policies ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.support_sla_warning_policies FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON TABLE public.support_sla_warning_policies TO service_role;

INSERT INTO public.support_sla_warning_policies(event_type,threshold_minutes)
VALUES ('sla_first_response_warning',15),('sla_resolution_warning',60)
ON CONFLICT(event_type) DO NOTHING;

ALTER TABLE public.support_ticket_events
 DROP CONSTRAINT IF EXISTS support_ticket_events_event_type_check;
ALTER TABLE public.support_ticket_events
 ADD CONSTRAINT support_ticket_events_event_type_check CHECK (event_type IN (
  'ticket_created','ticket_assigned','ticket_reassigned','status_changed',
  'priority_changed','customer_replied','agent_replied','internal_note_added',
  'escalated','resolved','closed','reopened','rating_submitted','other',
  'sla_first_response_breached','sla_resolution_breached',
  'sla_resolution_paused','sla_resolution_resumed',
  'sla_first_response_warning','sla_resolution_warning'
 ));

CREATE OR REPLACE FUNCTION public.notify_support_sla_warning_staff_only()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_policy public.support_sla_warning_policies%ROWTYPE;
  v_ticket public.support_tickets%ROWTYPE;
  v_title TEXT;
  v_message TEXT;
BEGIN
  IF NEW.event_type NOT IN ('sla_first_response_warning','sla_resolution_warning') THEN RETURN NEW; END IF;
  SELECT * INTO v_policy FROM public.support_sla_warning_policies WHERE event_type=NEW.event_type;
  IF NOT FOUND OR NOT v_policy.is_enabled THEN RETURN NEW; END IF;
  SELECT * INTO v_ticket FROM public.support_tickets WHERE id=NEW.ticket_id;
  IF NOT FOUND THEN RETURN NEW; END IF;

  v_title:=CASE NEW.event_type
    WHEN 'sla_first_response_warning' THEN 'First-response deadline approaching'
    ELSE 'Resolution deadline approaching' END;
  v_message:='Support ticket '||v_ticket.ticket_reference||' is approaching its '||
    CASE NEW.event_type WHEN 'sla_first_response_warning' THEN 'first-response' ELSE 'resolution' END||
    ' service deadline. Please review the support queue.';

  WITH recipients AS (
    SELECT a.assigned_user_id AS user_id
    FROM public.support_ticket_assignments a
    WHERE a.ticket_id=NEW.ticket_id AND a.assignment_status='active'
      AND a.assigned_user_id IS NOT NULL AND v_policy.notify_assigned_staff
    UNION
    SELECT m.user_id FROM public.regional_support_team_members m
    WHERE m.team_id=v_ticket.assigned_team_id AND m.member_status='active'
      AND ((v_policy.notify_assigned_staff AND m.member_role<>'team_lead')
        OR (v_policy.notify_team_leads AND m.member_role='team_lead'))
    UNION
    SELECT ur.user_id FROM public.user_roles ur
    WHERE ur.role_key='super_admin' AND ur.scope_type='global' AND ur.scope_id='*'
      AND v_policy.notify_global_super_admins
  )
  INSERT INTO public.notification_inbox(
    user_id,title,message,category,action_url,related_entity_type,
    related_entity_id,source_event_id,created_at
  )
  SELECT DISTINCT r.user_id,v_title,v_message,'support_sla',
    '/admin/support/?ticket='||NEW.ticket_id::TEXT,
    'support_ticket',NEW.ticket_id,NEW.id,COALESCE(NEW.created_at,pg_catalog.now())
  FROM recipients r JOIN public.profiles p ON p.id=r.user_id
  WHERE r.user_id IS NOT NULL
  ON CONFLICT (source_event_id,user_id) WHERE source_event_id IS NOT NULL DO NOTHING;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.notify_support_sla_warning_staff_only()
 FROM PUBLIC,anon,authenticated,service_role;
DROP TRIGGER IF EXISTS notify_support_sla_warning_staff_only ON public.support_ticket_events;
CREATE TRIGGER notify_support_sla_warning_staff_only
AFTER INSERT ON public.support_ticket_events
FOR EACH ROW EXECUTE FUNCTION public.notify_support_sla_warning_staff_only();

CREATE OR REPLACE FUNCTION public.admin_support_sla_warning_policy_save_atomic(
 p_actor_user_id UUID,
 p_event_type TEXT,
 p_is_enabled BOOLEAN,
 p_threshold_minutes INTEGER,
 p_notify_assigned_staff BOOLEAN,
 p_notify_team_leads BOOLEAN,
 p_notify_global_super_admins BOOLEAN,
 p_request_id TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path=''
AS $$
DECLARE v_audit_id UUID; v_before JSONB; v_after JSONB; v_now TIMESTAMPTZ:=pg_catalog.now();
BEGIN
 IF p_actor_user_id IS NULL OR p_event_type NOT IN ('sla_first_response_warning','sla_resolution_warning')
   OR p_is_enabled IS NULL OR p_threshold_minutes NOT BETWEEN 1 AND 10080
   OR p_notify_assigned_staff IS NULL OR p_notify_team_leads IS NULL
   OR p_notify_global_super_admins IS NULL OR (p_request_id IS NOT NULL AND length(p_request_id)>100) THEN
   RAISE EXCEPTION 'Invalid SLA warning policy.' USING ERRCODE='22023';
 END IF;
 IF NOT EXISTS(SELECT 1 FROM public.user_roles WHERE user_id=p_actor_user_id
   AND role_key='super_admin' AND scope_type='global' AND scope_id='*') THEN
   RAISE EXCEPTION 'Only the global Super Admin can manage SLA warning policies.' USING ERRCODE='42501';
 END IF;
 SELECT jsonb_build_object('is_enabled',is_enabled,'threshold_minutes',threshold_minutes,
   'notify_assigned_staff',notify_assigned_staff,'notify_team_leads',notify_team_leads,
   'notify_global_super_admins',notify_global_super_admins)
 INTO v_before FROM public.support_sla_warning_policies WHERE event_type=p_event_type FOR UPDATE;
 INSERT INTO public.support_sla_warning_policies(event_type,is_enabled,threshold_minutes,
   notify_assigned_staff,notify_team_leads,notify_global_super_admins,updated_at)
 VALUES(p_event_type,p_is_enabled,p_threshold_minutes,p_notify_assigned_staff,
   p_notify_team_leads,p_notify_global_super_admins,v_now)
 ON CONFLICT(event_type) DO UPDATE SET is_enabled=EXCLUDED.is_enabled,
   threshold_minutes=EXCLUDED.threshold_minutes,
   notify_assigned_staff=EXCLUDED.notify_assigned_staff,
   notify_team_leads=EXCLUDED.notify_team_leads,
   notify_global_super_admins=EXCLUDED.notify_global_super_admins,updated_at=v_now;
 v_after:=jsonb_build_object('is_enabled',p_is_enabled,'threshold_minutes',p_threshold_minutes,
   'notify_assigned_staff',p_notify_assigned_staff,'notify_team_leads',p_notify_team_leads,
   'notify_global_super_admins',p_notify_global_super_admins);
 IF NOT private.audit_payload_is_safe(jsonb_build_object('before',COALESCE(v_before,'{}'::JSONB),
   'after',v_after,'metadata',jsonb_build_object('event_type',p_event_type,'request_id',p_request_id))) THEN
   RAISE EXCEPTION 'SLA warning policy audit payload is not safe.';
 END IF;
 INSERT INTO public.audit_logs(event_category,action,action_description,actor_type,actor_user_id,
   actor_role_snapshot,actor_scope_snapshot,target_type,target_id,result,request_id,metadata,occurred_at,recorded_at)
 VALUES('support','support.sla_warning_policy_saved','Global Super Admin updated a support SLA warning policy.',
   'admin',p_actor_user_id,'super_admin','{"scope":"global"}'::JSONB,'support_sla_warning_policy',
   p_event_type,'success',p_request_id,jsonb_build_object('before',COALESCE(v_before,'{}'::JSONB),'after',v_after),v_now,v_now)
 RETURNING id INTO v_audit_id;
 INSERT INTO public.administrative_activity_logs(audit_log_id,admin_user_id,admin_role_snapshot,
   admin_scope_snapshot,activity_type,module_name,target_type,target_id,change_summary,
   before_snapshot,after_snapshot,request_id,metadata,occurred_at,recorded_at)
 VALUES(v_audit_id,p_actor_user_id,'super_admin','{"scope":"global"}'::JSONB,'other',
   'support','support_sla_warning_policy',p_event_type,'Support SLA warning policy updated.',
   COALESCE(v_before,'{}'::JSONB),v_after,p_request_id,'{}'::JSONB,v_now,v_now);
 RETURN jsonb_build_object('event_type',p_event_type,'policy',v_after,'audit_id',v_audit_id);
END;
$$;
REVOKE ALL ON FUNCTION public.admin_support_sla_warning_policy_save_atomic(UUID,TEXT,BOOLEAN,INTEGER,BOOLEAN,BOOLEAN,BOOLEAN,TEXT)
 FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.admin_support_sla_warning_policy_save_atomic(UUID,TEXT,BOOLEAN,INTEGER,BOOLEAN,BOOLEAN,BOOLEAN,TEXT)
 TO service_role;

CREATE OR REPLACE FUNCTION public.admin_support_sla_warning_sweep_atomic(
 p_actor_user_id UUID,
 p_request_id TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path=''
AS $$
DECLARE
 v_now TIMESTAMPTZ:=pg_catalog.now();
 v_first_count INTEGER:=0; v_resolution_count INTEGER:=0; v_events INTEGER:=0;
 v_audit_id UUID;
BEGIN
 IF p_actor_user_id IS NULL OR (p_request_id IS NOT NULL AND length(p_request_id)>100) THEN
  RAISE EXCEPTION 'Invalid SLA warning sweep request.' USING ERRCODE='22023';
 END IF;
 IF NOT EXISTS(SELECT 1 FROM public.user_roles WHERE user_id=p_actor_user_id
   AND role_key='super_admin' AND scope_type='global' AND scope_id='*') THEN
  RAISE EXCEPTION 'Only the global Super Admin can run an SLA warning sweep.' USING ERRCODE='42501';
 END IF;
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('rewario-support-sla-warning-sweep'));

 WITH flagged AS (
  SELECT s.ticket_id,s.first_response_due_at,s.resolution_due_at,
   (s.first_response_met_at IS NULL AND s.first_response_breached_at IS NULL
    AND s.first_response_due_at>v_now AND fp.is_enabled AND (
      (s.sla_clock_mode='business_minutes' AND s.regional_setting_id IS NOT NULL
       AND private.support_sla_business_seconds_between(v_now,s.first_response_due_at,s.regional_setting_id)
         <= fp.threshold_minutes::BIGINT*60)
      OR (s.sla_clock_mode<>'business_minutes'
       AND s.first_response_due_at<=v_now+pg_catalog.make_interval(mins=>fp.threshold_minutes))
    )
    AND NOT EXISTS(SELECT 1 FROM public.support_ticket_events e
      WHERE e.ticket_id=s.ticket_id AND e.event_type='sla_first_response_warning')) AS warn_response,
   (s.resolution_met_at IS NULL AND s.resolution_breached_at IS NULL
    AND t.ticket_status NOT IN ('resolved','closed','cancelled','waiting_for_customer')
    AND s.resolution_due_at<>'infinity'::TIMESTAMPTZ AND s.resolution_due_at>v_now
    AND rp.is_enabled AND (
      (s.sla_clock_mode='business_minutes' AND s.regional_setting_id IS NOT NULL
       AND private.support_sla_business_seconds_between(v_now,s.resolution_due_at,s.regional_setting_id)
         <= rp.threshold_minutes::BIGINT*60)
      OR (s.sla_clock_mode<>'business_minutes'
       AND s.resolution_due_at<=v_now+pg_catalog.make_interval(mins=>rp.threshold_minutes))
    )
    AND NOT EXISTS(SELECT 1 FROM public.support_ticket_events e
      WHERE e.ticket_id=s.ticket_id AND e.event_type='sla_resolution_warning')) AS warn_resolution
  FROM public.support_ticket_sla s
  JOIN public.support_tickets t ON t.id=s.ticket_id
  JOIN public.support_sla_warning_policies fp ON fp.event_type='sla_first_response_warning'
  JOIN public.support_sla_warning_policies rp ON rp.event_type='sla_resolution_warning'
  WHERE s.first_response_met_at IS NULL OR s.resolution_met_at IS NULL
 ), candidates AS (
  SELECT f.* FROM flagged f
  JOIN public.support_ticket_sla s ON s.ticket_id=f.ticket_id
  WHERE f.warn_response OR f.warn_resolution
  ORDER BY LEAST(f.first_response_due_at,f.resolution_due_at)
  LIMIT 500
  FOR UPDATE OF s SKIP LOCKED ), emitted AS (
  INSERT INTO public.support_ticket_events(ticket_id,event_type,event_description,
    actor_user_id,event_metadata,created_at)
  SELECT c.ticket_id,x.event_type,x.description,p_actor_user_id,
    jsonb_build_object('detected_at',v_now,'detection_mode','manual_super_admin_warning_sweep',
      'threshold_minutes',x.threshold_minutes),v_now
  FROM candidates c
  CROSS JOIN LATERAL (VALUES
   (c.warn_response,'sla_first_response_warning','First-response SLA deadline is approaching.',
     (SELECT threshold_minutes FROM public.support_sla_warning_policies WHERE event_type='sla_first_response_warning')),
   (c.warn_resolution,'sla_resolution_warning','Resolution SLA deadline is approaching.',
     (SELECT threshold_minutes FROM public.support_sla_warning_policies WHERE event_type='sla_resolution_warning'))
  ) x(should_emit,event_type,description,threshold_minutes)
  WHERE x.should_emit
    AND NOT EXISTS(SELECT 1 FROM public.support_ticket_events e
      WHERE e.ticket_id=c.ticket_id AND e.event_type=x.event_type)
  RETURNING ticket_id,event_type
 )
 SELECT count(*) FILTER(WHERE event_type='sla_first_response_warning'),
        count(*) FILTER(WHERE event_type='sla_resolution_warning'),count(*)
 INTO v_first_count,v_resolution_count,v_events FROM emitted;

 IF NOT private.audit_payload_is_safe(jsonb_build_object('metadata',jsonb_build_object(
   'first_response_warnings',v_first_count,'resolution_warnings',v_resolution_count,'request_id',p_request_id))) THEN
  RAISE EXCEPTION 'SLA warning sweep audit payload is not safe.';
 END IF;
 INSERT INTO public.audit_logs(event_category,action,action_description,actor_type,actor_user_id,
  actor_role_snapshot,actor_scope_snapshot,target_type,target_id,result,request_id,metadata,occurred_at,recorded_at)
 VALUES('support','support.sla_warning_sweep','Global Super Admin ran a support SLA pre-breach warning sweep.',
  'admin',p_actor_user_id,'super_admin','{"scope":"global"}'::JSONB,'support_sla_warning_monitor',
  'manual-sweep','success',p_request_id,jsonb_build_object('first_response_warnings',v_first_count,
  'resolution_warnings',v_resolution_count,'events_written',v_events),v_now,v_now) RETURNING id INTO v_audit_id;
 INSERT INTO public.administrative_activity_logs(audit_log_id,admin_user_id,admin_role_snapshot,
  admin_scope_snapshot,activity_type,module_name,target_type,target_id,change_summary,
  before_snapshot,after_snapshot,request_id,metadata,occurred_at,recorded_at)
 VALUES(v_audit_id,p_actor_user_id,'super_admin','{"scope":"global"}'::JSONB,'other','support',
  'support_sla_warning_monitor','manual-sweep','Support SLA warning detection completed.',
  '{}'::JSONB,jsonb_build_object('first_response_warnings',v_first_count,
  'resolution_warnings',v_resolution_count,'events_written',v_events),p_request_id,
  jsonb_build_object('batch_limit',500),v_now,v_now);
 RETURN jsonb_build_object('first_response_warnings',v_first_count,
  'resolution_warnings',v_resolution_count,'events_written',v_events,'checked_at',v_now);
END;
$$;
REVOKE ALL ON FUNCTION public.admin_support_sla_warning_sweep_atomic(UUID,TEXT)
 FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.admin_support_sla_warning_sweep_atomic(UUID,TEXT)
 TO service_role;

COMMENT ON TABLE public.support_sla_warning_policies IS
 'Configurable staff-only pre-breach warning thresholds, measured in SLA clock minutes; customers are never recipients.';
COMMENT ON FUNCTION public.admin_support_sla_warning_sweep_atomic(UUID,TEXT) IS
 'Bounded, idempotent, audited manual pre-breach warning sweep; business-minute deadlines respect regional calendars and customer-wait pauses are excluded.';

COMMIT;

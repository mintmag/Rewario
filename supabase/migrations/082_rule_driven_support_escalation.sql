-- Stage 9.5.188 — Rule-driven, audited support escalation.
BEGIN;

CREATE TABLE IF NOT EXISTS public.support_ticket_escalation_requests (
  idempotency_key UUID PRIMARY KEY,
  ticket_id UUID NOT NULL REFERENCES public.support_tickets(id) ON DELETE RESTRICT,
  actor_user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  escalation_rule_id UUID NOT NULL REFERENCES public.support_escalation_rules(id) ON DELETE RESTRICT,
  payload_hash TEXT NOT NULL CHECK (payload_hash ~ '^[a-f0-9]{64}$'),
  result JSONB NOT NULL CHECK (jsonb_typeof(result)='object'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE public.support_ticket_escalation_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.support_ticket_escalation_requests FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON TABLE public.support_ticket_escalation_requests TO service_role;

CREATE OR REPLACE FUNCTION public.admin_support_ticket_escalate_atomic(
  p_actor_user_id UUID,
  p_ticket_id UUID,
  p_expected_updated_at TIMESTAMPTZ,
  p_idempotency_key UUID,
  p_payload_hash TEXT,
  p_escalation_reason TEXT,
  p_request_id TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path=''
AS $$
DECLARE
  v_ticket public.support_tickets%ROWTYPE;
  v_rule public.support_escalation_rules%ROWTYPE;
  v_existing public.support_ticket_escalation_requests%ROWTYPE;
  v_is_super_admin BOOLEAN := FALSE;
  v_has_manage_permission BOOLEAN := FALSE;
  v_is_team_lead BOOLEAN := FALSE;
  v_previous_team UUID;
  v_new_team UUID;
  v_new_user UUID;
  v_escalation_id UUID;
  v_audit_id UUID;
  v_now TIMESTAMPTZ := now();
  v_result JSONB;
  v_before JSONB;
  v_after JSONB;
BEGIN
  IF p_actor_user_id IS NULL OR p_ticket_id IS NULL OR p_expected_updated_at IS NULL
     OR p_idempotency_key IS NULL OR p_payload_hash IS NULL
     OR p_payload_hash !~ '^[a-f0-9]{64}$'
     OR p_escalation_reason IS NULL OR length(btrim(p_escalation_reason)) NOT BETWEEN 5 AND 1000
     OR (p_request_id IS NOT NULL AND length(p_request_id)>100) THEN
    RAISE EXCEPTION 'Invalid support escalation details.' USING ERRCODE='22023';
  END IF;

  SELECT * INTO v_ticket FROM public.support_tickets WHERE id=p_ticket_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Support case not found.' USING ERRCODE='P0002'; END IF;

  SELECT EXISTS(SELECT 1 FROM public.user_roles
    WHERE user_id=p_actor_user_id AND role_key='super_admin'
      AND scope_type='global' AND scope_id='*') INTO v_is_super_admin;

  SELECT EXISTS(
    SELECT 1 FROM public.user_roles ur
    JOIN public.role_permissions rp ON rp.role_key=ur.role_key
    WHERE ur.user_id=p_actor_user_id AND rp.permission_key='manage_support_tickets'
      AND (ur.scope_type='global' OR (ur.scope_type='country' AND ur.scope_id=v_ticket.country_code)
        OR (ur.scope_type='state' AND ur.scope_id=v_ticket.state_code)
        OR (ur.scope_type='city' AND ur.scope_id=v_ticket.city_code))
  ) OR EXISTS(
    SELECT 1 FROM public.user_permissions up
    WHERE up.user_id=p_actor_user_id AND up.permission_key='manage_support_tickets'
      AND up.permission_status='active'
      AND (up.scope_type='global' OR (up.scope_type='country' AND up.scope_id=v_ticket.country_code)
        OR (up.scope_type='state' AND up.scope_id=v_ticket.state_code)
        OR (up.scope_type='city' AND up.scope_id=v_ticket.city_code))
  ) INTO v_has_manage_permission;

  SELECT EXISTS(
    SELECT 1 FROM public.regional_support_team_members m
    WHERE m.user_id=p_actor_user_id AND m.member_status='active'
      AND m.member_role='team_lead' AND m.team_id=v_ticket.assigned_team_id
  ) INTO v_is_team_lead;

  IF NOT v_is_super_admin AND NOT v_has_manage_permission AND NOT v_is_team_lead THEN
    RAISE EXCEPTION 'You are not authorised to escalate this support case.' USING ERRCODE='42501';
  END IF;

  SELECT * INTO v_existing FROM public.support_ticket_escalation_requests
   WHERE idempotency_key=p_idempotency_key FOR UPDATE;
  IF FOUND THEN
    IF v_existing.ticket_id<>p_ticket_id OR v_existing.actor_user_id<>p_actor_user_id
       OR v_existing.payload_hash<>p_payload_hash THEN
      RAISE EXCEPTION 'Idempotency key conflicts with another escalation.' USING ERRCODE='23505';
    END IF;
    RETURN v_existing.result || jsonb_build_object('replayed',true);
  END IF;

  IF v_ticket.updated_at IS DISTINCT FROM p_expected_updated_at THEN
    RAISE EXCEPTION 'This support case has changed. Refresh it before escalating.' USING ERRCODE='40001';
  END IF;
  IF v_ticket.ticket_status IN ('resolved','closed','cancelled') THEN
    RAISE EXCEPTION 'Resolved, closed or cancelled cases cannot be escalated.' USING ERRCODE='55000';
  END IF;

  SELECT * INTO v_rule
  FROM public.support_escalation_rules r
  WHERE r.is_active=TRUE
    AND (r.country_code IS NULL OR r.country_code=v_ticket.country_code)
    AND (r.state_code IS NULL OR r.state_code=v_ticket.state_code)
    AND (r.city_code IS NULL OR r.city_code=v_ticket.city_code)
    AND (r.ticket_category IS NULL OR r.ticket_category=v_ticket.ticket_category)
    AND (r.minimum_priority IS NULL OR
      pg_catalog.array_position(ARRAY['low','normal','high','urgent','critical']::TEXT[],v_ticket.priority)
      >= pg_catalog.array_position(ARRAY['low','normal','high','urgent','critical']::TEXT[],r.minimum_priority))
    AND v_now >= v_ticket.created_at + make_interval(mins=>r.escalation_after_minutes)
    AND NOT EXISTS (
      SELECT 1 FROM public.support_ticket_escalations e
      WHERE e.ticket_id=p_ticket_id AND e.escalation_rule_id=r.id
    )
  ORDER BY r.escalation_level DESC,r.escalation_after_minutes ASC,r.created_at ASC
  LIMIT 1;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'No active escalation rule is currently due for this case.' USING ERRCODE='P0002';
  END IF;

  IF v_rule.escalation_target_type='team' THEN
    IF NOT EXISTS(SELECT 1 FROM public.regional_support_teams t WHERE t.id=v_rule.target_team_id AND t.team_status='active') THEN
      RAISE EXCEPTION 'The escalation destination team is not active.' USING ERRCODE='22023';
    END IF;
    IF v_rule.target_team_id IS NOT NULL AND EXISTS(
      SELECT 1 FROM public.regional_support_teams t WHERE t.id=v_rule.target_team_id
      AND ((t.team_scope='country' AND t.country_code IS DISTINCT FROM v_ticket.country_code)
        OR (t.team_scope='state' AND (t.country_code IS DISTINCT FROM v_ticket.country_code OR t.state_code IS DISTINCT FROM v_ticket.state_code))
        OR (t.team_scope='city' AND (t.country_code IS DISTINCT FROM v_ticket.country_code OR t.state_code IS DISTINCT FROM v_ticket.state_code OR t.city_code IS DISTINCT FROM v_ticket.city_code)))
    ) THEN RAISE EXCEPTION 'The escalation team does not serve this case location.' USING ERRCODE='22023'; END IF;
    v_new_team:=v_rule.target_team_id;
  ELSIF v_rule.escalation_target_type='administrator' THEN
    IF NOT EXISTS(SELECT 1 FROM auth.users u WHERE u.id=v_rule.target_user_id) THEN
      RAISE EXCEPTION 'The escalation administrator is unavailable.' USING ERRCODE='22023';
    END IF;
    v_new_user:=v_rule.target_user_id;
  END IF;

  IF NOT private.audit_payload_is_safe(jsonb_build_object(
    'scope',jsonb_build_object('team_id',v_new_team),
    'before',jsonb_build_object('team_id',v_ticket.assigned_team_id),
    'after',jsonb_build_object('team_id',v_new_team,'user_id',v_new_user,'rule_id',v_rule.id,'level',v_rule.escalation_level),
    'metadata',jsonb_build_object('request_id',p_request_id,'reason',btrim(p_escalation_reason))
  )) THEN RAISE EXCEPTION 'Support audit payload contains prohibited sensitive data.'; END IF;

  v_previous_team:=v_ticket.assigned_team_id;
  IF v_rule.escalation_target_type IN ('team','administrator') THEN
    UPDATE public.support_ticket_assignments
      SET assignment_status='reassigned',completed_at=v_now
      WHERE ticket_id=p_ticket_id AND assignment_status='active';
    INSERT INTO public.support_ticket_assignments(
      ticket_id,assigned_user_id,assigned_team_id,assigned_by,assignment_status,assignment_note,assigned_at
    ) VALUES(p_ticket_id,v_new_user,v_new_team,p_actor_user_id,'active',
      'Escalated: '||left(btrim(p_escalation_reason),450),v_now);
  END IF;

  UPDATE public.support_tickets
  SET assigned_team_id=CASE WHEN v_rule.escalation_target_type='team' THEN v_new_team ELSE assigned_team_id END,
      ticket_status='escalated',updated_at=v_now
  WHERE id=p_ticket_id;

  INSERT INTO public.support_ticket_escalations(
    ticket_id,escalation_rule_id,previous_team_id,new_team_id,previous_user_id,new_user_id,
    escalation_level,escalation_reason,escalated_by,escalated_at,escalation_metadata
  ) VALUES(
    p_ticket_id,v_rule.id,v_previous_team,v_new_team,NULL,v_new_user,
    v_rule.escalation_level,btrim(p_escalation_reason),p_actor_user_id,v_now,
    jsonb_build_object('rule_code',v_rule.rule_code,'target_type',v_rule.escalation_target_type,'request_id',p_request_id)
  ) RETURNING id INTO v_escalation_id;

  INSERT INTO public.support_ticket_events(
    ticket_id,event_type,previous_value,new_value,event_description,actor_user_id,event_metadata,created_at
  ) VALUES(
    p_ticket_id,'escalated',
    jsonb_build_object('team_id',v_previous_team,'status',v_ticket.ticket_status),
    jsonb_build_object('team_id',v_new_team,'user_id',v_new_user,'status','escalated','level',v_rule.escalation_level),
    'Support case escalated under an active support rule.',
    p_actor_user_id,jsonb_build_object('escalation_id',v_escalation_id,'rule_code',v_rule.rule_code,'request_id',p_request_id),v_now
  );

  v_before:=jsonb_build_object('team_id',v_previous_team,'status',v_ticket.ticket_status);
  v_after:=jsonb_build_object('team_id',v_new_team,'user_id',v_new_user,'status','escalated','level',v_rule.escalation_level,'rule_code',v_rule.rule_code);

  INSERT INTO public.audit_logs(
    event_category,action,action_description,actor_type,actor_user_id,actor_role_snapshot,
    actor_scope_snapshot,target_type,target_id,result,request_id,metadata,occurred_at,recorded_at
  ) VALUES(
    'support','support.case_escalated','Authorised staff escalated a support case under an active rule.',
    CASE WHEN v_is_super_admin THEN 'admin' ELSE 'staff' END,p_actor_user_id,
    CASE WHEN v_is_super_admin THEN 'super_admin' ELSE 'support_staff' END,
    jsonb_build_object('team_id',v_previous_team),'support_ticket',p_ticket_id::text,'success',p_request_id,
    jsonb_build_object('rule_id',v_rule.id,'escalation_id',v_escalation_id,'reason',left(btrim(p_escalation_reason),200)),v_now,v_now
  ) RETURNING id INTO v_audit_id;

  INSERT INTO public.administrative_activity_logs(
    audit_log_id,admin_user_id,admin_role_snapshot,admin_scope_snapshot,activity_type,
    module_name,target_type,target_id,change_summary,before_snapshot,after_snapshot,
    request_id,metadata,occurred_at,recorded_at
  ) VALUES(
    v_audit_id,p_actor_user_id,CASE WHEN v_is_super_admin THEN 'super_admin' ELSE 'support_staff' END,
    jsonb_build_object('team_id',v_previous_team),'update','support','support_ticket',p_ticket_id::text,
    'Support case escalated.',v_before,v_after,p_request_id,
    jsonb_build_object('escalation_id',v_escalation_id,'rule_id',v_rule.id),v_now,v_now
  );

  SELECT jsonb_build_object(
    'ticket_id',p_ticket_id,'escalation_id',v_escalation_id,'rule_code',v_rule.rule_code,
    'escalation_level',v_rule.escalation_level,'target_type',v_rule.escalation_target_type,
    'assigned_team_id',v_new_team,'assigned_user_id',v_new_user,
    'ticket_status','escalated','updated_at',updated_at,'replayed',false
  ) INTO v_result FROM public.support_tickets WHERE id=p_ticket_id;

  INSERT INTO public.support_ticket_escalation_requests(
    idempotency_key,ticket_id,actor_user_id,escalation_rule_id,payload_hash,result
  ) VALUES(p_idempotency_key,p_ticket_id,p_actor_user_id,v_rule.id,p_payload_hash,v_result);
  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_support_ticket_escalate_atomic(UUID,UUID,TIMESTAMPTZ,UUID,TEXT,TEXT,TEXT)
 FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.admin_support_ticket_escalate_atomic(UUID,UUID,TIMESTAMPTZ,UUID,TEXT,TEXT,TEXT)
 TO service_role;
COMMENT ON FUNCTION public.admin_support_ticket_escalate_atomic(UUID,UUID,TIMESTAMPTZ,UUID,TEXT,TEXT,TEXT)
 IS 'Atomic, idempotent and audited support escalation using existing regional/category/priority rules and elapsed-time thresholds.';

COMMIT;

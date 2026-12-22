-- Stage 9.5.187 — Audited support-team assignment and reassignment.
BEGIN;

-- The original assignment-history table has an updated-at trigger; ensure its target column exists.
ALTER TABLE public.support_ticket_assignments
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();

CREATE TABLE IF NOT EXISTS public.support_ticket_assignment_requests (
  idempotency_key UUID PRIMARY KEY,
  ticket_id UUID NOT NULL REFERENCES public.support_tickets(id) ON DELETE RESTRICT,
  actor_user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  payload_hash TEXT NOT NULL CHECK (payload_hash ~ '^[a-f0-9]{64}$'),
  result JSONB NOT NULL CHECK (jsonb_typeof(result)='object'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE public.support_ticket_assignment_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.support_ticket_assignment_requests FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON TABLE public.support_ticket_assignment_requests TO service_role;

CREATE OR REPLACE FUNCTION public.admin_support_ticket_assign_atomic(
  p_actor_user_id UUID,
  p_ticket_id UUID,
  p_expected_updated_at TIMESTAMPTZ,
  p_idempotency_key UUID,
  p_payload_hash TEXT,
  p_team_id UUID,
  p_assigned_user_id UUID DEFAULT NULL,
  p_assignment_note TEXT DEFAULT NULL,
  p_request_id TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path=''
AS $$
DECLARE
  v_ticket public.support_tickets%ROWTYPE;
  v_team public.regional_support_teams%ROWTYPE;
  v_existing public.support_ticket_assignment_requests%ROWTYPE;
  v_is_super_admin BOOLEAN := FALSE;
  v_is_team_lead BOOLEAN := FALSE;
  v_old_team UUID;
  v_assignment_id UUID;
  v_audit_id UUID;
  v_now TIMESTAMPTZ := now();
  v_result JSONB;
  v_before JSONB;
  v_after JSONB;
BEGIN
  IF p_actor_user_id IS NULL OR p_ticket_id IS NULL OR p_expected_updated_at IS NULL
     OR p_idempotency_key IS NULL OR p_payload_hash IS NULL
     OR p_payload_hash !~ '^[a-f0-9]{64}$' OR p_team_id IS NULL
     OR (p_assignment_note IS NOT NULL AND length(btrim(p_assignment_note))>500)
     OR (p_request_id IS NOT NULL AND length(p_request_id)>100) THEN
    RAISE EXCEPTION 'Invalid support assignment.' USING ERRCODE='22023';
  END IF;

  SELECT * INTO v_ticket FROM public.support_tickets WHERE id=p_ticket_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Support case not found.' USING ERRCODE='P0002'; END IF;

  SELECT EXISTS(SELECT 1 FROM public.user_roles
    WHERE user_id=p_actor_user_id AND role_key='super_admin'
      AND scope_type='global' AND scope_id='*') INTO v_is_super_admin;

  IF NOT v_is_super_admin THEN
    SELECT EXISTS(
      SELECT 1 FROM public.regional_support_team_members m
      WHERE m.user_id=p_actor_user_id AND m.member_status='active'
        AND m.member_role='team_lead'
        AND m.team_id=v_ticket.assigned_team_id
    ) INTO v_is_team_lead;
    IF NOT v_is_team_lead THEN
      RAISE EXCEPTION 'Only a Super Admin or the assigned team lead may reassign this case.' USING ERRCODE='42501';
    END IF;
  END IF;

  SELECT * INTO v_existing FROM public.support_ticket_assignment_requests
   WHERE idempotency_key=p_idempotency_key FOR UPDATE;
  IF FOUND THEN
    IF v_existing.ticket_id<>p_ticket_id OR v_existing.actor_user_id<>p_actor_user_id
       OR v_existing.payload_hash<>p_payload_hash THEN
      RAISE EXCEPTION 'Idempotency key conflicts with another assignment.' USING ERRCODE='23505';
    END IF;
    RETURN v_existing.result || jsonb_build_object('replayed',true);
  END IF;

  IF v_ticket.updated_at IS DISTINCT FROM p_expected_updated_at THEN
    RAISE EXCEPTION 'This support case has changed. Refresh it before continuing.' USING ERRCODE='40001';
  END IF;
  IF v_ticket.ticket_status='cancelled' OR v_ticket.ticket_status='closed' THEN
    RAISE EXCEPTION 'Closed or cancelled support cases cannot be reassigned.' USING ERRCODE='55000';
  END IF;

  SELECT * INTO v_team FROM public.regional_support_teams
   WHERE id=p_team_id AND team_status='active';
  IF NOT FOUND THEN RAISE EXCEPTION 'Choose an active support team.' USING ERRCODE='22023'; END IF;

  IF v_team.team_scope='country' AND v_team.country_code IS DISTINCT FROM v_ticket.country_code
    OR v_team.team_scope='state' AND (v_team.country_code IS DISTINCT FROM v_ticket.country_code OR v_team.state_code IS DISTINCT FROM v_ticket.state_code)
    OR v_team.team_scope='city' AND (v_team.country_code IS DISTINCT FROM v_ticket.country_code OR v_team.state_code IS DISTINCT FROM v_ticket.state_code OR v_team.city_code IS DISTINCT FROM v_ticket.city_code) THEN
    RAISE EXCEPTION 'The selected team does not serve this case location.' USING ERRCODE='22023';
  END IF;

  IF NOT v_is_super_admin AND p_team_id IS DISTINCT FROM v_ticket.assigned_team_id THEN
    RAISE EXCEPTION 'Team leads may assign cases only within their own team.' USING ERRCODE='42501';
  END IF;

  IF p_assigned_user_id IS NOT NULL AND NOT EXISTS(
    SELECT 1 FROM public.regional_support_team_members m
    WHERE m.team_id=p_team_id AND m.user_id=p_assigned_user_id AND m.member_status='active'
      AND m.member_role IN ('team_lead','support_agent','specialist')
  ) THEN
    RAISE EXCEPTION 'Choose an active member of the selected team.' USING ERRCODE='22023';
  END IF;

  IF NOT private.audit_payload_is_safe(jsonb_build_object(
    'scope',jsonb_build_object('team_id',p_team_id),
    'before',jsonb_build_object('team_id',v_ticket.assigned_team_id),
    'after',jsonb_build_object('team_id',p_team_id,'assigned_user_id',p_assigned_user_id),
    'metadata',jsonb_build_object('request_id',p_request_id)
  )) THEN RAISE EXCEPTION 'Support audit payload contains prohibited sensitive data.'; END IF;

  v_old_team:=v_ticket.assigned_team_id;
  v_before:=jsonb_build_object('team_id',v_old_team);
  UPDATE public.support_ticket_assignments
    SET assignment_status='reassigned',completed_at=v_now
    WHERE ticket_id=p_ticket_id AND assignment_status='active';

  INSERT INTO public.support_ticket_assignments(
    ticket_id,assigned_user_id,assigned_team_id,assigned_by,assignment_status,assignment_note,assigned_at
  ) VALUES (
    p_ticket_id,p_assigned_user_id,p_team_id,p_actor_user_id,'active',NULLIF(btrim(p_assignment_note),''),v_now
  ) RETURNING id INTO v_assignment_id;

  UPDATE public.support_tickets SET assigned_team_id=p_team_id,
    ticket_status=CASE WHEN ticket_status IN ('open','reopened') THEN 'assigned' ELSE ticket_status END,
    updated_at=v_now WHERE id=p_ticket_id;

  v_after:=jsonb_build_object('team_id',p_team_id,'assigned_user_id',p_assigned_user_id);
  INSERT INTO public.support_ticket_events(
    ticket_id,event_type,previous_value,new_value,event_description,actor_user_id,event_metadata,created_at
  ) VALUES (
    p_ticket_id,CASE WHEN v_old_team IS NULL THEN 'ticket_assigned' ELSE 'ticket_reassigned' END,
    v_before,v_after,'Support case assigned to an authorised team and staff member.',
    p_actor_user_id,jsonb_build_object('assignment_id',v_assignment_id,'request_id',p_request_id),v_now
  );

  INSERT INTO public.audit_logs(
    event_category,action,action_description,actor_type,actor_user_id,actor_role_snapshot,
    actor_scope_snapshot,target_type,target_id,result,request_id,metadata,occurred_at,recorded_at
  ) VALUES (
    'support','support.assignment_changed','Authorised staff assigned or reassigned a support case.',
    CASE WHEN v_is_super_admin THEN 'admin' ELSE 'staff' END,p_actor_user_id,
    CASE WHEN v_is_super_admin THEN 'super_admin' ELSE 'support_team_lead' END,
    jsonb_build_object('team_id',p_team_id),'support_ticket',p_ticket_id::text,'success',p_request_id,
    jsonb_build_object('assignment_id',v_assignment_id),v_now,v_now
  ) RETURNING id INTO v_audit_id;

  INSERT INTO public.administrative_activity_logs(
    audit_log_id,admin_user_id,admin_role_snapshot,admin_scope_snapshot,activity_type,
    module_name,target_type,target_id,change_summary,before_snapshot,after_snapshot,
    request_id,metadata,occurred_at,recorded_at
  ) VALUES (
    v_audit_id,p_actor_user_id,
    CASE WHEN v_is_super_admin THEN 'super_admin' ELSE 'support_team_lead' END,
    jsonb_build_object('team_id',p_team_id),'update','support','support_ticket',p_ticket_id::text,
    'Support case assignment changed.',v_before,v_after,p_request_id,
    jsonb_build_object('assignment_id',v_assignment_id),v_now,v_now
  );

  SELECT jsonb_build_object(
    'ticket_id',p_ticket_id,'assignment_id',v_assignment_id,'assigned_team_id',p_team_id,
    'assigned_user_id',p_assigned_user_id,'updated_at',updated_at,'replayed',false
  ) INTO v_result FROM public.support_tickets WHERE id=p_ticket_id;

  INSERT INTO public.support_ticket_assignment_requests(
    idempotency_key,ticket_id,actor_user_id,payload_hash,result
  ) VALUES(p_idempotency_key,p_ticket_id,p_actor_user_id,p_payload_hash,v_result);
  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_support_ticket_assign_atomic(UUID,UUID,TIMESTAMPTZ,UUID,TEXT,UUID,UUID,TEXT,TEXT)
 FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.admin_support_ticket_assign_atomic(UUID,UUID,TIMESTAMPTZ,UUID,TEXT,UUID,UUID,TEXT,TEXT)
 TO service_role;
COMMENT ON FUNCTION public.admin_support_ticket_assign_atomic(UUID,UUID,TIMESTAMPTZ,UUID,TEXT,UUID,UUID,TEXT,TEXT)
 IS 'Atomic audited support-team assignment and reassignment. Super Admin may route across teams; active team leads may assign within their own team.';

COMMIT;

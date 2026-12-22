-- Stage 9.5.186 — Audited staff support-case actions.
-- Public replies, private internal notes, status and priority changes are atomic.
BEGIN;

CREATE TABLE IF NOT EXISTS public.support_ticket_action_requests (
  idempotency_key UUID PRIMARY KEY,
  ticket_id UUID NOT NULL REFERENCES public.support_tickets(id) ON DELETE RESTRICT,
  actor_user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  action_type TEXT NOT NULL CHECK (action_type IN ('public_reply','internal_note','status','priority')),
  payload_hash TEXT NOT NULL CHECK (payload_hash ~ '^[a-f0-9]{64}$'),
  result JSONB NOT NULL CHECK (jsonb_typeof(result)='object'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE public.support_ticket_action_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.support_ticket_action_requests FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON TABLE public.support_ticket_action_requests TO service_role;

CREATE OR REPLACE FUNCTION public.admin_support_ticket_action_atomic(
  p_actor_user_id UUID,
  p_ticket_id UUID,
  p_expected_updated_at TIMESTAMPTZ,
  p_idempotency_key UUID,
  p_payload_hash TEXT,
  p_action_type TEXT,
  p_message TEXT DEFAULT NULL,
  p_status TEXT DEFAULT NULL,
  p_priority TEXT DEFAULT NULL,
  p_request_id TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path=''
AS $$
DECLARE
  v_ticket public.support_tickets%ROWTYPE;
  v_existing public.support_ticket_action_requests%ROWTYPE;
  v_is_super_admin BOOLEAN := FALSE;
  v_can_manage BOOLEAN := FALSE;
  v_role_snapshot TEXT := 'support_agent';
  v_message_id UUID;
  v_audit_id UUID;
  v_now TIMESTAMPTZ := now();
  v_result JSONB;
  v_event_type TEXT;
  v_action TEXT;
  v_previous JSONB;
  v_new JSONB;
BEGIN
  IF p_actor_user_id IS NULL OR p_ticket_id IS NULL OR p_expected_updated_at IS NULL
     OR p_idempotency_key IS NULL OR p_payload_hash IS NULL
     OR p_payload_hash !~ '^[a-f0-9]{64}$'
     OR p_action_type IS NULL
     OR p_action_type NOT IN ('public_reply','internal_note','status','priority')
     OR (p_request_id IS NOT NULL AND length(p_request_id)>100)
     OR (p_action_type IN ('public_reply','internal_note') AND
         (p_message IS NULL OR length(btrim(p_message)) NOT BETWEEN 2 AND 4000))
     OR (p_action_type NOT IN ('public_reply','internal_note') AND p_message IS NOT NULL)
     OR (p_action_type='status' AND (p_status IS NULL OR p_status NOT IN
         ('open','assigned','in_progress','waiting_for_customer','waiting_for_internal_team','resolved','closed','reopened')))
     OR (p_action_type<>'status' AND p_status IS NOT NULL)
     OR (p_action_type='priority' AND (p_priority IS NULL OR p_priority NOT IN ('low','normal','high','urgent','critical')))
     OR (p_action_type<>'priority' AND p_priority IS NOT NULL) THEN
    RAISE EXCEPTION 'Invalid support action.' USING ERRCODE='22023';
  END IF;

  SELECT * INTO v_ticket FROM public.support_tickets WHERE id=p_ticket_id FOR UPDATE;
  IF NOT private.audit_payload_is_safe(jsonb_build_object(
    'scope',jsonb_build_object('team_id',v_ticket.assigned_team_id),
    'before',jsonb_build_object('status',v_ticket.ticket_status,'priority',v_ticket.priority),
    'after',jsonb_build_object('status',v_ticket.ticket_status,'priority',v_ticket.priority),
    'metadata',jsonb_build_object('action_type',p_action_type,'request_id',p_request_id)
  )) THEN
    RAISE EXCEPTION 'Support audit payload contains prohibited sensitive data.';
  END IF;


  IF NOT FOUND THEN RAISE EXCEPTION 'Support case not found.' USING ERRCODE='P0002'; END IF;
  SELECT EXISTS(
    SELECT 1 FROM public.user_roles
    WHERE user_id=p_actor_user_id AND role_key='super_admin'
      AND scope_type='global' AND scope_id='*'
  ) INTO v_is_super_admin;

  SELECT EXISTS(
    SELECT 1 FROM public.user_roles ur
    JOIN public.role_permissions rp ON rp.role_key=ur.role_key
    WHERE ur.user_id=p_actor_user_id AND rp.permission_key='manage_support_tickets'
  ) OR EXISTS(
    SELECT 1 FROM public.user_permissions up
    WHERE up.user_id=p_actor_user_id
      AND up.permission_key='manage_support_tickets'
      AND (up.expires_at IS NULL OR up.expires_at>v_now)
      AND (
        (up.scope_type='global' AND up.scope_id='*')
        OR (up.scope_type='country' AND up.scope_id=v_ticket.country_code)
        OR (up.scope_type='state' AND up.scope_id=v_ticket.state_code)
        OR (up.scope_type='city' AND up.scope_id=v_ticket.city_code)
      )
  ) INTO v_can_manage;

  IF NOT v_is_super_admin AND NOT v_can_manage THEN
    RAISE EXCEPTION 'Support-management permission is required.' USING ERRCODE='42501';
  END IF;

  IF NOT v_is_super_admin AND NOT EXISTS(
    SELECT 1
    FROM public.regional_support_team_members m
    WHERE m.user_id=p_actor_user_id AND m.member_status='active'
      AND (
        m.team_id=v_ticket.assigned_team_id
        OR EXISTS(
          SELECT 1 FROM public.support_ticket_assignments a
          WHERE a.ticket_id=p_ticket_id AND a.assignment_status='active'
            AND (a.assigned_user_id=p_actor_user_id OR a.assigned_team_id=m.team_id)
        )
      )
  ) THEN
    RAISE EXCEPTION 'This case is outside your assigned support workspace.' USING ERRCODE='42501';
  END IF;

  SELECT * INTO v_existing FROM public.support_ticket_action_requests
   WHERE idempotency_key=p_idempotency_key FOR UPDATE;
  IF FOUND THEN
    IF v_existing.ticket_id<>p_ticket_id OR v_existing.actor_user_id<>p_actor_user_id
       OR v_existing.action_type<>p_action_type OR v_existing.payload_hash<>p_payload_hash THEN
      RAISE EXCEPTION 'Idempotency key conflicts with another support action.' USING ERRCODE='23505';
    END IF;
    RETURN v_existing.result || jsonb_build_object('replayed',true);
  END IF;

  IF v_ticket.updated_at IS DISTINCT FROM p_expected_updated_at THEN
    RAISE EXCEPTION 'This support case has changed. Refresh it before continuing.' USING ERRCODE='40001';
  END IF;
  IF v_ticket.ticket_status='cancelled' THEN
    RAISE EXCEPTION 'Cancelled support cases cannot be changed.' USING ERRCODE='55000';
  END IF;
  IF p_action_type='public_reply' AND v_ticket.ticket_status='closed' THEN
    RAISE EXCEPTION 'Closed support cases must be reopened before a customer reply.' USING ERRCODE='55000';
  END IF;

  IF p_action_type IN ('public_reply','internal_note') THEN
    v_message_id:=gen_random_uuid();
    INSERT INTO public.support_ticket_messages(
      id,ticket_id,sender_user_id,sender_type,message_type,message_body,is_internal_note,delivery_channel,created_at
    ) VALUES (
      v_message_id,p_ticket_id,p_actor_user_id,
      CASE WHEN v_is_super_admin THEN 'administrator' ELSE 'support_agent' END,
      'text',btrim(p_message),p_action_type='internal_note',
      CASE WHEN p_action_type='public_reply' THEN 'in_app' ELSE NULL END,v_now
    );
    IF p_action_type='public_reply' THEN
      UPDATE public.support_tickets
      SET first_response_at=COALESCE(first_response_at,v_now),
          last_agent_response_at=v_now,
          ticket_status='waiting_for_customer',
          resolved_at=NULL,
          updated_at=v_now
      WHERE id=p_ticket_id;
      v_event_type:='agent_replied';
      v_action:='support.public_reply';
    ELSE
      UPDATE public.support_tickets SET updated_at=v_now WHERE id=p_ticket_id;
      v_event_type:='internal_note_added';
      v_action:='support.internal_note';
    END IF;
    INSERT INTO public.support_ticket_events(
      ticket_id,event_type,event_description,actor_user_id,event_metadata,created_at
    ) VALUES (
      p_ticket_id,v_event_type,
      CASE WHEN p_action_type='public_reply' THEN 'Support staff sent a customer reply.' ELSE 'Support staff added an internal case note.' END,
      p_actor_user_id,jsonb_build_object('message_id',v_message_id,'request_id',p_request_id),v_now
    );
    v_previous:=jsonb_build_object('status',v_ticket.ticket_status);
    SELECT jsonb_build_object('status',ticket_status,'priority',priority)
      INTO v_new FROM public.support_tickets WHERE id=p_ticket_id;
  ELSIF p_action_type='status' THEN
    v_previous:=jsonb_build_object('status',v_ticket.ticket_status);
    UPDATE public.support_tickets
    SET ticket_status=p_status,
        resolved_at=CASE WHEN p_status='resolved' THEN v_now WHEN p_status='reopened' THEN NULL ELSE resolved_at END,
        closed_at=CASE WHEN p_status='closed' THEN v_now WHEN p_status='reopened' THEN NULL ELSE closed_at END,
        updated_at=v_now
    WHERE id=p_ticket_id;
    v_event_type:=CASE WHEN p_status='resolved' THEN 'resolved' WHEN p_status='closed' THEN 'closed' WHEN p_status='reopened' THEN 'reopened' ELSE 'status_changed' END;
    v_action:='support.status_changed';
    v_new:=jsonb_build_object('status',p_status);
    INSERT INTO public.support_ticket_events(
      ticket_id,event_type,previous_value,new_value,event_description,actor_user_id,event_metadata,created_at
    ) VALUES (
      p_ticket_id,v_event_type,v_previous,v_new,'Support case status changed by authorised staff.',
      p_actor_user_id,jsonb_build_object('request_id',p_request_id),v_now
    );
  ELSE
    v_previous:=jsonb_build_object('priority',v_ticket.priority);
    UPDATE public.support_tickets SET priority=p_priority,updated_at=v_now WHERE id=p_ticket_id;
    v_event_type:='priority_changed';
    v_action:='support.priority_changed';
    v_new:=jsonb_build_object('priority',p_priority);
    INSERT INTO public.support_ticket_events(
      ticket_id,event_type,previous_value,new_value,event_description,actor_user_id,event_metadata,created_at
    ) VALUES (
      p_ticket_id,v_event_type,v_previous,v_new,'Support case priority changed by authorised staff.',
      p_actor_user_id,jsonb_build_object('request_id',p_request_id),v_now
    );
  END IF;

  SELECT * INTO v_ticket FROM public.support_tickets WHERE id=p_ticket_id;
  INSERT INTO public.audit_logs(
    event_category,action,action_description,actor_type,actor_user_id,actor_role_snapshot,
    actor_scope_snapshot,target_type,target_id,result,request_id,metadata,occurred_at,recorded_at
  ) VALUES (
    'support',v_action,'Authorised staff performed a support-case action.',
    CASE WHEN v_is_super_admin THEN 'admin' ELSE 'staff' END,p_actor_user_id,
    CASE WHEN v_is_super_admin THEN 'super_admin' ELSE 'support_agent' END,
    jsonb_build_object('team_id',v_ticket.assigned_team_id),
    'support_ticket',p_ticket_id::text,'success',p_request_id,
    jsonb_build_object('action_type',p_action_type,'event_type',v_event_type),v_now,v_now
  ) RETURNING id INTO v_audit_id;

  INSERT INTO public.administrative_activity_logs(
    audit_log_id,admin_user_id,admin_role_snapshot,admin_scope_snapshot,activity_type,
    module_name,target_type,target_id,change_summary,before_snapshot,after_snapshot,
    request_id,metadata,occurred_at,recorded_at
  ) VALUES (
    v_audit_id,p_actor_user_id,
    CASE WHEN v_is_super_admin THEN 'super_admin' ELSE 'support_agent' END,
    jsonb_build_object('team_id',v_ticket.assigned_team_id),
    CASE WHEN p_action_type IN ('public_reply','internal_note') THEN 'other' ELSE 'update' END,
    'support', 'support_ticket',p_ticket_id::text,
    'Support case action: '||p_action_type,
    v_previous,v_new,p_request_id,
    jsonb_build_object('action_type',p_action_type),v_now,v_now
  );

  v_result:=jsonb_build_object(
    'ticket_id',p_ticket_id,'ticket_reference',v_ticket.ticket_reference,
    'ticket_status',v_ticket.ticket_status,'priority',v_ticket.priority,
    'updated_at',v_ticket.updated_at,'message_id',v_message_id,'action_type',p_action_type,'replayed',false
  );
  INSERT INTO public.support_ticket_action_requests(
    idempotency_key,ticket_id,actor_user_id,action_type,payload_hash,result
  ) VALUES(p_idempotency_key,p_ticket_id,p_actor_user_id,p_action_type,p_payload_hash,v_result);
  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_support_ticket_action_atomic(UUID,UUID,TIMESTAMPTZ,UUID,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT)
 FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.admin_support_ticket_action_atomic(UUID,UUID,TIMESTAMPTZ,UUID,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT)
 TO service_role;

COMMENT ON FUNCTION public.admin_support_ticket_action_atomic(UUID,UUID,TIMESTAMPTZ,UUID,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT)
 IS 'Atomic, idempotent and audited staff replies, internal notes, status and priority actions. Enforces support-management permission and assigned team scope; only service_role may execute.';

COMMIT;

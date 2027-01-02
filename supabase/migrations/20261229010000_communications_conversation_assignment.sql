-- Stage 9.5.266 — audited team assignment for inbound communications.
-- Conversation routing is separate from verified Rewario account identity.
BEGIN;

CREATE TABLE IF NOT EXISTS public.communication_conversation_assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL REFERENCES public.communication_conversations(id) ON DELETE RESTRICT,
  assigned_team_id uuid NOT NULL REFERENCES public.regional_support_teams(id) ON DELETE RESTRICT,
  assigned_user_id uuid REFERENCES auth.users(id) ON DELETE RESTRICT,
  assigned_by uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  assignment_status text NOT NULL DEFAULT 'active'
    CHECK (assignment_status IN ('active','reassigned','completed')),
  assignment_note text CHECK (assignment_note IS NULL OR length(assignment_note) <= 500),
  assigned_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_communication_conversation_active_assignment
  ON public.communication_conversation_assignments(conversation_id)
  WHERE assignment_status='active';
CREATE INDEX IF NOT EXISTS idx_communication_conversation_assignment_team
  ON public.communication_conversation_assignments(assigned_team_id,assignment_status);
CREATE INDEX IF NOT EXISTS idx_communication_conversation_assignment_user
  ON public.communication_conversation_assignments(assigned_user_id,assignment_status)
  WHERE assigned_user_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.communication_conversation_assignment_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL REFERENCES public.communication_conversations(id) ON DELETE RESTRICT,
  assignment_id uuid REFERENCES public.communication_conversation_assignments(id) ON DELETE RESTRICT,
  actor_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  event_type text NOT NULL CHECK (event_type IN ('assigned','reassigned')),
  previous_team_id uuid,
  new_team_id uuid NOT NULL,
  request_id text,
  occurred_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_communication_assignment_events_conversation
  ON public.communication_conversation_assignment_events(conversation_id,occurred_at DESC);

CREATE OR REPLACE FUNCTION private.prevent_communication_assignment_event_mutation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path=''
AS $trigger$
BEGIN
  RAISE EXCEPTION 'Communications assignment events are append-only.' USING ERRCODE='42501';
END;
$trigger$;
REVOKE ALL ON FUNCTION private.prevent_communication_assignment_event_mutation() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER communication_assignment_events_append_only
  BEFORE UPDATE OR DELETE ON public.communication_conversation_assignment_events
  FOR EACH ROW EXECUTE FUNCTION private.prevent_communication_assignment_event_mutation();

ALTER TABLE public.communication_conversation_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.communication_conversation_assignment_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.communication_conversation_assignments FROM PUBLIC,anon,authenticated;
REVOKE ALL ON public.communication_conversation_assignment_events FROM PUBLIC,anon,authenticated;
GRANT ALL ON public.communication_conversation_assignments TO service_role;
GRANT ALL ON public.communication_conversation_assignment_events TO service_role;

CREATE OR REPLACE FUNCTION public.admin_communication_conversation_assign_atomic(
  p_actor_user_id uuid,
  p_conversation_id uuid,
  p_team_id uuid,
  p_assigned_user_id uuid DEFAULT NULL,
  p_assignment_note text DEFAULT NULL,
  p_request_id text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path=''
AS $$
DECLARE
  v_conversation public.communication_conversations%ROWTYPE;
  v_team public.regional_support_teams%ROWTYPE;
  v_old public.communication_conversation_assignments%ROWTYPE;
  v_is_super_admin boolean := false;
  v_is_team_lead boolean := false;
  v_has_assignment boolean := false;
  v_assignment_id uuid;
  v_event_type text;
BEGIN
  IF p_actor_user_id IS NULL OR p_conversation_id IS NULL OR p_team_id IS NULL
    OR (p_assignment_note IS NOT NULL AND length(p_assignment_note)>500)
    OR (p_request_id IS NOT NULL AND length(p_request_id)>100) THEN
    RAISE EXCEPTION 'Invalid communications assignment.' USING ERRCODE='22023';
  END IF;
  SELECT * INTO v_conversation FROM public.communication_conversations
    WHERE id=p_conversation_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Conversation not found.' USING ERRCODE='P0002'; END IF;
  IF v_conversation.conversation_status IN ('resolved','archived') THEN RAISE EXCEPTION 'Resolved or archived conversations cannot be routed.' USING ERRCODE='55000'; END IF;
  SELECT * INTO v_old FROM public.communication_conversation_assignments
    WHERE conversation_id=p_conversation_id AND assignment_status='active' FOR UPDATE;
  v_has_assignment := FOUND;
  SELECT EXISTS(SELECT 1 FROM public.user_roles WHERE user_id=p_actor_user_id
    AND role_key='super_admin' AND scope_type='global' AND scope_id='*')
    INTO v_is_super_admin;
  IF NOT v_is_super_admin AND v_has_assignment THEN
    SELECT EXISTS(SELECT 1 FROM public.regional_support_team_members
      WHERE user_id=p_actor_user_id AND team_id=v_old.assigned_team_id
        AND member_status='active' AND member_role='team_lead')
      INTO v_is_team_lead;
  END IF;
  IF NOT v_is_super_admin AND NOT v_is_team_lead THEN
    RAISE EXCEPTION 'Only a global Super Admin or the assigned team lead may route this conversation.' USING ERRCODE='42501';
  END IF;
  SELECT * INTO v_team FROM public.regional_support_teams
    WHERE id=p_team_id AND team_status='active';
  IF NOT FOUND THEN RAISE EXCEPTION 'Choose an active support team.' USING ERRCODE='22023'; END IF;
  IF NOT v_is_super_admin AND p_team_id IS DISTINCT FROM v_old.assigned_team_id THEN
    RAISE EXCEPTION 'Team leads may route conversations only within their own team.' USING ERRCODE='42501';
  END IF;
  IF p_assigned_user_id IS NOT NULL AND NOT EXISTS(
    SELECT 1 FROM public.regional_support_team_members
    WHERE team_id=p_team_id AND user_id=p_assigned_user_id AND member_status='active'
      AND member_role IN ('team_lead','support_agent','specialist')
  ) THEN RAISE EXCEPTION 'Choose an active member of the selected team.' USING ERRCODE='22023'; END IF;
  IF v_conversation.support_ticket_id IS NOT NULL THEN
    IF EXISTS(
      SELECT 1 FROM public.support_tickets t WHERE t.id=v_conversation.support_ticket_id AND (
        (v_team.team_scope='country' AND v_team.country_code IS DISTINCT FROM t.country_code) OR
        (v_team.team_scope='state' AND (v_team.country_code IS DISTINCT FROM t.country_code OR v_team.state_code IS DISTINCT FROM t.state_code)) OR
        (v_team.team_scope='city' AND (v_team.country_code IS DISTINCT FROM t.country_code OR v_team.state_code IS DISTINCT FROM t.state_code OR v_team.city_code IS DISTINCT FROM t.city_code))
      )
    ) THEN RAISE EXCEPTION 'The selected team does not serve this case location.' USING ERRCODE='22023'; END IF;
  END IF;
  IF v_has_assignment AND v_old.assignment_status='active' THEN
    UPDATE public.communication_conversation_assignments
      SET assignment_status='reassigned',completed_at=now()
      WHERE id=v_old.id;
    v_event_type:='reassigned';
  ELSE
    v_event_type:='assigned';
  END IF;
  INSERT INTO public.communication_conversation_assignments(
    conversation_id,assigned_team_id,assigned_user_id,assigned_by,assignment_status,assignment_note
  ) VALUES(p_conversation_id,p_team_id,p_assigned_user_id,p_actor_user_id,'active',NULLIF(btrim(p_assignment_note),'')) RETURNING id INTO v_assignment_id;
  INSERT INTO public.communication_conversation_assignment_events(
    conversation_id,assignment_id,actor_user_id,event_type,previous_team_id,new_team_id,request_id
  ) VALUES(p_conversation_id,v_assignment_id,p_actor_user_id,v_event_type,
    CASE WHEN v_old.id IS NULL THEN NULL ELSE v_old.assigned_team_id END,p_team_id,p_request_id);
  RETURN jsonb_build_object('conversation_id',p_conversation_id,'assignment_id',v_assignment_id,
    'assigned_team_id',p_team_id,'assigned_user_id',p_assigned_user_id,'event_type',v_event_type);
END;
$$;
REVOKE ALL ON FUNCTION public.admin_communication_conversation_assign_atomic(uuid,uuid,uuid,uuid,text,text)
  FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.admin_communication_conversation_assign_atomic(uuid,uuid,uuid,uuid,text,text)
  TO service_role;
COMMENT ON FUNCTION public.admin_communication_conversation_assign_atomic(uuid,uuid,uuid,uuid,text,text)
  IS 'Atomic, audited communications routing. Only global Super Admin can initially route or change teams; assigned team leads may route within their own team.';

COMMIT;

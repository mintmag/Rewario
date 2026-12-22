-- Stage 9.5.190 — Super-admin governed support SLA policy administration.
BEGIN;

CREATE TABLE IF NOT EXISTS public.support_sla_policy_requests (
  idempotency_key UUID PRIMARY KEY,
  actor_user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  payload_hash TEXT NOT NULL CHECK (payload_hash ~ '^[a-f0-9]{64}$'),
  policy_id UUID,
  result JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE public.support_sla_policy_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.support_sla_policy_requests FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON TABLE public.support_sla_policy_requests TO service_role;

CREATE OR REPLACE FUNCTION public.admin_support_sla_policy_manage_atomic(
  p_actor_user_id UUID,
  p_idempotency_key UUID,
  p_payload_hash TEXT,
  p_action TEXT,
  p_policy_id UUID DEFAULT NULL,
  p_policy_code TEXT DEFAULT NULL,
  p_policy_name TEXT DEFAULT NULL,
  p_country_code TEXT DEFAULT NULL,
  p_state_code TEXT DEFAULT NULL,
  p_city_code TEXT DEFAULT NULL,
  p_ticket_category TEXT DEFAULT NULL,
  p_minimum_priority TEXT DEFAULT NULL,
  p_first_response_minutes INTEGER DEFAULT NULL,
  p_resolution_minutes INTEGER DEFAULT NULL,
  p_is_active BOOLEAN DEFAULT NULL,
  p_request_id TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path=''
AS $$
DECLARE
  v_existing public.support_sla_policy_requests%ROWTYPE;
  v_policy public.support_sla_policies%ROWTYPE;
  v_is_super_admin BOOLEAN;
  v_now TIMESTAMPTZ:=pg_catalog.now();
  v_before JSONB;
  v_after JSONB;
  v_audit_id UUID;
  v_result JSONB;
BEGIN
  IF p_actor_user_id IS NULL OR p_idempotency_key IS NULL
    OR p_payload_hash IS NULL OR p_payload_hash !~ '^[a-f0-9]{64}$'
    OR p_action NOT IN ('save','deactivate')
    OR (p_request_id IS NOT NULL AND length(p_request_id)>100) THEN
    RAISE EXCEPTION 'Invalid support SLA policy action.' USING ERRCODE='22023';
  END IF;

  SELECT EXISTS(SELECT 1 FROM public.user_roles
    WHERE user_id=p_actor_user_id AND role_key='super_admin'
      AND scope_type='global' AND scope_id='*') INTO v_is_super_admin;
  IF NOT v_is_super_admin THEN
    RAISE EXCEPTION 'Only the global Super Admin can manage support SLA policies.' USING ERRCODE='42501';
  END IF;

  SELECT * INTO v_existing FROM public.support_sla_policy_requests
    WHERE idempotency_key=p_idempotency_key FOR UPDATE;
  IF FOUND THEN
    IF v_existing.actor_user_id<>p_actor_user_id OR v_existing.payload_hash<>p_payload_hash THEN
      RAISE EXCEPTION 'SLA policy idempotency key conflict.' USING ERRCODE='23505';
    END IF;
    RETURN v_existing.result || jsonb_build_object('replayed',true);
  END IF;

  IF p_action='save' THEN
    IF p_policy_code IS NULL OR p_policy_code !~ '^[a-z0-9][a-z0-9_-]{2,63}$'
      OR p_policy_name IS NULL OR length(btrim(p_policy_name)) NOT BETWEEN 3 AND 120
      OR p_country_code IS NOT NULL AND p_country_code !~ '^[A-Z]{2}$'
      OR p_state_code IS NOT NULL AND (p_country_code IS NULL OR length(btrim(p_state_code)) NOT BETWEEN 1 AND 80)
      OR p_city_code IS NOT NULL AND (p_state_code IS NULL OR length(btrim(p_city_code)) NOT BETWEEN 1 AND 80)
      OR p_ticket_category IS NOT NULL AND p_ticket_category NOT IN (
        'account','payments','airtime_data','bill_payments','digital_gifts','physical_surprises',
        'marketplace','delivery','rewards','referrals','travel','mobility','merchant',
        'partner','corporate_gifting','technical','complaint','suggestion','other')
      OR p_minimum_priority IS NOT NULL AND p_minimum_priority NOT IN ('low','normal','high','urgent','critical')
      OR p_first_response_minutes IS NULL OR p_first_response_minutes NOT BETWEEN 1 AND 525600
      OR p_resolution_minutes IS NULL OR p_resolution_minutes NOT BETWEEN p_first_response_minutes AND 525600
      OR p_is_active IS NULL THEN
      RAISE EXCEPTION 'Support SLA policy details are invalid.' USING ERRCODE='22023';
    END IF;

    IF p_policy_id IS NULL THEN
      INSERT INTO public.support_sla_policies(
        policy_code,policy_name,country_code,state_code,city_code,ticket_category,
        minimum_priority,first_response_minutes,resolution_minutes,is_active,created_by
      ) VALUES (
        p_policy_code,btrim(p_policy_name),p_country_code,p_state_code,p_city_code,p_ticket_category,
        p_minimum_priority,p_first_response_minutes,p_resolution_minutes,p_is_active,p_actor_user_id
      ) RETURNING * INTO v_policy;
      v_before:='{}'::JSONB;
    ELSE
      SELECT * INTO v_policy FROM public.support_sla_policies WHERE id=p_policy_id FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'Support SLA policy not found.' USING ERRCODE='P0002'; END IF;
      v_before:=jsonb_build_object('policy_code',v_policy.policy_code,'policy_name',v_policy.policy_name,
        'is_active',v_policy.is_active,'first_response_minutes',v_policy.first_response_minutes,
        'resolution_minutes',v_policy.resolution_minutes);
      UPDATE public.support_sla_policies SET
        policy_code=p_policy_code,policy_name=btrim(p_policy_name),country_code=p_country_code,
        state_code=p_state_code,city_code=p_city_code,ticket_category=p_ticket_category,
        minimum_priority=p_minimum_priority,first_response_minutes=p_first_response_minutes,
        resolution_minutes=p_resolution_minutes,is_active=p_is_active,updated_at=v_now
      WHERE id=p_policy_id RETURNING * INTO v_policy;
    END IF;
  ELSE
    IF p_policy_id IS NULL THEN RAISE EXCEPTION 'Choose a policy to deactivate.' USING ERRCODE='22023'; END IF;
    SELECT * INTO v_policy FROM public.support_sla_policies WHERE id=p_policy_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Support SLA policy not found.' USING ERRCODE='P0002'; END IF;
    v_before:=jsonb_build_object('policy_code',v_policy.policy_code,'is_active',v_policy.is_active);
    UPDATE public.support_sla_policies SET is_active=FALSE,updated_at=v_now
      WHERE id=p_policy_id RETURNING * INTO v_policy;
  END IF;

  v_after:=jsonb_build_object(
    'policy_id',v_policy.id,'policy_code',v_policy.policy_code,'policy_name',v_policy.policy_name,
    'country_code',v_policy.country_code,'state_code',v_policy.state_code,'city_code',v_policy.city_code,
    'ticket_category',v_policy.ticket_category,'minimum_priority',v_policy.minimum_priority,
    'first_response_minutes',v_policy.first_response_minutes,'resolution_minutes',v_policy.resolution_minutes,
    'is_active',v_policy.is_active
  );
  IF NOT private.audit_payload_is_safe(jsonb_build_object(
    'before',v_before,'after',v_after,'metadata',jsonb_build_object('action',p_action,'request_id',p_request_id)
  )) THEN RAISE EXCEPTION 'Support SLA audit payload is not safe.'; END IF;

  INSERT INTO public.audit_logs(
    event_category,action,action_description,actor_type,actor_user_id,actor_role_snapshot,
    actor_scope_snapshot,target_type,target_id,result,request_id,metadata,occurred_at,recorded_at
  ) VALUES (
    'support','support.sla_policy_'||p_action,'Global Super Admin managed a support SLA policy.',
    'admin',p_actor_user_id,'super_admin','{"scope":"global"}'::JSONB,
    'support_sla_policy',v_policy.id::TEXT,'success',p_request_id,
    jsonb_build_object('policy_code',v_policy.policy_code,'is_active',v_policy.is_active),v_now,v_now
  ) RETURNING id INTO v_audit_id;

  INSERT INTO public.administrative_activity_logs(
    audit_log_id,admin_user_id,admin_role_snapshot,admin_scope_snapshot,activity_type,
    module_name,target_type,target_id,change_summary,before_snapshot,after_snapshot,
    request_id,metadata,occurred_at,recorded_at
  ) VALUES (
    v_audit_id,p_actor_user_id,'super_admin','{"scope":"global"}'::JSONB,
    CASE WHEN p_action='save' THEN 'update' ELSE 'update' END,'support','support_sla_policy',
    v_policy.id::TEXT,'Support SLA policy '||p_action||'.',v_before,v_after,
    p_request_id,jsonb_build_object('policy_code',v_policy.policy_code),v_now,v_now
  );

  v_result:=jsonb_build_object('policy',v_after,'replayed',FALSE);
  INSERT INTO public.support_sla_policy_requests(idempotency_key,actor_user_id,payload_hash,policy_id,result)
    VALUES(p_idempotency_key,p_actor_user_id,p_payload_hash,v_policy.id,v_result);
  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_support_sla_policy_manage_atomic(UUID,UUID,TEXT,TEXT,UUID,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT,INTEGER,INTEGER,BOOLEAN,TEXT)
 FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.admin_support_sla_policy_manage_atomic(UUID,UUID,TEXT,TEXT,UUID,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT,INTEGER,INTEGER,BOOLEAN,TEXT)
 TO service_role;

COMMIT;

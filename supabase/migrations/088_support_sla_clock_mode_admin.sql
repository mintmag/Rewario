-- Stage 9.5.194 — audited SLA clock-mode administration.
-- Clock mode applies prospectively; existing ticket SLA snapshots are immutable.
-- Keeps the existing policy-management transaction and idempotency ledger,
-- then records the selected clock mode in the same transaction.
BEGIN;

CREATE OR REPLACE FUNCTION public.admin_support_sla_policy_save_with_clock_atomic(
  p_actor_user_id UUID,
  p_idempotency_key UUID,
  p_payload_hash TEXT,
  p_policy_id UUID,
  p_policy_code TEXT,
  p_policy_name TEXT,
  p_country_code TEXT,
  p_state_code TEXT,
  p_city_code TEXT,
  p_ticket_category TEXT,
  p_minimum_priority TEXT,
  p_first_response_minutes INTEGER,
  p_resolution_minutes INTEGER,
  p_is_active BOOLEAN,
  p_sla_clock_mode TEXT,
  p_request_id TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_result JSONB;
  v_policy_id UUID;
  v_policy public.support_sla_policies%ROWTYPE;
  v_before JSONB;
  v_after JSONB;
  v_audit_id UUID;
  v_now TIMESTAMPTZ := pg_catalog.now();
BEGIN
  IF p_sla_clock_mode IS NULL
     OR p_sla_clock_mode NOT IN ('calendar_minutes','business_minutes') THEN
    RAISE EXCEPTION 'Choose a valid SLA clock mode.' USING ERRCODE = '22023';
  END IF;

  -- The existing atomic manager validates global Super Admin, owns the
  -- idempotency key, and records the complete policy mutation.
  v_result := public.admin_support_sla_policy_manage_atomic(
    p_actor_user_id,p_idempotency_key,p_payload_hash,'save',p_policy_id,
    p_policy_code,p_policy_name,p_country_code,p_state_code,p_city_code,
    p_ticket_category,p_minimum_priority,p_first_response_minutes,
    p_resolution_minutes,p_is_active,p_request_id
  );

  IF COALESCE((v_result->>'replayed')::BOOLEAN,FALSE) THEN
    RETURN v_result;
  END IF;

  v_policy_id := (v_result->'policy'->>'policy_id')::UUID;
  SELECT * INTO v_policy
  FROM public.support_sla_policies
  WHERE id = v_policy_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Support SLA policy not found after save.' USING ERRCODE = 'P0002';
  END IF;

  IF v_policy.sla_clock_mode IS DISTINCT FROM p_sla_clock_mode THEN
    v_before := jsonb_build_object(
      'policy_id',v_policy.id,'policy_code',v_policy.policy_code,
      'sla_clock_mode',v_policy.sla_clock_mode
    );

    UPDATE public.support_sla_policies
    SET sla_clock_mode = p_sla_clock_mode, updated_at = v_now
    WHERE id = v_policy.id
    RETURNING * INTO v_policy;

    v_after := jsonb_build_object(
      'policy_id',v_policy.id,'policy_code',v_policy.policy_code,
      'sla_clock_mode',v_policy.sla_clock_mode
    );

    IF NOT private.audit_payload_is_safe(jsonb_build_object(
      'before',v_before,'after',v_after,
      'metadata',jsonb_build_object('request_id',p_request_id,'change','sla_clock_mode')
    )) THEN
      RAISE EXCEPTION 'Support SLA clock-mode audit payload is not safe.';
    END IF;

    INSERT INTO public.audit_logs(
      event_category,action,action_description,actor_type,actor_user_id,
      actor_role_snapshot,actor_scope_snapshot,target_type,target_id,result,
      request_id,metadata,occurred_at,recorded_at
    ) VALUES (
      'support','support.sla_clock_mode_updated',
      'Global Super Admin changed a support SLA policy clock mode.',
      'admin',p_actor_user_id,'super_admin','{"scope":"global"}'::JSONB,
      'support_sla_policy',v_policy.id::TEXT,'success',p_request_id,
      jsonb_build_object('policy_code',v_policy.policy_code,'sla_clock_mode',v_policy.sla_clock_mode),
      v_now,v_now
    ) RETURNING id INTO v_audit_id;

    INSERT INTO public.administrative_activity_logs(
      audit_log_id,admin_user_id,admin_role_snapshot,admin_scope_snapshot,
      activity_type,module_name,target_type,target_id,change_summary,
      before_snapshot,after_snapshot,request_id,metadata,occurred_at,recorded_at
    ) VALUES (
      v_audit_id,p_actor_user_id,'super_admin','{"scope":"global"}'::JSONB,
      'update','support','support_sla_policy',v_policy.id::TEXT,
      'Support SLA clock mode updated.',v_before,v_after,p_request_id,
      jsonb_build_object('policy_code',v_policy.policy_code),v_now,v_now
    );
  END IF;

  v_result := jsonb_set(
    v_result,'{policy,sla_clock_mode}',to_jsonb(v_policy.sla_clock_mode),TRUE
  );

  -- Persist the enriched response in the same idempotency record. Replays
  -- return the original result and never repeat the clock-mode audit.
  UPDATE public.support_sla_policy_requests
  SET result = v_result
  WHERE idempotency_key = p_idempotency_key
    AND actor_user_id = p_actor_user_id
    AND payload_hash = p_payload_hash;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_support_sla_policy_save_with_clock_atomic(
  UUID,UUID,TEXT,UUID,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT,INTEGER,INTEGER,BOOLEAN,TEXT,TEXT
) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.admin_support_sla_policy_save_with_clock_atomic(
  UUID,UUID,TEXT,UUID,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT,INTEGER,INTEGER,BOOLEAN,TEXT,TEXT
) TO service_role;

COMMIT;

-- Stage 9.5.209 — Audited partner offer and integration availability controls.
BEGIN;

CREATE TABLE IF NOT EXISTS public.partner_service_admin_action_requests (
  idempotency_key uuid PRIMARY KEY,
  actor_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  payload_hash text NOT NULL CHECK (payload_hash ~ '^[a-f0-9]{64}$'),
  target_type text NOT NULL CHECK (target_type IN ('offer','integration')),
  target_id uuid NOT NULL,
  action_code text NOT NULL CHECK (action_code IN ('offer_paused','offer_resumed','integration_disabled','integration_enabled')),
  result jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);
ALTER TABLE public.partner_service_admin_action_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.partner_service_admin_action_requests FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON TABLE public.partner_service_admin_action_requests TO service_role;

CREATE OR REPLACE FUNCTION public.admin_partner_service_availability_action_atomic(
  p_actor_user_id uuid,
  p_target_type text,
  p_target_id uuid,
  p_action_code text,
  p_reason text,
  p_expected_updated_at timestamptz,
  p_idempotency_key uuid,
  p_payload_hash text,
  p_request_id text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path=''
AS $function$
DECLARE
  v_now timestamptz:=pg_catalog.now();
  v_existing public.partner_service_admin_action_requests%ROWTYPE;
  v_before jsonb;
  v_after jsonb;
  v_result jsonb;
  v_audit_id uuid;
  v_provider_id uuid;
  v_status text;
  v_updated_at timestamptz;
  v_integration_id uuid;
  v_auth_method text;
  v_secret_name text;
  v_actor_role text;
BEGIN
  IF p_actor_user_id IS NULL OR p_target_type IS NULL OR p_target_type NOT IN ('offer','integration')
    OR p_target_id IS NULL OR p_action_code IS NULL
    OR p_action_code NOT IN ('offer_paused','offer_resumed','integration_disabled','integration_enabled')
    OR (p_target_type='offer' AND p_action_code NOT IN ('offer_paused','offer_resumed'))
    OR (p_target_type='integration' AND p_action_code NOT IN ('integration_disabled','integration_enabled'))
    OR p_reason IS NULL OR pg_catalog.length(pg_catalog.btrim(p_reason)) NOT BETWEEN 20 AND 1000
    OR p_expected_updated_at IS NULL OR p_idempotency_key IS NULL
    OR p_payload_hash IS NULL OR p_payload_hash !~ '^[a-f0-9]{64}$'
    OR (p_request_id IS NOT NULL AND pg_catalog.length(p_request_id)>100) THEN
    RAISE EXCEPTION 'Invalid partner service availability action.' USING ERRCODE='22023';
  END IF;

  SELECT ur.role_key INTO v_actor_role FROM public.user_roles ur
    JOIN public.role_permissions rp ON rp.role_key=ur.role_key
    WHERE ur.user_id=p_actor_user_id AND ur.scope_type='global' AND ur.scope_id='*'
      AND rp.permission_key='manage_partner_services'
    ORDER BY CASE WHEN ur.role_key='super_admin' THEN 0 ELSE 1 END LIMIT 1;
  IF v_actor_role IS NULL AND EXISTS (
    SELECT 1 FROM public.user_permissions up WHERE up.user_id=p_actor_user_id
      AND up.permission_key='manage_partner_services' AND up.scope_type='global' AND up.scope_id='*'
      AND (up.expires_at IS NULL OR up.expires_at>v_now)
  ) THEN
    v_actor_role:='delegated_partner_manager';
  END IF;
  IF v_actor_role IS NULL THEN
    RAISE EXCEPTION 'Not authorised to manage partner services.' USING ERRCODE='42501';
  END IF;

  SELECT * INTO v_existing FROM public.partner_service_admin_action_requests
  WHERE idempotency_key=p_idempotency_key FOR UPDATE;
  IF FOUND THEN
    IF v_existing.actor_user_id<>p_actor_user_id OR v_existing.payload_hash<>p_payload_hash
      OR v_existing.target_type<>p_target_type OR v_existing.target_id<>p_target_id
      OR v_existing.action_code<>p_action_code THEN
      RAISE EXCEPTION 'Partner service idempotency key conflict.' USING ERRCODE='23505';
    END IF;
    RETURN v_existing.result || pg_catalog.jsonb_build_object('replayed',true);
  END IF;

  IF p_target_type='offer' THEN
    SELECT o.provider_id,o.offer_status,o.updated_at,o.integration_id
      INTO v_provider_id,v_status,v_updated_at,v_integration_id
    FROM public.partner_service_offers o WHERE o.id=p_target_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Partner service offer not found.' USING ERRCODE='P0002'; END IF;
    IF v_updated_at<>p_expected_updated_at THEN
      RAISE EXCEPTION 'Partner service offer changed; refresh before retrying.' USING ERRCODE='40001';
    END IF;
    v_before:=pg_catalog.jsonb_build_object('offer_status',v_status,'updated_at',v_updated_at);
    IF p_action_code='offer_paused' THEN
      IF v_status NOT IN ('published','pending_review') THEN
        RAISE EXCEPTION 'Only a published or pending offer can be paused.' USING ERRCODE='55000';
      END IF;
      UPDATE public.partner_service_offers SET offer_status='paused',updated_at=v_now WHERE id=p_target_id;
    ELSE
      IF v_status<>'paused' THEN RAISE EXCEPTION 'Only a paused offer can be resumed.' USING ERRCODE='55000'; END IF;
      IF NOT EXISTS (
        SELECT 1 FROM public.partner_service_providers p
        WHERE p.id=v_provider_id AND p.provider_status='active' AND p.verification_status='verified'
      ) OR NOT EXISTS (
        SELECT 1 FROM public.partner_service_agreements a
        WHERE a.provider_id=v_provider_id AND a.agreement_status='active'
          AND (a.effective_from IS NULL OR a.effective_from<=v_now::date)
          AND (a.effective_until IS NULL OR a.effective_until>=v_now::date)
      ) THEN
        RAISE EXCEPTION 'Offer cannot resume until the provider is active, verified and covered by a current active agreement.' USING ERRCODE='55000';
      END IF;
      IF v_integration_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM public.partner_service_integrations i
        WHERE i.id=v_integration_id AND i.integration_status='active'
          AND (i.authentication_method='none' OR i.credential_secret_name IS NOT NULL)
      ) THEN
        RAISE EXCEPTION 'Offer cannot resume until its integration is active and its required credentials are configured.' USING ERRCODE='55000';
      END IF;
      UPDATE public.partner_service_offers SET offer_status='published',published_at=COALESCE(published_at,v_now),updated_at=v_now WHERE id=p_target_id;
    END IF;
    SELECT pg_catalog.jsonb_build_object('offer_status',offer_status,'updated_at',updated_at)
      INTO v_after FROM public.partner_service_offers WHERE id=p_target_id;
  ELSE
    SELECT i.provider_id,i.integration_status,i.updated_at,i.authentication_method,i.credential_secret_name
      INTO v_provider_id,v_status,v_updated_at,v_auth_method,v_secret_name
    FROM public.partner_service_integrations i WHERE i.id=p_target_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Partner service integration not found.' USING ERRCODE='P0002'; END IF;
    IF v_updated_at<>p_expected_updated_at THEN
      RAISE EXCEPTION 'Partner integration changed; refresh before retrying.' USING ERRCODE='40001';
    END IF;
    v_before:=pg_catalog.jsonb_build_object('integration_status',v_status,'updated_at',v_updated_at);
    IF p_action_code='integration_disabled' THEN
      IF v_status='disabled' THEN RAISE EXCEPTION 'Integration is already disabled.' USING ERRCODE='55000'; END IF;
      UPDATE public.partner_service_integrations SET integration_status='disabled',updated_at=v_now WHERE id=p_target_id;
    ELSE
      IF v_status<>'disabled' THEN RAISE EXCEPTION 'Only a disabled integration can be enabled.' USING ERRCODE='55000'; END IF;
      IF NOT EXISTS (
        SELECT 1 FROM public.partner_service_providers p
        WHERE p.id=v_provider_id AND p.provider_status='active' AND p.verification_status='verified'
      ) OR NOT EXISTS (
        SELECT 1 FROM public.partner_service_agreements a
        WHERE a.provider_id=v_provider_id AND a.agreement_status='active'
          AND (a.effective_from IS NULL OR a.effective_from<=v_now::date)
          AND (a.effective_until IS NULL OR a.effective_until>=v_now::date)
      ) THEN
        RAISE EXCEPTION 'Integration cannot be enabled until the provider is active, verified and covered by a current active agreement.' USING ERRCODE='55000';
      END IF;
      IF v_auth_method IS DISTINCT FROM 'none' AND (v_secret_name IS NULL OR pg_catalog.btrim(v_secret_name)='') THEN
        RAISE EXCEPTION 'Configure the integration credential in the approved secret store before enabling it.' USING ERRCODE='55000';
      END IF;
      UPDATE public.partner_service_integrations SET integration_status='active',updated_at=v_now WHERE id=p_target_id;
    END IF;
    SELECT pg_catalog.jsonb_build_object('integration_status',integration_status,'updated_at',updated_at)
      INTO v_after FROM public.partner_service_integrations WHERE id=p_target_id;
  END IF;

  IF NOT private.audit_payload_is_safe(pg_catalog.jsonb_build_object(
    'before',v_before,'after',v_after,'metadata',pg_catalog.jsonb_build_object('action',p_action_code,'reason',p_reason,'request_id',p_request_id)
  )) THEN RAISE EXCEPTION 'Partner service audit payload is not safe.'; END IF;

  INSERT INTO public.audit_logs(
    event_category,action,action_description,actor_type,actor_user_id,actor_role_snapshot,
    actor_scope_snapshot,target_type,target_id,result,request_id,metadata,occurred_at,recorded_at
  ) VALUES (
    'partner_services','partner_services.'||p_action_code,
    'Administrator changed partner service availability.',
    'admin',p_actor_user_id,v_actor_role,'{"scope":"global"}'::jsonb,
    'partner_service_'||p_target_type,p_target_id::text,'success',p_request_id,
    pg_catalog.jsonb_build_object('reason',pg_catalog.btrim(p_reason)),v_now,v_now
  ) RETURNING id INTO v_audit_id;

  INSERT INTO public.administrative_activity_logs(
    audit_log_id,admin_user_id,admin_role_snapshot,admin_scope_snapshot,activity_type,
    module_name,target_type,target_id,change_summary,before_snapshot,after_snapshot,
    request_id,metadata,occurred_at,recorded_at
  ) VALUES (
    v_audit_id,p_actor_user_id,v_actor_role,'{"scope":"global"}'::jsonb,
    'update','partner_services','partner_service_'||p_target_type,p_target_id::text,
    'Partner service availability changed: '||p_action_code,v_before,v_after,p_request_id,
    pg_catalog.jsonb_build_object('reason',pg_catalog.btrim(p_reason)),v_now,v_now
  );

  v_result:=pg_catalog.jsonb_build_object(
    'target_type',p_target_type,'target_id',p_target_id,'action_code',p_action_code,
    'state',v_after,'replayed',false
  );
  INSERT INTO public.partner_service_admin_action_requests(
    idempotency_key,actor_user_id,payload_hash,target_type,target_id,action_code,result
  ) VALUES (p_idempotency_key,p_actor_user_id,p_payload_hash,p_target_type,p_target_id,p_action_code,v_result);
  RETURN v_result;
END;
$function$;

REVOKE ALL ON FUNCTION public.admin_partner_service_availability_action_atomic(uuid,text,uuid,text,text,timestamptz,uuid,text,text)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.admin_partner_service_availability_action_atomic(uuid,text,uuid,text,text,timestamptz,uuid,text,text)
  TO service_role;

COMMIT;

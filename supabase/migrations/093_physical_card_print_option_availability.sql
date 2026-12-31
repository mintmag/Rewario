-- Stage 9.5.201 — administrator pause/resume for temporarily unavailable print stocks.
BEGIN;

ALTER TABLE public.surprise_print_options
  ADD COLUMN IF NOT EXISTS is_temporarily_unavailable boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN public.surprise_print_options.is_temporarily_unavailable IS
'Operational availability switch. When true, the print option remains configured and auditable but is excluded from new customer catalogues and quotes until an authorised administrator resumes it.';

CREATE INDEX IF NOT EXISTS surprise_print_options_available_catalogue_idx
  ON public.surprise_print_options(country_code,currency_code,is_customer_selectable,is_temporarily_unavailable,is_active,display_order);

ALTER TABLE public.physical_card_catalogue_admin_events
  DROP CONSTRAINT IF EXISTS physical_card_catalogue_admin_events_action_code_check;
ALTER TABLE public.physical_card_catalogue_admin_events
  ADD CONSTRAINT physical_card_catalogue_admin_events_action_code_check
  CHECK (action_code IN (
    'specification_readiness_enabled','specification_readiness_disabled',
    'print_option_visibility_enabled','print_option_visibility_disabled',
    'print_option_paused','print_option_resumed',
    'design_published','design_unpublished'
  ));


-- Only the trusted Edge Function's service-role client can invoke this RPC.
CREATE OR REPLACE FUNCTION public.apply_physical_card_catalogue_admin_action(
  p_actor_user_id uuid,
  p_action_code text,
  p_target_id uuid,
  p_reason text,
  p_request_id text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_target_type text;
  v_enabled boolean;
  v_now timestamptz := pg_catalog.now();
  v_option record;
  v_design record;
BEGIN
  IF p_actor_user_id IS NULL
    OR p_action_code IS NULL
    OR p_action_code NOT IN (
      'specification_readiness_enabled','specification_readiness_disabled',
      'print_option_visibility_enabled','print_option_visibility_disabled',
      'print_option_paused','print_option_resumed',
      'design_published','design_unpublished'
    )
    OR p_target_id IS NULL
    OR p_reason IS NULL
    OR pg_catalog.length(pg_catalog.btrim(p_reason)) < 20
    OR pg_catalog.length(p_reason) > 2000 THEN
    RAISE EXCEPTION 'Invalid physical card catalogue action.' USING ERRCODE = '22023';
  END IF;

  IF NOT (
    EXISTS (
      SELECT 1
      FROM public.user_roles ur
      JOIN public.role_permissions rp ON rp.role_key = ur.role_key
      WHERE ur.user_id = p_actor_user_id
        AND ur.scope_type = 'global' AND ur.scope_id = '*'
        AND rp.permission_key = 'manage_physical_card_catalogue'
    )
    OR EXISTS (
      SELECT 1 FROM public.user_permissions up
      WHERE up.user_id = p_actor_user_id
        AND up.permission_key = 'manage_physical_card_catalogue'
        AND up.scope_type = 'global' AND up.scope_id = '*'
        AND (up.expires_at IS NULL OR up.expires_at > v_now)
    )
  ) THEN
    RAISE EXCEPTION 'Not authorised to manage physical card catalogue.' USING ERRCODE = '42501';
  END IF;

  v_enabled := p_action_code IN (
    'specification_readiness_enabled','print_option_visibility_enabled','print_option_resumed','design_published'
  );

  IF p_action_code IN ('specification_readiness_enabled','specification_readiness_disabled') THEN
    v_target_type := 'specification';
    UPDATE public.surprise_print_specifications
    SET production_ready = v_enabled,
        production_readiness_note = CASE WHEN v_enabled THEN pg_catalog.btrim(p_reason) ELSE NULL END,
        production_ready_by = CASE WHEN v_enabled THEN p_actor_user_id ELSE NULL END,
        production_ready_at = CASE WHEN v_enabled THEN v_now ELSE NULL END
    WHERE id = p_target_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Print specification not found.' USING ERRCODE = 'P0002'; END IF;

  ELSIF p_action_code IN ('print_option_visibility_enabled','print_option_visibility_disabled','print_option_paused','print_option_resumed') THEN
    v_target_type := 'print_option';
    IF v_enabled THEN
      SELECT o.id, o.country_code, o.currency_code, o.is_active,
             o.available_from, o.available_until,
             s.is_active AS specification_active,
             s.production_ready AS specification_ready
      INTO v_option
      FROM public.surprise_print_options o
      JOIN public.surprise_print_specifications s ON s.id = o.specification_id
      WHERE o.id = p_target_id;
      IF NOT FOUND OR v_option.country_code <> 'NG' OR v_option.currency_code <> 'NGN'
        OR NOT v_option.is_active OR NOT v_option.specification_active OR NOT v_option.specification_ready
        OR (v_option.available_from IS NOT NULL AND v_option.available_from > v_now)
        OR (v_option.available_until IS NOT NULL AND v_option.available_until <= v_now)
        OR NOT EXISTS (
          SELECT 1 FROM public.gift_card_designs d
          WHERE d.is_active = TRUE AND d.publication_status = 'published'
            AND d.supported_contexts @> ARRAY['physical_surprise']::text[]
        ) THEN
        RAISE EXCEPTION 'Print option is not eligible for customer visibility.' USING ERRCODE = '55000';
      END IF;
    END IF;
    UPDATE public.surprise_print_options
    SET is_customer_selectable = CASE WHEN p_action_code IN ('print_option_visibility_enabled','print_option_visibility_disabled') THEN v_enabled ELSE is_customer_selectable END,
        is_temporarily_unavailable = CASE WHEN p_action_code IN ('print_option_paused','print_option_resumed') THEN NOT v_enabled ELSE is_temporarily_unavailable END
    WHERE id = p_target_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Print option not found.' USING ERRCODE = 'P0002'; END IF;

  ELSE
    v_target_type := 'design';
    IF v_enabled THEN
      SELECT d.is_active, d.supported_contexts, d.preview_bucket, d.preview_storage_path
      INTO v_design
      FROM public.gift_card_designs d WHERE d.id = p_target_id;
      IF NOT FOUND OR NOT v_design.is_active
        OR NOT (v_design.supported_contexts @> ARRAY['physical_surprise']::text[])
        OR v_design.preview_bucket IS NULL OR v_design.preview_storage_path IS NULL THEN
        RAISE EXCEPTION 'Design is not eligible for publication.' USING ERRCODE = '55000';
      END IF;
    END IF;
    UPDATE public.gift_card_designs
    SET publication_status = CASE WHEN v_enabled THEN 'published' ELSE 'draft' END
    WHERE id = p_target_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Design not found.' USING ERRCODE = 'P0002'; END IF;
  END IF;

  INSERT INTO public.physical_card_catalogue_admin_events (
    actor_user_id, action_code, target_type, target_id, reason, request_id
  ) VALUES (
    p_actor_user_id, p_action_code, v_target_type, p_target_id, pg_catalog.btrim(p_reason), p_request_id
  );

  RETURN pg_catalog.jsonb_build_object(
    'action', p_action_code, 'target_type', v_target_type,
    'target_id', p_target_id, 'enabled', v_enabled, 'recorded_at', v_now
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.apply_physical_card_catalogue_admin_action(uuid,text,uuid,text,text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.apply_physical_card_catalogue_admin_action(uuid,text,uuid,text,text)
  TO service_role;


COMMIT;

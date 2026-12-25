-- Rewario immutable pricing-rule version history.
-- Each independently approved pricing change records the exact rule and ordered components.
CREATE TABLE IF NOT EXISTS public.pricing_rule_versions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  pricing_rule_id UUID NOT NULL REFERENCES public.pricing_rules(id) ON DELETE RESTRICT,
  version_number INTEGER NOT NULL CHECK (version_number > 0),
  change_request_id UUID NOT NULL REFERENCES public.pricing_rule_change_requests(id) ON DELETE RESTRICT,
  change_action TEXT NOT NULL CHECK (change_action IN ('created','updated','deactivated')),
  rule_snapshot JSONB NOT NULL CHECK (jsonb_typeof(rule_snapshot) = 'object'),
  components_snapshot JSONB NOT NULL CHECK (jsonb_typeof(components_snapshot) = 'array'),
  recorded_by UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  approved_by UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (pricing_rule_id, version_number),
  UNIQUE (change_request_id)
);
CREATE INDEX IF NOT EXISTS idx_pricing_rule_versions_history
ON public.pricing_rule_versions(pricing_rule_id, version_number DESC);
ALTER TABLE public.pricing_rule_versions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.pricing_rule_versions FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.pricing_rule_versions TO service_role;

CREATE OR REPLACE FUNCTION public.reject_pricing_rule_version_mutation()
RETURNS TRIGGER LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'PRICING_RULE_HISTORY_IS_IMMUTABLE';
END;
$$;
REVOKE ALL ON FUNCTION public.reject_pricing_rule_version_mutation() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER pricing_rule_versions_no_update
BEFORE UPDATE OR DELETE ON public.pricing_rule_versions
FOR EACH ROW EXECUTE FUNCTION public.reject_pricing_rule_version_mutation();
CREATE TRIGGER pricing_rule_versions_no_truncate
BEFORE TRUNCATE ON public.pricing_rule_versions
FOR EACH STATEMENT EXECUTE FUNCTION public.reject_pricing_rule_version_mutation();

CREATE OR REPLACE FUNCTION public.decide_pricing_rule_change(
  p_request_id UUID,
  p_reviewed_by UUID,
  p_decision TEXT,
  p_decision_note TEXT DEFAULT NULL
)
RETURNS TABLE(request_id UUID, request_status TEXT, approved_rule_id UUID)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_request public.pricing_rule_change_requests%ROWTYPE;
  v_rule JSONB;
  v_components JSONB;
  v_rule_id UUID;
  v_component JSONB;
  v_snapshot JSONB;
BEGIN
  IF p_request_id IS NULL OR p_reviewed_by IS NULL OR p_decision IS NULL OR p_decision NOT IN ('approve','reject') THEN
    RAISE EXCEPTION 'INVALID_PRICING_DECISION';
  END IF;
  IF p_decision_note IS NOT NULL AND length(p_decision_note) > 1000 THEN
    RAISE EXCEPTION 'INVALID_PRICING_DECISION_NOTE';
  END IF;
  SELECT * INTO v_request FROM public.pricing_rule_change_requests WHERE id = p_request_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'PRICING_CHANGE_NOT_FOUND'; END IF;
  IF v_request.request_status <> 'pending_approval' THEN RAISE EXCEPTION 'PRICING_CHANGE_ALREADY_REVIEWED'; END IF;
  IF v_request.requested_by = p_reviewed_by THEN RAISE EXCEPTION 'PRICING_MAKER_CHECKER_VIOLATION'; END IF;
  IF p_decision = 'reject' THEN
    UPDATE public.pricing_rule_change_requests
    SET request_status='rejected', reviewed_by=p_reviewed_by, reviewed_at=NOW(),
        decision_note=NULLIF(trim(p_decision_note),'')
    WHERE id=p_request_id;
    RETURN QUERY SELECT p_request_id,'rejected'::TEXT,NULL::UUID;
    RETURN;
  END IF;
  v_rule := v_request.proposed_rule->'rule';
  v_components := v_request.proposed_rule->'components';
  IF NOT EXISTS (SELECT 1 FROM public.pricing_categories WHERE id=(v_rule->>'category_id')::UUID AND is_active) THEN
    RAISE EXCEPTION 'PRICING_CATEGORY_UNAVAILABLE_AT_APPROVAL';
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(v_components) proposed(value)
    LEFT JOIN public.pricing_components pc ON pc.id=(proposed.value->>'component_id')::UUID
    WHERE pc.id IS NULL OR NOT pc.is_active OR pc.calculation_method NOT IN ('fixed','per_unit')
  ) THEN RAISE EXCEPTION 'PRICING_COMPONENT_UNAVAILABLE_AT_APPROVAL'; END IF;
  IF EXISTS (SELECT 1 FROM public.pricing_rules WHERE rule_code=v_rule->>'rule_code') THEN
    RAISE EXCEPTION 'PRICING_RULE_CODE_EXISTS';
  END IF;
  IF (SELECT service_type FROM public.pricing_categories WHERE id=(v_rule->>'category_id')::UUID)='physical_surprises' THEN
    IF v_rule->>'currency_code'<>'NGN' OR COALESCE(v_rule->>'base_amount_minor','0')<>'0'
       OR jsonb_array_length(v_components)<>8
       OR (SELECT count(*) FROM jsonb_array_elements(v_components) proposed(value)
           JOIN public.pricing_components pc ON pc.id=(proposed.value->>'component_id')::UUID
           WHERE pc.component_code IN ('card','printing','packaging','delivery','service','other','tax','discount'))<>8
    THEN RAISE EXCEPTION 'PHYSICAL_CARD_PRICING_REQUIRES_ALL_COMPONENTS'; END IF;
  END IF;
  INSERT INTO public.pricing_rules(
    rule_code,rule_name,description,category_id,country_code,state_code,city_code,
    currency_code,pricing_method,base_amount_minor,minimum_amount_minor,maximum_amount_minor,
    priority,valid_from,valid_until,is_active,created_by
  ) VALUES (
    v_rule->>'rule_code',v_rule->>'rule_name',NULLIF(v_rule->>'description',''),
    (v_rule->>'category_id')::UUID,NULLIF(v_rule->>'country_code',''),
    NULLIF(v_rule->>'state_code',''),NULLIF(v_rule->>'city_code',''),
    v_rule->>'currency_code',v_rule->>'pricing_method',(v_rule->>'base_amount_minor')::BIGINT,
    NULLIF(v_rule->>'minimum_amount_minor','')::BIGINT,NULLIF(v_rule->>'maximum_amount_minor','')::BIGINT,
    COALESCE((v_rule->>'priority')::INTEGER,100),NULLIF(v_rule->>'valid_from','')::TIMESTAMPTZ,
    NULLIF(v_rule->>'valid_until','')::TIMESTAMPTZ,TRUE,v_request.requested_by
  ) RETURNING id INTO v_rule_id;
  FOR v_component IN SELECT value FROM jsonb_array_elements(v_components) LOOP
    INSERT INTO public.pricing_rule_components(
      pricing_rule_id,component_id,calculation_order,amount_minor,
      minimum_amount_minor,maximum_amount_minor,is_mandatory,is_active
    ) VALUES (
      v_rule_id,(v_component->>'component_id')::UUID,
      COALESCE((v_component->>'calculation_order')::INTEGER,1),
      (v_component->>'amount_minor')::BIGINT,
      NULLIF(v_component->>'minimum_amount_minor','')::BIGINT,
      NULLIF(v_component->>'maximum_amount_minor','')::BIGINT,
      COALESCE((v_component->>'is_mandatory')::BOOLEAN,TRUE),TRUE
    );
  END LOOP;
  SELECT jsonb_build_object(
    'rule',to_jsonb(pr),
    'components',COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'rule_component',to_jsonb(prc),
        'component',to_jsonb(pc)
      ) ORDER BY prc.calculation_order,pc.component_code)
      FROM public.pricing_rule_components prc
      JOIN public.pricing_components pc ON pc.id=prc.component_id
      WHERE prc.pricing_rule_id=pr.id
    ),'[]'::JSONB)
  ) INTO v_snapshot
  FROM public.pricing_rules pr WHERE pr.id=v_rule_id;
  INSERT INTO public.pricing_rule_versions(
    pricing_rule_id,version_number,change_request_id,change_action,
    rule_snapshot,components_snapshot,recorded_by,approved_by
  ) VALUES (
    v_rule_id,1,p_request_id,'created',v_snapshot->'rule',
    v_snapshot->'components',v_request.requested_by,p_reviewed_by
  );
  UPDATE public.pricing_rule_change_requests
  SET request_status='approved',reviewed_by=p_reviewed_by,reviewed_at=NOW(),
      decision_note=NULLIF(trim(p_decision_note),''),approved_rule_id=v_rule_id
  WHERE id=p_request_id;
  RETURN QUERY SELECT p_request_id,'approved'::TEXT,v_rule_id;
END;
$$;
REVOKE ALL ON FUNCTION public.decide_pricing_rule_change(UUID,UUID,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.decide_pricing_rule_change(UUID,UUID,TEXT,TEXT) TO service_role;

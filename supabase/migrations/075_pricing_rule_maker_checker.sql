-- Rewario pricing maker-checker workflow.
-- Adds pending pricing-rule proposals without changing existing live pricing rows.

CREATE TABLE IF NOT EXISTS public.pricing_rule_change_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  request_reference TEXT NOT NULL UNIQUE,
  requested_by UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  reviewed_by UUID REFERENCES public.profiles(id) ON DELETE RESTRICT,
  request_status TEXT NOT NULL DEFAULT 'pending_approval'
    CHECK (request_status IN ('pending_approval','approved','rejected','cancelled')),
  proposed_rule JSONB NOT NULL,
  decision_note TEXT,
  approved_rule_id UUID REFERENCES public.pricing_rules(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  reviewed_at TIMESTAMPTZ,
  CONSTRAINT pricing_rule_change_review_pair CHECK (
    (reviewed_by IS NULL AND reviewed_at IS NULL AND request_status = 'pending_approval')
    OR
    (reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL AND request_status IN ('approved','rejected','cancelled'))
  ),
  CONSTRAINT pricing_rule_change_separation CHECK (reviewed_by IS NULL OR reviewed_by <> requested_by)
);

CREATE INDEX IF NOT EXISTS idx_pricing_rule_change_queue
ON public.pricing_rule_change_requests (request_status, created_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS idx_pricing_rule_pending_code
ON public.pricing_rule_change_requests ((proposed_rule->'rule'->>'rule_code'))
WHERE request_status = 'pending_approval';

ALTER TABLE public.pricing_rule_change_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.pricing_rule_change_requests FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.pricing_rule_change_requests TO service_role;

CREATE OR REPLACE FUNCTION public.submit_pricing_rule_change(
  p_requested_by UUID,
  p_proposed_rule JSONB
)
RETURNS TABLE(request_id UUID, request_reference TEXT)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_rule JSONB;
  v_components JSONB;
  v_reference TEXT;
  v_request_id UUID;
  v_category_id UUID;
  v_component JSONB;
  v_component_id UUID;
  v_count INTEGER := 0;
BEGIN
  IF p_requested_by IS NULL OR p_proposed_rule IS NULL THEN
    RAISE EXCEPTION 'INVALID_PRICING_PROPOSAL';
  END IF;
  IF jsonb_typeof(p_proposed_rule) <> 'object' THEN
    RAISE EXCEPTION 'INVALID_PRICING_PROPOSAL_SHAPE';
  END IF;
  IF (SELECT count(*) FROM jsonb_object_keys(p_proposed_rule)) <> 2
     OR NOT (p_proposed_rule ? 'rule')
     OR NOT (p_proposed_rule ? 'components') THEN
    RAISE EXCEPTION 'INVALID_PRICING_PROPOSAL_KEYS';
  END IF;
  v_rule := p_proposed_rule->'rule';
  v_components := p_proposed_rule->'components';
  IF v_rule IS NULL OR jsonb_typeof(v_rule) <> 'object'
     OR v_components IS NULL OR jsonb_typeof(v_components) <> 'array' THEN
    RAISE EXCEPTION 'INVALID_PRICING_PROPOSAL_SHAPE';
  END IF;
  IF jsonb_array_length(v_components) < 1 OR jsonb_array_length(v_components) > 30 THEN
    RAISE EXCEPTION 'INVALID_PRICING_COMPONENT_COUNT';
  END IF;
  IF (SELECT count(*) FROM jsonb_object_keys(v_rule)) > 18 THEN
    RAISE EXCEPTION 'TOO_MANY_PRICING_RULE_FIELDS';
  END IF;
  IF COALESCE(v_rule->>'rule_code','') !~ '^[A-Z0-9][A-Z0-9_-]{1,79}$'
     OR length(COALESCE(v_rule->>'rule_name','')) NOT BETWEEN 2 AND 120
     OR COALESCE(v_rule->>'currency_code','') !~ '^[A-Z]{3}$'
     OR COALESCE(v_rule->>'pricing_method','') NOT IN ('fixed','per_unit')
     OR COALESCE(v_rule->>'base_amount_minor','') !~ '^[0-9]{1,13}$'
     OR COALESCE(v_rule->>'priority','100') !~ '^[0-9]{1,4}$'
     OR (v_rule ? 'country_code' AND COALESCE(v_rule->>'country_code','') !~ '^[A-Z]{2}$')
     OR length(COALESCE(v_rule->>'state_code','')) > 40
     OR length(COALESCE(v_rule->>'city_code','')) > 60
     OR length(COALESCE(v_rule->>'description','')) > 500 THEN
    RAISE EXCEPTION 'INVALID_PRICING_RULE_FIELDS';
  END IF;
  BEGIN
    v_category_id := (v_rule->>'category_id')::UUID;
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'INVALID_PRICING_CATEGORY';
  END;
  IF NOT EXISTS (SELECT 1 FROM public.pricing_categories WHERE id = v_category_id AND is_active) THEN
    RAISE EXCEPTION 'PRICING_CATEGORY_UNAVAILABLE';
  END IF;
  IF (SELECT service_type FROM public.pricing_categories WHERE id = v_category_id) = 'physical_surprises' THEN
    IF v_rule->>'currency_code' <> 'NGN' OR COALESCE(v_rule->>'base_amount_minor','0') <> '0' THEN
      RAISE EXCEPTION 'PHYSICAL_CARD_PRICING_USES_COMPONENT_TOTAL_ONLY';
    END IF;
    IF jsonb_array_length(v_components) <> 8 OR (
      SELECT count(*)
      FROM jsonb_array_elements(v_components) AS proposed(value)
      JOIN public.pricing_components pc ON pc.id = (proposed.value->>'component_id')::UUID
      WHERE pc.component_code IN ('card','printing','packaging','delivery','service','other','tax','discount')
    ) <> 8 THEN
      RAISE EXCEPTION 'PHYSICAL_CARD_PRICING_REQUIRES_ALL_COMPONENTS';
    END IF;
  END IF;
  IF EXISTS (SELECT 1 FROM public.pricing_rules WHERE rule_code = v_rule->>'rule_code') THEN
    RAISE EXCEPTION 'PRICING_RULE_CODE_EXISTS';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.pricing_rule_change_requests pending
    WHERE pending.request_status = 'pending_approval'
      AND pending.proposed_rule->'rule'->>'rule_code' = v_rule->>'rule_code'
  ) THEN
    RAISE EXCEPTION 'PRICING_RULE_CODE_PENDING';
  END IF;
  FOR v_component IN SELECT value FROM jsonb_array_elements(v_components) LOOP
    v_count := v_count + 1;
    IF jsonb_typeof(v_component) <> 'object'
       OR (SELECT count(*) FROM jsonb_object_keys(v_component)) > 8
       OR COALESCE(v_component->>'amount_minor','') !~ '^[0-9]{1,13}$'
       OR COALESCE(v_component->>'calculation_order','1') !~ '^[0-9]{1,3}$' THEN
      RAISE EXCEPTION 'INVALID_PRICING_COMPONENT';
    END IF;
    BEGIN
      v_component_id := (v_component->>'component_id')::UUID;
    EXCEPTION WHEN OTHERS THEN
      RAISE EXCEPTION 'INVALID_PRICING_COMPONENT_ID';
    END;
    IF NOT EXISTS (
      SELECT 1 FROM public.pricing_components
      WHERE id = v_component_id AND is_active
        AND calculation_method IN ('fixed','per_unit')
    ) THEN
      RAISE EXCEPTION 'PRICING_COMPONENT_UNAVAILABLE';
    END IF;
    IF (
      SELECT count(DISTINCT item.value->>'component_id')
      FROM jsonb_array_elements(v_components) AS item(value)
    ) <> jsonb_array_length(v_components) THEN
      RAISE EXCEPTION 'DUPLICATE_PRICING_COMPONENT';
    END IF;
  END LOOP;
  v_reference := 'RWP-' || upper(substr(replace(gen_random_uuid()::text,'-',''),1,12));
  INSERT INTO public.pricing_rule_change_requests(request_reference, requested_by, proposed_rule)
  VALUES (v_reference, p_requested_by, p_proposed_rule)
  RETURNING id INTO v_request_id;
  RETURN QUERY SELECT v_request_id, v_reference;
END;
$$;

CREATE OR REPLACE FUNCTION public.decide_pricing_rule_change(
  p_request_id UUID,
  p_reviewed_by UUID,
  p_decision TEXT,
  p_decision_note TEXT DEFAULT NULL
)
RETURNS TABLE(request_id UUID, request_status TEXT, approved_rule_id UUID)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_request public.pricing_rule_change_requests%ROWTYPE;
  v_rule JSONB;
  v_components JSONB;
  v_rule_id UUID;
  v_component JSONB;
BEGIN
  IF p_request_id IS NULL OR p_reviewed_by IS NULL OR p_decision IS NULL OR p_decision NOT IN ('approve','reject') THEN
    RAISE EXCEPTION 'INVALID_PRICING_DECISION';
  END IF;
  IF p_decision_note IS NOT NULL AND length(p_decision_note) > 1000 THEN
    RAISE EXCEPTION 'INVALID_PRICING_DECISION_NOTE';
  END IF;
  SELECT * INTO v_request FROM public.pricing_rule_change_requests
  WHERE id = p_request_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'PRICING_CHANGE_NOT_FOUND'; END IF;
  IF v_request.request_status <> 'pending_approval' THEN
    RAISE EXCEPTION 'PRICING_CHANGE_ALREADY_REVIEWED';
  END IF;
  IF v_request.requested_by = p_reviewed_by THEN
    RAISE EXCEPTION 'PRICING_MAKER_CHECKER_VIOLATION';
  END IF;
  IF p_decision = 'reject' THEN
    UPDATE public.pricing_rule_change_requests
    SET request_status = 'rejected', reviewed_by = p_reviewed_by,
        reviewed_at = NOW(), decision_note = NULLIF(trim(p_decision_note),'')
    WHERE id = p_request_id;
    RETURN QUERY SELECT p_request_id, 'rejected'::TEXT, NULL::UUID;
    RETURN;
  END IF;
  v_rule := v_request.proposed_rule->'rule';
  v_components := v_request.proposed_rule->'components';
  IF NOT EXISTS (
    SELECT 1 FROM public.pricing_categories
    WHERE id = (v_rule->>'category_id')::UUID AND is_active
  ) THEN
    RAISE EXCEPTION 'PRICING_CATEGORY_UNAVAILABLE_AT_APPROVAL';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM jsonb_array_elements(v_components) AS proposed(value)
    LEFT JOIN public.pricing_components pc ON pc.id = (proposed.value->>'component_id')::UUID
    WHERE pc.id IS NULL OR NOT pc.is_active OR pc.calculation_method NOT IN ('fixed','per_unit')
  ) THEN
    RAISE EXCEPTION 'PRICING_COMPONENT_UNAVAILABLE_AT_APPROVAL';
  END IF;
  IF EXISTS (SELECT 1 FROM public.pricing_rules WHERE rule_code = v_rule->>'rule_code') THEN
    RAISE EXCEPTION 'PRICING_RULE_CODE_EXISTS';
  END IF;
  INSERT INTO public.pricing_rules(
    rule_code, rule_name, description, category_id, country_code, state_code, city_code,
    currency_code, pricing_method, base_amount_minor, minimum_amount_minor, maximum_amount_minor,
    priority, valid_from, valid_until, is_active, created_by
  ) VALUES (
    v_rule->>'rule_code', v_rule->>'rule_name', NULLIF(v_rule->>'description',''),
    (v_rule->>'category_id')::UUID, NULLIF(v_rule->>'country_code',''),
    NULLIF(v_rule->>'state_code',''), NULLIF(v_rule->>'city_code',''),
    v_rule->>'currency_code', v_rule->>'pricing_method',
    (v_rule->>'base_amount_minor')::BIGINT,
    NULLIF(v_rule->>'minimum_amount_minor','')::BIGINT,
    NULLIF(v_rule->>'maximum_amount_minor','')::BIGINT,
    COALESCE((v_rule->>'priority')::INTEGER,100),
    NULLIF(v_rule->>'valid_from','')::TIMESTAMPTZ,
    NULLIF(v_rule->>'valid_until','')::TIMESTAMPTZ,
    TRUE, v_request.requested_by
  ) RETURNING id INTO v_rule_id;
  FOR v_component IN SELECT value FROM jsonb_array_elements(v_components) LOOP
    INSERT INTO public.pricing_rule_components(
      pricing_rule_id, component_id, calculation_order, amount_minor,
      minimum_amount_minor, maximum_amount_minor, is_mandatory, is_active
    ) VALUES (
      v_rule_id, (v_component->>'component_id')::UUID,
      COALESCE((v_component->>'calculation_order')::INTEGER,1),
      (v_component->>'amount_minor')::BIGINT,
      NULLIF(v_component->>'minimum_amount_minor','')::BIGINT,
      NULLIF(v_component->>'maximum_amount_minor','')::BIGINT,
      COALESCE((v_component->>'is_mandatory')::BOOLEAN,TRUE), TRUE
    );
  END LOOP;
  UPDATE public.pricing_rule_change_requests
  SET request_status = 'approved', reviewed_by = p_reviewed_by,
      reviewed_at = NOW(), decision_note = NULLIF(trim(p_decision_note),''),
      approved_rule_id = v_rule_id
  WHERE id = p_request_id;
  RETURN QUERY SELECT p_request_id, 'approved'::TEXT, v_rule_id;
END;
$$;

REVOKE ALL ON FUNCTION public.submit_pricing_rule_change(UUID, JSONB) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.decide_pricing_rule_change(UUID, UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.submit_pricing_rule_change(UUID, JSONB) TO service_role;
GRANT EXECUTE ON FUNCTION public.decide_pricing_rule_change(UUID, UUID, TEXT, TEXT) TO service_role;

     OR (v_rule ? 'country_code' AND COALESCE(v_rule->>'country_code','') !~ '^[A-Z]{2}
    RAISE EXCEPTION 'INVALID_PRICING_RULE_FIELDS';
  END IF;
  BEGIN
    v_category_id := (v_rule->>'category_id')::UUID;
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'INVALID_PRICING_CATEGORY';
  END;
  IF NOT EXISTS (SELECT 1 FROM public.pricing_categories WHERE id = v_category_id AND is_active) THEN
    RAISE EXCEPTION 'PRICING_CATEGORY_UNAVAILABLE';
  END IF;
  IF (SELECT service_type FROM public.pricing_categories WHERE id = v_category_id) = 'physical_surprises' THEN
    IF jsonb_array_length(v_components) <> 8 OR (
      SELECT count(*)
      FROM jsonb_array_elements(v_components) AS proposed(value)
      JOIN public.pricing_components pc ON pc.id = (proposed.value->>'component_id')::UUID
      WHERE pc.component_code IN ('card','printing','packaging','delivery','service','other','tax','discount')
    ) <> 8 THEN
      RAISE EXCEPTION 'PHYSICAL_CARD_PRICING_REQUIRES_ALL_COMPONENTS';
    END IF;
  END IF;
  IF EXISTS (SELECT 1 FROM public.pricing_rules WHERE rule_code = v_rule->>'rule_code') THEN
    RAISE EXCEPTION 'PRICING_RULE_CODE_EXISTS';
  END IF;
  FOR v_component IN SELECT value FROM jsonb_array_elements(v_components) LOOP
    v_count := v_count + 1;
    IF jsonb_typeof(v_component) <> 'object'
       OR (SELECT count(*) FROM jsonb_object_keys(v_component)) > 8
       OR COALESCE(v_component->>'amount_minor','') !~ '^[0-9]{1,13}$'
       OR COALESCE(v_component->>'calculation_order','1') !~ '^[0-9]{1,3}$' THEN
      RAISE EXCEPTION 'INVALID_PRICING_COMPONENT';
    END IF;
    BEGIN
      v_component_id := (v_component->>'component_id')::UUID;
    EXCEPTION WHEN OTHERS THEN
      RAISE EXCEPTION 'INVALID_PRICING_COMPONENT_ID';
    END;
    IF NOT EXISTS (
      SELECT 1 FROM public.pricing_components
      WHERE id = v_component_id AND is_active
        AND calculation_method IN ('fixed','per_unit')
    ) THEN
      RAISE EXCEPTION 'PRICING_COMPONENT_UNAVAILABLE';
    END IF;
    IF (
      SELECT count(DISTINCT item.value->>'component_id')
      FROM jsonb_array_elements(v_components) AS item(value)
    ) <> jsonb_array_length(v_components) THEN
      RAISE EXCEPTION 'DUPLICATE_PRICING_COMPONENT';
    END IF;
  END LOOP;
  v_reference := 'RWP-' || upper(substr(replace(gen_random_uuid()::text,'-',''),1,12));
  INSERT INTO public.pricing_rule_change_requests(request_reference, requested_by, proposed_rule)
  VALUES (v_reference, p_requested_by, p_proposed_rule)
  RETURNING id INTO v_request_id;
  RETURN QUERY SELECT v_request_id, v_reference;
END;
$$;

CREATE OR REPLACE FUNCTION public.decide_pricing_rule_change(
  p_request_id UUID,
  p_reviewed_by UUID,
  p_decision TEXT,
  p_decision_note TEXT DEFAULT NULL
)
RETURNS TABLE(request_id UUID, request_status TEXT, approved_rule_id UUID)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_request public.pricing_rule_change_requests%ROWTYPE;
  v_rule JSONB;
  v_components JSONB;
  v_rule_id UUID;
  v_component JSONB;
BEGIN
  IF p_request_id IS NULL OR p_reviewed_by IS NULL OR p_decision IS NULL OR p_decision NOT IN ('approve','reject') THEN
    RAISE EXCEPTION 'INVALID_PRICING_DECISION';
  END IF;
  IF p_decision_note IS NOT NULL AND length(p_decision_note) > 1000 THEN
    RAISE EXCEPTION 'INVALID_PRICING_DECISION_NOTE';
  END IF;
  SELECT * INTO v_request FROM public.pricing_rule_change_requests
  WHERE id = p_request_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'PRICING_CHANGE_NOT_FOUND'; END IF;
  IF v_request.request_status <> 'pending_approval' THEN
    RAISE EXCEPTION 'PRICING_CHANGE_ALREADY_REVIEWED';
  END IF;
  IF v_request.requested_by = p_reviewed_by THEN
    RAISE EXCEPTION 'PRICING_MAKER_CHECKER_VIOLATION';
  END IF;
  IF p_decision = 'reject' THEN
    UPDATE public.pricing_rule_change_requests
    SET request_status = 'rejected', reviewed_by = p_reviewed_by,
        reviewed_at = NOW(), decision_note = NULLIF(trim(p_decision_note),'')
    WHERE id = p_request_id;
    RETURN QUERY SELECT p_request_id, 'rejected'::TEXT, NULL::UUID;
    RETURN;
  END IF;
  v_rule := v_request.proposed_rule->'rule';
  v_components := v_request.proposed_rule->'components';
  IF EXISTS (SELECT 1 FROM public.pricing_rules WHERE rule_code = v_rule->>'rule_code') THEN
    RAISE EXCEPTION 'PRICING_RULE_CODE_EXISTS';
  END IF;
  INSERT INTO public.pricing_rules(
    rule_code, rule_name, description, category_id, country_code, state_code, city_code,
    currency_code, pricing_method, base_amount_minor, minimum_amount_minor, maximum_amount_minor,
    priority, valid_from, valid_until, is_active, created_by
  ) VALUES (
    v_rule->>'rule_code', v_rule->>'rule_name', NULLIF(v_rule->>'description',''),
    (v_rule->>'category_id')::UUID, NULLIF(v_rule->>'country_code',''),
    NULLIF(v_rule->>'state_code',''), NULLIF(v_rule->>'city_code',''),
    v_rule->>'currency_code', v_rule->>'pricing_method',
    (v_rule->>'base_amount_minor')::BIGINT,
    NULLIF(v_rule->>'minimum_amount_minor','')::BIGINT,
    NULLIF(v_rule->>'maximum_amount_minor','')::BIGINT,
    COALESCE((v_rule->>'priority')::INTEGER,100),
    NULLIF(v_rule->>'valid_from','')::TIMESTAMPTZ,
    NULLIF(v_rule->>'valid_until','')::TIMESTAMPTZ,
    TRUE, v_request.requested_by
  ) RETURNING id INTO v_rule_id;
  FOR v_component IN SELECT value FROM jsonb_array_elements(v_components) LOOP
    INSERT INTO public.pricing_rule_components(
      pricing_rule_id, component_id, calculation_order, amount_minor,
      minimum_amount_minor, maximum_amount_minor, is_mandatory, is_active
    ) VALUES (
      v_rule_id, (v_component->>'component_id')::UUID,
      COALESCE((v_component->>'calculation_order')::INTEGER,1),
      (v_component->>'amount_minor')::BIGINT,
      NULLIF(v_component->>'minimum_amount_minor','')::BIGINT,
      NULLIF(v_component->>'maximum_amount_minor','')::BIGINT,
      COALESCE((v_component->>'is_mandatory')::BOOLEAN,TRUE), TRUE
    );
  END LOOP;
  UPDATE public.pricing_rule_change_requests
  SET request_status = 'approved', reviewed_by = p_reviewed_by,
      reviewed_at = NOW(), decision_note = NULLIF(trim(p_decision_note),''),
      approved_rule_id = v_rule_id
  WHERE id = p_request_id;
  RETURN QUERY SELECT p_request_id, 'approved'::TEXT, v_rule_id;
END;
$$;

REVOKE ALL ON FUNCTION public.submit_pricing_rule_change(UUID, JSONB) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.decide_pricing_rule_change(UUID, UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.submit_pricing_rule_change(UUID, JSONB) TO service_role;
GRANT EXECUTE ON FUNCTION public.decide_pricing_rule_change(UUID, UUID, TEXT, TEXT) TO service_role;
)
     OR length(COALESCE(v_rule->>'state_code','')) > 40
     OR length(COALESCE(v_rule->>'city_code','')) > 60
     OR length(COALESCE(v_rule->>'description','')) > 500 THEN
    RAISE EXCEPTION 'INVALID_PRICING_RULE_FIELDS';
  END IF;
  BEGIN
    v_category_id := (v_rule->>'category_id')::UUID;
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'INVALID_PRICING_CATEGORY';
  END;
  IF NOT EXISTS (SELECT 1 FROM public.pricing_categories WHERE id = v_category_id AND is_active) THEN
    RAISE EXCEPTION 'PRICING_CATEGORY_UNAVAILABLE';
  END IF;
  IF (SELECT service_type FROM public.pricing_categories WHERE id = v_category_id) = 'physical_surprises' THEN
    IF jsonb_array_length(v_components) <> 8 OR (
      SELECT count(*)
      FROM jsonb_array_elements(v_components) AS proposed(value)
      JOIN public.pricing_components pc ON pc.id = (proposed.value->>'component_id')::UUID
      WHERE pc.component_code IN ('card','printing','packaging','delivery','service','other','tax','discount')
    ) <> 8 THEN
      RAISE EXCEPTION 'PHYSICAL_CARD_PRICING_REQUIRES_ALL_COMPONENTS';
    END IF;
  END IF;
  IF EXISTS (SELECT 1 FROM public.pricing_rules WHERE rule_code = v_rule->>'rule_code') THEN
    RAISE EXCEPTION 'PRICING_RULE_CODE_EXISTS';
  END IF;
  FOR v_component IN SELECT value FROM jsonb_array_elements(v_components) LOOP
    v_count := v_count + 1;
    IF jsonb_typeof(v_component) <> 'object'
       OR (SELECT count(*) FROM jsonb_object_keys(v_component)) > 8
       OR COALESCE(v_component->>'amount_minor','') !~ '^[0-9]{1,13}$'
       OR COALESCE(v_component->>'calculation_order','1') !~ '^[0-9]{1,3}$' THEN
      RAISE EXCEPTION 'INVALID_PRICING_COMPONENT';
    END IF;
    BEGIN
      v_component_id := (v_component->>'component_id')::UUID;
    EXCEPTION WHEN OTHERS THEN
      RAISE EXCEPTION 'INVALID_PRICING_COMPONENT_ID';
    END;
    IF NOT EXISTS (
      SELECT 1 FROM public.pricing_components
      WHERE id = v_component_id AND is_active
        AND calculation_method IN ('fixed','per_unit')
    ) THEN
      RAISE EXCEPTION 'PRICING_COMPONENT_UNAVAILABLE';
    END IF;
    IF (
      SELECT count(DISTINCT item.value->>'component_id')
      FROM jsonb_array_elements(v_components) AS item(value)
    ) <> jsonb_array_length(v_components) THEN
      RAISE EXCEPTION 'DUPLICATE_PRICING_COMPONENT';
    END IF;
  END LOOP;
  v_reference := 'RWP-' || upper(substr(replace(gen_random_uuid()::text,'-',''),1,12));
  INSERT INTO public.pricing_rule_change_requests(request_reference, requested_by, proposed_rule)
  VALUES (v_reference, p_requested_by, p_proposed_rule)
  RETURNING id INTO v_request_id;
  RETURN QUERY SELECT v_request_id, v_reference;
END;
$$;

CREATE OR REPLACE FUNCTION public.decide_pricing_rule_change(
  p_request_id UUID,
  p_reviewed_by UUID,
  p_decision TEXT,
  p_decision_note TEXT DEFAULT NULL
)
RETURNS TABLE(request_id UUID, request_status TEXT, approved_rule_id UUID)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_request public.pricing_rule_change_requests%ROWTYPE;
  v_rule JSONB;
  v_components JSONB;
  v_rule_id UUID;
  v_component JSONB;
BEGIN
  IF p_request_id IS NULL OR p_reviewed_by IS NULL OR p_decision IS NULL OR p_decision NOT IN ('approve','reject') THEN
    RAISE EXCEPTION 'INVALID_PRICING_DECISION';
  END IF;
  IF p_decision_note IS NOT NULL AND length(p_decision_note) > 1000 THEN
    RAISE EXCEPTION 'INVALID_PRICING_DECISION_NOTE';
  END IF;
  SELECT * INTO v_request FROM public.pricing_rule_change_requests
  WHERE id = p_request_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'PRICING_CHANGE_NOT_FOUND'; END IF;
  IF v_request.request_status <> 'pending_approval' THEN
    RAISE EXCEPTION 'PRICING_CHANGE_ALREADY_REVIEWED';
  END IF;
  IF v_request.requested_by = p_reviewed_by THEN
    RAISE EXCEPTION 'PRICING_MAKER_CHECKER_VIOLATION';
  END IF;
  IF p_decision = 'reject' THEN
    UPDATE public.pricing_rule_change_requests
    SET request_status = 'rejected', reviewed_by = p_reviewed_by,
        reviewed_at = NOW(), decision_note = NULLIF(trim(p_decision_note),'')
    WHERE id = p_request_id;
    RETURN QUERY SELECT p_request_id, 'rejected'::TEXT, NULL::UUID;
    RETURN;
  END IF;
  v_rule := v_request.proposed_rule->'rule';
  v_components := v_request.proposed_rule->'components';
  IF EXISTS (SELECT 1 FROM public.pricing_rules WHERE rule_code = v_rule->>'rule_code') THEN
    RAISE EXCEPTION 'PRICING_RULE_CODE_EXISTS';
  END IF;
  INSERT INTO public.pricing_rules(
    rule_code, rule_name, description, category_id, country_code, state_code, city_code,
    currency_code, pricing_method, base_amount_minor, minimum_amount_minor, maximum_amount_minor,
    priority, valid_from, valid_until, is_active, created_by
  ) VALUES (
    v_rule->>'rule_code', v_rule->>'rule_name', NULLIF(v_rule->>'description',''),
    (v_rule->>'category_id')::UUID, NULLIF(v_rule->>'country_code',''),
    NULLIF(v_rule->>'state_code',''), NULLIF(v_rule->>'city_code',''),
    v_rule->>'currency_code', v_rule->>'pricing_method',
    (v_rule->>'base_amount_minor')::BIGINT,
    NULLIF(v_rule->>'minimum_amount_minor','')::BIGINT,
    NULLIF(v_rule->>'maximum_amount_minor','')::BIGINT,
    COALESCE((v_rule->>'priority')::INTEGER,100),
    NULLIF(v_rule->>'valid_from','')::TIMESTAMPTZ,
    NULLIF(v_rule->>'valid_until','')::TIMESTAMPTZ,
    TRUE, v_request.requested_by
  ) RETURNING id INTO v_rule_id;
  FOR v_component IN SELECT value FROM jsonb_array_elements(v_components) LOOP
    INSERT INTO public.pricing_rule_components(
      pricing_rule_id, component_id, calculation_order, amount_minor,
      minimum_amount_minor, maximum_amount_minor, is_mandatory, is_active
    ) VALUES (
      v_rule_id, (v_component->>'component_id')::UUID,
      COALESCE((v_component->>'calculation_order')::INTEGER,1),
      (v_component->>'amount_minor')::BIGINT,
      NULLIF(v_component->>'minimum_amount_minor','')::BIGINT,
      NULLIF(v_component->>'maximum_amount_minor','')::BIGINT,
      COALESCE((v_component->>'is_mandatory')::BOOLEAN,TRUE), TRUE
    );
  END LOOP;
  UPDATE public.pricing_rule_change_requests
  SET request_status = 'approved', reviewed_by = p_reviewed_by,
      reviewed_at = NOW(), decision_note = NULLIF(trim(p_decision_note),''),
      approved_rule_id = v_rule_id
  WHERE id = p_request_id;
  RETURN QUERY SELECT p_request_id, 'approved'::TEXT, v_rule_id;
END;
$$;

REVOKE ALL ON FUNCTION public.submit_pricing_rule_change(UUID, JSONB) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.decide_pricing_rule_change(UUID, UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.submit_pricing_rule_change(UUID, JSONB) TO service_role;
GRANT EXECUTE ON FUNCTION public.decide_pricing_rule_change(UUID, UUID, TEXT, TEXT) TO service_role;

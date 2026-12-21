-- Rewario maker-checker revisions for existing pricing rules.
CREATE TABLE IF NOT EXISTS public.pricing_rule_revision_requests (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
 request_reference TEXT NOT NULL UNIQUE,
 pricing_rule_id UUID NOT NULL REFERENCES public.pricing_rules(id) ON DELETE RESTRICT,
 requested_by UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
 reviewed_by UUID REFERENCES public.profiles(id) ON DELETE RESTRICT,
 request_status TEXT NOT NULL DEFAULT 'pending_approval'
   CHECK(request_status IN ('pending_approval','approved','rejected','cancelled')),
 proposed_rule JSONB NOT NULL CHECK(jsonb_typeof(proposed_rule)='object'),
 decision_note TEXT,
 resulting_version INTEGER,
 created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
 reviewed_at TIMESTAMPTZ,
 CONSTRAINT pricing_rule_revision_review_pair CHECK(
  (reviewed_by IS NULL AND reviewed_at IS NULL AND request_status='pending_approval')
  OR (reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL AND request_status IN ('approved','rejected','cancelled'))
 ),
 CONSTRAINT pricing_rule_revision_separation CHECK(reviewed_by IS NULL OR reviewed_by<>requested_by)
);
ALTER TABLE public.pricing_rule_versions ALTER COLUMN change_request_id DROP NOT NULL;
ALTER TABLE public.pricing_rule_versions ADD COLUMN IF NOT EXISTS revision_request_id UUID REFERENCES public.pricing_rule_revision_requests(id) ON DELETE RESTRICT;
ALTER TABLE public.pricing_rule_versions ADD CONSTRAINT pricing_rule_versions_request_source_check CHECK ((change_request_id IS NOT NULL AND revision_request_id IS NULL) OR (change_request_id IS NULL AND revision_request_id IS NOT NULL));
CREATE UNIQUE INDEX IF NOT EXISTS idx_pricing_rule_versions_revision_request ON public.pricing_rule_versions(revision_request_id) WHERE revision_request_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_pricing_rule_revision_queue
 ON public.pricing_rule_revision_requests(request_status,created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_pricing_rule_one_pending_revision
 ON public.pricing_rule_revision_requests(pricing_rule_id)
 WHERE request_status='pending_approval';
ALTER TABLE public.pricing_rule_revision_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.pricing_rule_revision_requests FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE ON public.pricing_rule_revision_requests TO service_role;

CREATE OR REPLACE FUNCTION public.submit_pricing_rule_revision(
 p_requested_by UUID,p_pricing_rule_id UUID,p_proposed_rule JSONB
)
RETURNS TABLE(request_id UUID,request_reference TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp
AS $$
DECLARE
 v_current public.pricing_rules%ROWTYPE;
 v_rule JSONB;
 v_components JSONB;
 v_component JSONB;
 v_component_id UUID;
 v_reference TEXT;
 v_request UUID;
BEGIN
 IF p_requested_by IS NULL OR p_pricing_rule_id IS NULL OR p_proposed_rule IS NULL
    OR jsonb_typeof(p_proposed_rule)<>'object'
    OR (SELECT count(*) FROM jsonb_object_keys(p_proposed_rule))<>2
    OR NOT(p_proposed_rule?'rule') OR NOT(p_proposed_rule?'components') THEN
  RAISE EXCEPTION 'INVALID_PRICING_REVISION';
 END IF;
 v_rule:=p_proposed_rule->'rule'; v_components:=p_proposed_rule->'components';
 IF jsonb_typeof(v_rule)<>'object' OR jsonb_typeof(v_components)<>'array'
    OR jsonb_array_length(v_components)<1 OR jsonb_array_length(v_components)>30 THEN
  RAISE EXCEPTION 'INVALID_PRICING_REVISION_SHAPE';
 END IF;
 SELECT * INTO v_current FROM public.pricing_rules WHERE id=p_pricing_rule_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'PRICING_RULE_NOT_FOUND'; END IF;
 IF COALESCE(v_rule->>'rule_code','')<>v_current.rule_code THEN
  RAISE EXCEPTION 'PRICING_RULE_CODE_IMMUTABLE';
 END IF;
 IF length(COALESCE(v_rule->>'rule_name','')) NOT BETWEEN 2 AND 120
    OR COALESCE(v_rule->>'currency_code','') !~ '^[A-Z]{3}$'
    OR COALESCE(v_rule->>'pricing_method','') NOT IN ('fixed','per_unit')
    OR COALESCE(v_rule->>'base_amount_minor','') !~ '^[0-9]{1,13}$'
    OR COALESCE(v_rule->>'priority','100') !~ '^[0-9]{1,4}$'
    OR length(COALESCE(v_rule->>'description',''))>500
    OR (v_rule?'country_code' AND COALESCE(v_rule->>'country_code','') !~ '^[A-Z]{2}$')
    OR length(COALESCE(v_rule->>'state_code',''))>40
    OR length(COALESCE(v_rule->>'city_code',''))>60 THEN
  RAISE EXCEPTION 'INVALID_PRICING_RULE_FIELDS';
 END IF;
 IF NOT EXISTS(SELECT 1 FROM public.pricing_categories WHERE id=(v_rule->>'category_id')::UUID AND is_active) THEN
  RAISE EXCEPTION 'PRICING_CATEGORY_UNAVAILABLE';
 END IF;
 FOR v_component IN SELECT value FROM jsonb_array_elements(v_components) LOOP
  IF jsonb_typeof(v_component)<>'object'
     OR COALESCE(v_component->>'amount_minor','') !~ '^[0-9]{1,13}$'
     OR COALESCE(v_component->>'calculation_order','1') !~ '^[0-9]{1,3}$' THEN
   RAISE EXCEPTION 'INVALID_PRICING_COMPONENT';
  END IF;
  BEGIN v_component_id:=(v_component->>'component_id')::UUID;
  EXCEPTION WHEN OTHERS THEN RAISE EXCEPTION 'INVALID_PRICING_COMPONENT_ID'; END;
  IF NOT EXISTS(SELECT 1 FROM public.pricing_components WHERE id=v_component_id AND is_active AND calculation_method IN ('fixed','per_unit')) THEN
   RAISE EXCEPTION 'PRICING_COMPONENT_UNAVAILABLE';
  END IF;
 END LOOP;
 IF (SELECT count(DISTINCT value->>'component_id') FROM jsonb_array_elements(v_components))<>jsonb_array_length(v_components) THEN
  RAISE EXCEPTION 'DUPLICATE_PRICING_COMPONENT';
 END IF;
 IF (SELECT service_type FROM public.pricing_categories WHERE id=(v_rule->>'category_id')::UUID)='physical_surprises' THEN
  IF v_rule->>'currency_code'<>'NGN' OR COALESCE(v_rule->>'base_amount_minor','0')<>'0'
     OR jsonb_array_length(v_components)<>8
     OR (SELECT count(*) FROM jsonb_array_elements(v_components) proposed(value)
         JOIN public.pricing_components pc ON pc.id=(proposed.value->>'component_id')::UUID
         WHERE pc.component_code IN ('card','printing','packaging','delivery','service','other','tax','discount'))<>8 THEN
   RAISE EXCEPTION 'PHYSICAL_CARD_PRICING_REQUIRES_ALL_COMPONENTS';
  END IF;
 END IF;
 v_reference:='RWP-'||upper(substr(replace(gen_random_uuid()::text,'-',''),1,12));
 INSERT INTO public.pricing_rule_revision_requests(request_reference,pricing_rule_id,requested_by,proposed_rule)
 VALUES(v_reference,p_pricing_rule_id,p_requested_by,p_proposed_rule) RETURNING id INTO v_request;
 RETURN QUERY SELECT v_request,v_reference;
END $$;

CREATE OR REPLACE FUNCTION public.decide_pricing_rule_revision(
 p_request_id UUID,p_reviewed_by UUID,p_decision TEXT,p_decision_note TEXT DEFAULT NULL
)
RETURNS TABLE(request_id UUID,request_status TEXT,pricing_rule_id UUID,resulting_version INTEGER)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp
AS $$
DECLARE
 v_req public.pricing_rule_revision_requests%ROWTYPE;
 v_rule public.pricing_rules%ROWTYPE;
 v_data JSONB;
 v_components JSONB;
 v_component JSONB;
 v_version INTEGER;
 v_snapshot JSONB;
BEGIN
 IF p_request_id IS NULL OR p_reviewed_by IS NULL OR p_decision IS NULL OR p_decision NOT IN('approve','reject') THEN
  RAISE EXCEPTION 'INVALID_PRICING_REVISION_DECISION';
 END IF;
 IF p_decision_note IS NOT NULL AND length(p_decision_note)>1000 THEN RAISE EXCEPTION 'INVALID_PRICING_DECISION_NOTE'; END IF;
 SELECT * INTO v_req FROM public.pricing_rule_revision_requests WHERE id=p_request_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'PRICING_REVISION_NOT_FOUND'; END IF;
 IF v_req.request_status<>'pending_approval' THEN RAISE EXCEPTION 'PRICING_REVISION_ALREADY_REVIEWED'; END IF;
 IF v_req.requested_by=p_reviewed_by THEN RAISE EXCEPTION 'PRICING_MAKER_CHECKER_VIOLATION'; END IF;
 IF p_decision='reject' THEN
  UPDATE public.pricing_rule_revision_requests SET request_status='rejected',reviewed_by=p_reviewed_by,
   reviewed_at=NOW(),decision_note=NULLIF(trim(p_decision_note),'') WHERE id=p_request_id;
  RETURN QUERY SELECT p_request_id,'rejected'::TEXT,v_req.pricing_rule_id,NULL::INTEGER; RETURN;
 END IF;
 SELECT * INTO v_rule FROM public.pricing_rules WHERE id=v_req.pricing_rule_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'PRICING_RULE_NOT_FOUND'; END IF;
 v_data:=v_req.proposed_rule->'rule'; v_components:=v_req.proposed_rule->'components';
 IF NOT EXISTS(SELECT 1 FROM public.pricing_categories WHERE id=(v_data->>'category_id')::UUID AND is_active) THEN
  RAISE EXCEPTION 'PRICING_CATEGORY_UNAVAILABLE_AT_APPROVAL';
 END IF;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(v_components) proposed(value)
   LEFT JOIN public.pricing_components pc ON pc.id=(proposed.value->>'component_id')::UUID
   WHERE pc.id IS NULL OR NOT pc.is_active OR pc.calculation_method NOT IN('fixed','per_unit')) THEN
  RAISE EXCEPTION 'PRICING_COMPONENT_UNAVAILABLE_AT_APPROVAL';
 END IF;
 UPDATE public.pricing_rules SET
  rule_name=v_data->>'rule_name',description=NULLIF(v_data->>'description',''),
  category_id=(v_data->>'category_id')::UUID,country_code=NULLIF(v_data->>'country_code',''),
  state_code=NULLIF(v_data->>'state_code',''),city_code=NULLIF(v_data->>'city_code',''),
  currency_code=v_data->>'currency_code',pricing_method=v_data->>'pricing_method',
  base_amount_minor=(v_data->>'base_amount_minor')::BIGINT,
  minimum_amount_minor=NULLIF(v_data->>'minimum_amount_minor','')::BIGINT,
  maximum_amount_minor=NULLIF(v_data->>'maximum_amount_minor','')::BIGINT,
  priority=COALESCE((v_data->>'priority')::INTEGER,100),
  valid_from=NULLIF(v_data->>'valid_from','')::TIMESTAMPTZ,
  valid_until=NULLIF(v_data->>'valid_until','')::TIMESTAMPTZ,
  is_active=COALESCE((v_data->>'is_active')::BOOLEAN,v_rule.is_active),
  updated_at=NOW()
 WHERE id=v_rule.id;
 DELETE FROM public.pricing_rule_components WHERE pricing_rule_id=v_rule.id;
 FOR v_component IN SELECT value FROM jsonb_array_elements(v_components) LOOP
  INSERT INTO public.pricing_rule_components(pricing_rule_id,component_id,calculation_order,amount_minor,
   minimum_amount_minor,maximum_amount_minor,is_mandatory,is_active)
  VALUES(v_rule.id,(v_component->>'component_id')::UUID,COALESCE((v_component->>'calculation_order')::INTEGER,1),
   (v_component->>'amount_minor')::BIGINT,NULLIF(v_component->>'minimum_amount_minor','')::BIGINT,
   NULLIF(v_component->>'maximum_amount_minor','')::BIGINT,
   COALESCE((v_component->>'is_mandatory')::BOOLEAN,TRUE),TRUE);
 END LOOP;
 SELECT COALESCE(MAX(version_number),0)+1 INTO v_version FROM public.pricing_rule_versions WHERE pricing_rule_id=v_rule.id;
 SELECT jsonb_build_object('rule',to_jsonb(pr),'components',COALESCE((
   SELECT jsonb_agg(jsonb_build_object('rule_component',to_jsonb(prc),'component',to_jsonb(pc))
    ORDER BY prc.calculation_order,pc.component_code)
   FROM public.pricing_rule_components prc JOIN public.pricing_components pc ON pc.id=prc.component_id
   WHERE prc.pricing_rule_id=pr.id),'[]'::JSONB))
 INTO v_snapshot FROM public.pricing_rules pr WHERE pr.id=v_rule.id;
 INSERT INTO public.pricing_rule_versions(pricing_rule_id,version_number,change_request_id,revision_request_id,change_action,
  rule_snapshot,components_snapshot,recorded_by,approved_by)
 VALUES(v_rule.id,v_version,NULL,p_request_id,'updated',v_snapshot->'rule',v_snapshot->'components',
  v_req.requested_by,p_reviewed_by);
 UPDATE public.pricing_rule_revision_requests SET request_status='approved',reviewed_by=p_reviewed_by,
  reviewed_at=NOW(),decision_note=NULLIF(trim(p_decision_note),''),resulting_version=v_version WHERE id=p_request_id;
 RETURN QUERY SELECT p_request_id,'approved'::TEXT,v_rule.id,v_version;
END $$;
REVOKE ALL ON FUNCTION public.submit_pricing_rule_revision(UUID,UUID,JSONB) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.decide_pricing_rule_revision(UUID,UUID,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.submit_pricing_rule_revision(UUID,UUID,JSONB) TO service_role;
GRANT EXECUTE ON FUNCTION public.decide_pricing_rule_revision(UUID,UUID,TEXT,TEXT) TO service_role;

-- Stage 9.5.135: supplier verification maker-checker decisions.
BEGIN;

INSERT INTO public.permissions(permission_key, description)
VALUES
  ('propose_supplier_verification_decisions','Propose final supplier verification decisions for independent approval.'),
  ('approve_supplier_verification_decisions','Independently approve or return supplier verification decision proposals.')
ON CONFLICT (permission_key) DO NOTHING;

-- Super Admin retains the initial ability to perform either step. Delegation
-- to separate authorised operators is supported by the permission system.
INSERT INTO public.role_permissions(role_key, permission_key)
VALUES
  ('super_admin','propose_supplier_verification_decisions'),
  ('super_admin','approve_supplier_verification_decisions')
ON CONFLICT (role_key, permission_key) DO NOTHING;

CREATE TABLE public.supplier_verification_decision_proposals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  proposal_reference TEXT NOT NULL UNIQUE,
  idempotency_key UUID NOT NULL UNIQUE,
  payload_hash TEXT NOT NULL CHECK (payload_hash ~ '^[a-f0-9]{64}$'),
  verification_case_id UUID NOT NULL REFERENCES public.supplier_verification_cases(id) ON DELETE RESTRICT,
  proposed_outcome TEXT NOT NULL CHECK (proposed_outcome IN ('verified','rejected')),
  reason_code TEXT NOT NULL CHECK (reason_code IN (
    'identity_confirmed','documents_satisfactory','legal_identity_mismatch',
    'invalid_documents','business_ineligible','duplicate_supplier','risk_concern',
    'unable_to_verify','other'
  )),
  decision_summary TEXT NOT NULL CHECK (length(trim(decision_summary)) BETWEEN 20 AND 2000),
  proposal_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (proposal_status IN ('pending','approved','returned','withdrawn')),
  proposed_by_admin_user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  proposed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  reviewed_by_admin_user_id UUID REFERENCES auth.users(id) ON DELETE RESTRICT,
  reviewed_at TIMESTAMPTZ,
  reviewer_note TEXT CHECK (reviewer_note IS NULL OR length(reviewer_note) <= 1000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT supplier_verification_proposal_review_pair CHECK (
    (proposal_status='pending' AND reviewed_by_admin_user_id IS NULL AND reviewed_at IS NULL)
    OR (proposal_status<>'pending' AND reviewed_by_admin_user_id IS NOT NULL AND reviewed_at IS NOT NULL)
  )
);

CREATE UNIQUE INDEX supplier_one_pending_verification_decision_per_case_idx
  ON public.supplier_verification_decision_proposals(verification_case_id)
  WHERE proposal_status='pending';
CREATE INDEX supplier_verification_decision_case_idx
  ON public.supplier_verification_decision_proposals(verification_case_id, proposed_at DESC);

ALTER TABLE public.supplier_verification_decision_proposals ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.supplier_verification_decision_proposals FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.supplier_verification_decision_proposals TO service_role;

CREATE OR REPLACE FUNCTION public.create_supplier_verification_decision_proposal(
  p_admin_user_id UUID,
  p_admin_role_snapshot TEXT,
  p_idempotency_key UUID,
  p_payload_hash TEXT,
  p_verification_case_id UUID,
  p_proposed_outcome TEXT,
  p_reason_code TEXT,
  p_decision_summary TEXT,
  p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(proposal_id UUID, proposal_reference TEXT, proposal_status TEXT, created BOOLEAN)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE
  v_case public.supplier_verification_cases%ROWTYPE;
  v_supplier public.suppliers%ROWTYPE;
  v_proposal public.supplier_verification_decision_proposals%ROWTYPE;
  v_existing_case UUID;
  v_submitted INTEGER;
  v_accepted INTEGER;
  v_inserted INTEGER := 0;
BEGIN
  IF p_admin_user_id IS NULL OR p_admin_role_snapshot IS NULL OR length(trim(p_admin_role_snapshot))=0
     OR p_idempotency_key IS NULL OR p_payload_hash IS NULL OR p_payload_hash !~ '^[a-f0-9]{64}$'
     OR p_verification_case_id IS NULL OR p_proposed_outcome NOT IN ('verified','rejected')
     OR p_reason_code NOT IN ('identity_confirmed','documents_satisfactory','legal_identity_mismatch',
       'invalid_documents','business_ineligible','duplicate_supplier','risk_concern','unable_to_verify','other')
     OR p_decision_summary IS NULL OR length(trim(p_decision_summary)) NOT BETWEEN 20 AND 2000 THEN
    RAISE EXCEPTION 'Invalid supplier verification decision proposal.' USING ERRCODE='22023';
  END IF;

  SELECT verification_case_id INTO v_existing_case
  FROM public.supplier_verification_decision_proposals WHERE idempotency_key=p_idempotency_key;
  IF FOUND THEN
    SELECT * INTO v_case FROM public.supplier_verification_cases WHERE id=v_existing_case FOR UPDATE;
    SELECT * INTO v_proposal FROM public.supplier_verification_decision_proposals
      WHERE idempotency_key=p_idempotency_key FOR UPDATE;
    IF v_proposal.proposed_by_admin_user_id<>p_admin_user_id OR v_proposal.payload_hash<>p_payload_hash
       OR v_proposal.verification_case_id<>p_verification_case_id THEN
      RAISE EXCEPTION 'Supplier decision idempotency key was used for another request.' USING ERRCODE='22023';
    END IF;
    RETURN QUERY SELECT v_proposal.id,v_proposal.proposal_reference,v_proposal.proposal_status,FALSE;
    RETURN;
  END IF;

  SELECT * INTO v_case FROM public.supplier_verification_cases
    WHERE id=p_verification_case_id FOR UPDATE;
  IF NOT FOUND OR v_case.case_status<>'under_review' THEN
    RAISE EXCEPTION 'Supplier verification case is not ready for a final decision.' USING ERRCODE='22023';
  END IF;
  SELECT * INTO v_supplier FROM public.suppliers WHERE id=v_case.supplier_id FOR UPDATE;
  IF NOT FOUND OR v_supplier.supplier_status<>'pending'
     OR v_supplier.agreement_status<>'not_signed'
     OR v_supplier.verification_status NOT IN ('pending','under_review') THEN
    RAISE EXCEPTION 'Supplier state is not eligible for verification decision.' USING ERRCODE='22023';
  END IF;

  SELECT count(*) FILTER (WHERE evidence.evidence_status='submitted'),
         count(*) FILTER (WHERE evidence.evidence_status='accepted')
    INTO v_submitted,v_accepted
  FROM public.supplier_verification_evidence AS evidence
  WHERE evidence.verification_case_id=v_case.id;
  IF v_submitted>0 THEN
    RAISE EXCEPTION 'All submitted supplier evidence must be reviewed first.' USING ERRCODE='22023';
  END IF;
  IF p_proposed_outcome='verified' AND v_accepted<1 THEN
    RAISE EXCEPTION 'Supplier verification approval requires at least one accepted evidence item.' USING ERRCODE='22023';
  END IF;
  IF p_proposed_outcome='verified' AND p_reason_code NOT IN ('identity_confirmed','documents_satisfactory','other') THEN
    RAISE EXCEPTION 'Invalid reason code for supplier verification approval.' USING ERRCODE='22023';
  END IF;
  IF p_proposed_outcome='rejected' AND p_reason_code IN ('identity_confirmed','documents_satisfactory') THEN
    RAISE EXCEPTION 'Invalid reason code for supplier verification rejection.' USING ERRCODE='22023';
  END IF;

  INSERT INTO public.supplier_verification_decision_proposals(
    proposal_reference,idempotency_key,payload_hash,verification_case_id,
    proposed_outcome,reason_code,decision_summary,proposed_by_admin_user_id
  ) VALUES (
    'SVD-'||upper(substr(replace(gen_random_uuid()::text,'-',''),1,12)),
    p_idempotency_key,p_payload_hash,p_verification_case_id,
    p_proposed_outcome,p_reason_code,trim(p_decision_summary),p_admin_user_id
  ) ON CONFLICT (idempotency_key) DO NOTHING;
  GET DIAGNOSTICS v_inserted=ROW_COUNT;
  SELECT * INTO v_proposal FROM public.supplier_verification_decision_proposals
    WHERE idempotency_key=p_idempotency_key FOR UPDATE;
  IF NOT FOUND OR v_proposal.proposed_by_admin_user_id<>p_admin_user_id
     OR v_proposal.payload_hash<>p_payload_hash
     OR v_proposal.verification_case_id<>p_verification_case_id THEN
    RAISE EXCEPTION 'Supplier decision idempotency key was used for another request.' USING ERRCODE='22023';
  END IF;

  IF v_inserted=1 THEN
    PERFORM public.record_admin_activity(
      p_admin_user_id,p_admin_role_snapshot,jsonb_build_object('scope_type','global','scope_id','*'),
      'create','supplier_governance','supplier_verification_decision_proposal',v_proposal.id::text,
      TRUE,NULL,'Proposed a final supplier verification decision for independent review.',NULL,
      jsonb_build_object('verification_case_id',v_case.id,'supplier_id',v_supplier.id,
        'proposed_outcome',v_proposal.proposed_outcome,'reason_code',v_proposal.reason_code),
      p_request_id,NULL,jsonb_build_object('proposal_reference',v_proposal.proposal_reference)
    );
  END IF;
  RETURN QUERY SELECT v_proposal.id,v_proposal.proposal_reference,v_proposal.proposal_status,v_inserted=1;
END;
$$;

CREATE OR REPLACE FUNCTION public.review_supplier_verification_decision_proposal(
  p_reviewer_admin_user_id UUID,
  p_admin_role_snapshot TEXT,
  p_proposal_id UUID,
  p_review_action TEXT,
  p_reviewer_note TEXT DEFAULT NULL,
  p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(proposal_id UUID,proposal_status TEXT,verification_case_id UUID,
  case_status TEXT,verification_status TEXT,supplier_status TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE
  v_case_id UUID;
  v_case public.supplier_verification_cases%ROWTYPE;
  v_supplier public.suppliers%ROWTYPE;
  v_proposal public.supplier_verification_decision_proposals%ROWTYPE;
  v_submitted INTEGER;
  v_accepted INTEGER;
  v_case_status TEXT;
  v_verification_status TEXT;
BEGIN
  IF p_reviewer_admin_user_id IS NULL OR p_proposal_id IS NULL
     OR p_admin_role_snapshot IS NULL OR length(trim(p_admin_role_snapshot))=0
     OR p_review_action NOT IN ('approve','return')
     OR (p_reviewer_note IS NOT NULL AND length(p_reviewer_note)>1000)
     OR (p_review_action='return' AND length(trim(coalesce(p_reviewer_note,'')))<10) THEN
    RAISE EXCEPTION 'Invalid supplier verification proposal review request.' USING ERRCODE='22023';
  END IF;

  SELECT proposal.verification_case_id INTO v_case_id FROM public.supplier_verification_decision_proposals AS proposal
    WHERE proposal.id=p_proposal_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Supplier decision proposal not found.' USING ERRCODE='22023'; END IF;
  SELECT * INTO v_case FROM public.supplier_verification_cases WHERE id=v_case_id FOR UPDATE;
  SELECT * INTO v_proposal FROM public.supplier_verification_decision_proposals
    WHERE id=p_proposal_id FOR UPDATE;
  IF NOT FOUND OR v_proposal.proposal_status<>'pending' THEN
    RAISE EXCEPTION 'Supplier verification proposal is no longer pending.' USING ERRCODE='22023';
  END IF;
  IF v_proposal.proposed_by_admin_user_id=p_reviewer_admin_user_id
     OR v_case.opened_by=p_reviewer_admin_user_id THEN
    RAISE EXCEPTION 'The proposal maker or case opener cannot approve the supplier decision.' USING ERRCODE='42501';
  END IF;
  IF v_case.case_status<>'under_review' THEN
    RAISE EXCEPTION 'Supplier verification case is no longer eligible for decision review.' USING ERRCODE='22023';
  END IF;

  SELECT * INTO v_supplier FROM public.suppliers WHERE id=v_case.supplier_id FOR UPDATE;
  IF NOT FOUND OR v_supplier.supplier_status<>'pending'
     OR v_supplier.agreement_status<>'not_signed'
     OR v_supplier.verification_status NOT IN ('pending','under_review') THEN
    RAISE EXCEPTION 'Supplier state changed and cannot receive this verification decision.' USING ERRCODE='22023';
  END IF;

  IF p_review_action='return' THEN
    UPDATE public.supplier_verification_decision_proposals
      SET proposal_status='returned',reviewed_by_admin_user_id=p_reviewer_admin_user_id,
          reviewed_at=now(),reviewer_note=trim(p_reviewer_note)
      WHERE id=v_proposal.id RETURNING * INTO v_proposal;
    PERFORM public.record_admin_activity(
      p_reviewer_admin_user_id,p_admin_role_snapshot,jsonb_build_object('scope_type','global','scope_id','*'),
      'update','supplier_governance','supplier_verification_decision_proposal',v_proposal.id::text,
      TRUE,NULL,'Returned a supplier verification proposal for further review.',
      jsonb_build_object('proposal_status','pending'),jsonb_build_object('proposal_status','returned'),
      p_request_id,NULL,jsonb_build_object('verification_case_id',v_case.id)
    );
    RETURN QUERY SELECT v_proposal.id,v_proposal.proposal_status,v_case.id,v_case.case_status,
      v_supplier.verification_status,v_supplier.supplier_status;
    RETURN;
  END IF;

  SELECT count(*) FILTER (WHERE evidence.evidence_status='submitted'),
         count(*) FILTER (WHERE evidence.evidence_status='accepted')
    INTO v_submitted,v_accepted
  FROM public.supplier_verification_evidence AS evidence
  WHERE evidence.verification_case_id=v_case.id;
  IF v_submitted>0 THEN RAISE EXCEPTION 'Supplier evidence changed; review all submitted items first.' USING ERRCODE='22023'; END IF;
  IF v_proposal.proposed_outcome='verified' AND v_accepted<1 THEN
    RAISE EXCEPTION 'Supplier verification approval no longer meets evidence requirements.' USING ERRCODE='22023';
  END IF;

  v_case_status := CASE WHEN v_proposal.proposed_outcome='verified' THEN 'verified' ELSE 'rejected' END;
  v_verification_status := v_case_status;

  UPDATE public.supplier_verification_decision_proposals
    SET proposal_status='approved',reviewed_by_admin_user_id=p_reviewer_admin_user_id,
        reviewed_at=now(),reviewer_note=NULLIF(trim(p_reviewer_note),'')
    WHERE id=v_proposal.id RETURNING * INTO v_proposal;
  UPDATE public.supplier_verification_cases
    SET case_status=v_case_status,decided_by=p_reviewer_admin_user_id,decided_at=now(),
        decision_reason=v_proposal.reason_code,private_review_notes=v_proposal.decision_summary,updated_at=now()
    WHERE id=v_case.id RETURNING * INTO v_case;
  UPDATE public.suppliers
    SET verification_status=v_verification_status,supplier_status='pending',updated_at=now()
    WHERE id=v_supplier.id RETURNING * INTO v_supplier;

  INSERT INTO public.supplier_activity_events(
    supplier_id,actor_user_id,event_type,target_type,target_id,details
  ) VALUES (
    v_supplier.id,p_reviewer_admin_user_id,'verification_decided','verification_case',v_case.id,
    jsonb_build_object('proposal_reference',v_proposal.proposal_reference,
      'outcome',v_proposal.proposed_outcome,'reason_code',v_proposal.reason_code)
  );
  PERFORM public.record_admin_activity(
    p_reviewer_admin_user_id,p_admin_role_snapshot,jsonb_build_object('scope_type','global','scope_id','*'),
    'approve','supplier_governance','supplier_verification_decision_proposal',v_proposal.id::text,
    TRUE,NULL,'Independently approved a final supplier verification decision.',
    jsonb_build_object('case_status','under_review','verification_status','under_review','supplier_status','pending'),
    jsonb_build_object('case_status',v_case.case_status,'verification_status',v_supplier.verification_status,
      'supplier_status',v_supplier.supplier_status,'agreement_status',v_supplier.agreement_status),
    p_request_id,NULL,jsonb_build_object('verification_case_id',v_case.id,
      'proposal_reference',v_proposal.proposal_reference,'proposed_outcome',v_proposal.proposed_outcome)
  );
  RETURN QUERY SELECT v_proposal.id,v_proposal.proposal_status,v_case.id,v_case.case_status,
    v_supplier.verification_status,v_supplier.supplier_status;
END;
$$;

REVOKE ALL ON FUNCTION public.create_supplier_verification_decision_proposal(UUID,TEXT,UUID,TEXT,UUID,TEXT,TEXT,TEXT,TEXT)
  FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.review_supplier_verification_decision_proposal(UUID,TEXT,UUID,TEXT,TEXT,TEXT)
  FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.create_supplier_verification_decision_proposal(UUID,TEXT,UUID,TEXT,UUID,TEXT,TEXT,TEXT,TEXT)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.review_supplier_verification_decision_proposal(UUID,TEXT,UUID,TEXT,TEXT,TEXT)
  TO service_role;

COMMENT ON TABLE public.supplier_verification_decision_proposals IS
'Private supplier verification maker-checker proposals. Supplier verification changes only after independent checker approval; agreement signing and supplier activation remain separate.';
COMMIT;

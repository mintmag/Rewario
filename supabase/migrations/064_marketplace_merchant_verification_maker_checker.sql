-- Stage 9.5.126: maker-checker merchant verification decisions.
BEGIN;

INSERT INTO public.permissions(permission_key, description)
VALUES
  ('propose_marketplace_verification_decisions',
   'Propose final merchant verification decisions for independent approval.'),
  ('approve_marketplace_verification_decisions',
   'Independently approve or return merchant verification decision proposals.')
ON CONFLICT (permission_key) DO NOTHING;

INSERT INTO public.role_permissions(role_key, permission_key)
VALUES ('marketplace_manager', 'propose_marketplace_verification_decisions')
ON CONFLICT (role_key, permission_key) DO NOTHING;

INSERT INTO public.role_permissions(role_key, permission_key)
VALUES
  ('super_admin', 'propose_marketplace_verification_decisions'),
  ('super_admin', 'approve_marketplace_verification_decisions')
ON CONFLICT (role_key, permission_key) DO NOTHING;

-- Approval is deliberately not assigned to marketplace_manager by default.
-- Super Admin can delegate this permission to a separate checker.

CREATE TABLE IF NOT EXISTS public.marketplace_merchant_verification_decision_proposals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  proposal_reference TEXT NOT NULL UNIQUE,
  idempotency_key UUID NOT NULL UNIQUE,
  payload_hash TEXT NOT NULL CHECK (payload_hash ~ '^[a-f0-9]{64}$'),
  verification_case_id UUID NOT NULL
    REFERENCES public.marketplace_merchant_verification_cases(id) ON DELETE RESTRICT,
  proposed_outcome TEXT NOT NULL CHECK (proposed_outcome IN ('verified','rejected')),
  reason_code TEXT NOT NULL CHECK (reason_code IN (
    'identity_confirmed','documents_satisfactory','legal_identity_mismatch',
    'invalid_documents','business_ineligible','duplicate_merchant',
    'risk_concern','unable_to_verify','other'
  )),
  decision_summary TEXT NOT NULL CHECK (length(trim(decision_summary)) BETWEEN 20 AND 2000),
  proposal_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (proposal_status IN ('pending','approved','returned','withdrawn')),
  proposed_by_admin_user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  proposed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  reviewed_by_admin_user_id UUID REFERENCES auth.users(id) ON DELETE RESTRICT,
  reviewed_at TIMESTAMPTZ,
  reviewer_note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT merchant_verification_proposal_review_pair CHECK (
    (proposal_status = 'pending' AND reviewed_by_admin_user_id IS NULL AND reviewed_at IS NULL)
    OR
    (proposal_status <> 'pending' AND reviewed_by_admin_user_id IS NOT NULL AND reviewed_at IS NOT NULL)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS marketplace_merchant_one_pending_decision_per_case_idx
  ON public.marketplace_merchant_verification_decision_proposals(verification_case_id)
  WHERE proposal_status = 'pending';
CREATE INDEX IF NOT EXISTS marketplace_merchant_decision_proposals_case_idx
  ON public.marketplace_merchant_verification_decision_proposals(verification_case_id, proposed_at DESC);

ALTER TABLE public.marketplace_merchant_verification_decision_proposals ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.marketplace_merchant_verification_decision_proposals
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.marketplace_merchant_verification_decision_proposals TO service_role;

CREATE OR REPLACE FUNCTION public.create_marketplace_merchant_verification_decision_proposal(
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
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_case public.marketplace_merchant_verification_cases%ROWTYPE;
  v_case_id UUID;
  v_merchant public.marketplace_merchants%ROWTYPE;
  v_proposal public.marketplace_merchant_verification_decision_proposals%ROWTYPE;
  v_inserted INTEGER := 0;
  v_submitted_count INTEGER := 0;
  v_accepted_count INTEGER := 0;
BEGIN
  IF p_admin_user_id IS NULL OR p_admin_role_snapshot IS NULL
     OR length(trim(p_admin_role_snapshot)) = 0
     OR p_idempotency_key IS NULL
     OR p_payload_hash IS NULL OR p_payload_hash !~ '^[a-f0-9]{64}$'
     OR p_verification_case_id IS NULL
     OR p_proposed_outcome IS NULL OR p_proposed_outcome NOT IN ('verified','rejected')
     OR p_reason_code IS NULL OR p_reason_code NOT IN (
       'identity_confirmed','documents_satisfactory','legal_identity_mismatch',
       'invalid_documents','business_ineligible','duplicate_merchant',
       'risk_concern','unable_to_verify','other'
     )
     OR p_decision_summary IS NULL OR length(trim(p_decision_summary)) NOT BETWEEN 20 AND 2000
  THEN
    RAISE EXCEPTION 'Invalid merchant verification decision proposal.' USING ERRCODE = '22023';
  END IF;

  -- Resolve a completed idempotency key before checking mutable case state.
  -- Lock ordering remains case first, then proposal, matching checker review.
  SELECT verification_case_id INTO v_case_id
  FROM public.marketplace_merchant_verification_decision_proposals
  WHERE idempotency_key = p_idempotency_key;

  IF FOUND THEN
    SELECT * INTO v_case
    FROM public.marketplace_merchant_verification_cases
    WHERE id = v_case_id
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Verification case was not found.' USING ERRCODE = '22023';
    END IF;

    SELECT * INTO v_proposal
    FROM public.marketplace_merchant_verification_decision_proposals
    WHERE idempotency_key = p_idempotency_key
    FOR UPDATE;

    IF NOT FOUND OR v_proposal.proposed_by_admin_user_id <> p_admin_user_id
       OR v_proposal.payload_hash <> p_payload_hash
       OR v_proposal.verification_case_id <> p_verification_case_id THEN
      RAISE EXCEPTION 'Decision proposal idempotency key was used for a different request.' USING ERRCODE = '22023';
    END IF;

    RETURN QUERY SELECT v_proposal.id, v_proposal.proposal_reference,
      v_proposal.proposal_status, FALSE;
    RETURN;
  END IF;

  SELECT * INTO v_case
  FROM public.marketplace_merchant_verification_cases
  WHERE id = p_verification_case_id
  FOR UPDATE;

  IF NOT FOUND OR v_case.case_status NOT IN ('under_review','awaiting_evidence') THEN
    RAISE EXCEPTION 'Verification case is not ready for a final decision proposal.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_merchant
  FROM public.marketplace_merchants
  WHERE id = v_case.merchant_id
  FOR UPDATE;

  IF NOT FOUND OR v_merchant.merchant_status <> 'pending'
     OR v_merchant.agreement_status <> 'not_signed'
     OR v_merchant.verification_status NOT IN ('pending','under_review') THEN
    RAISE EXCEPTION 'Merchant state is not eligible for verification decision.' USING ERRCODE = '22023';
  END IF;

  SELECT count(*) FILTER (WHERE evidence.evidence_status = 'submitted'),
         count(*) FILTER (WHERE evidence.evidence_status = 'accepted')
  INTO v_submitted_count, v_accepted_count
  FROM public.marketplace_merchant_verification_evidence AS evidence
  WHERE evidence.verification_case_id = v_case.id;

  IF v_submitted_count > 0 THEN
    RAISE EXCEPTION 'All submitted evidence must be reviewed before a final decision proposal.' USING ERRCODE = '22023';
  END IF;

  IF p_proposed_outcome = 'verified' THEN
    IF v_case.case_status <> 'under_review' OR v_accepted_count < 1 THEN
      RAISE EXCEPTION 'Verification approval requires an under-review case and at least one accepted evidence item.' USING ERRCODE = '22023';
    END IF;
    IF p_reason_code NOT IN ('identity_confirmed','documents_satisfactory','other') THEN
      RAISE EXCEPTION 'The reason code is not valid for a verification approval.' USING ERRCODE = '22023';
    END IF;
  ELSIF p_reason_code IN ('identity_confirmed','documents_satisfactory') THEN
    RAISE EXCEPTION 'The reason code is not valid for a verification rejection.' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.marketplace_merchant_verification_decision_proposals(
    proposal_reference, idempotency_key, payload_hash, verification_case_id,
    proposed_outcome, reason_code, decision_summary, proposed_by_admin_user_id
  ) VALUES (
    'MVD-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 12)),
    p_idempotency_key, p_payload_hash, v_case.id,
    p_proposed_outcome, p_reason_code, trim(p_decision_summary), p_admin_user_id
  )
  ON CONFLICT (idempotency_key) DO NOTHING;
  GET DIAGNOSTICS v_inserted = ROW_COUNT;

  SELECT * INTO v_proposal
  FROM public.marketplace_merchant_verification_decision_proposals
  WHERE idempotency_key = p_idempotency_key
  FOR UPDATE;

  IF NOT FOUND OR v_proposal.proposed_by_admin_user_id <> p_admin_user_id
     OR v_proposal.payload_hash <> p_payload_hash
     OR v_proposal.verification_case_id <> p_verification_case_id THEN
    RAISE EXCEPTION 'Decision proposal idempotency key was used for a different request.' USING ERRCODE = '22023';
  END IF;

  IF v_inserted = 1 THEN
    PERFORM public.record_admin_activity(
      p_admin_user_id, p_admin_role_snapshot,
      jsonb_build_object('scope_type','global','scope_id','*'),
      'create', 'merchant_governance', 'merchant_verification_decision_proposal',
      v_proposal.id::text, TRUE, NULL,
      'Proposed a final merchant verification decision for independent review.',
      NULL,
      jsonb_build_object(
        'verification_case_id', v_case.id,
        'merchant_id', v_merchant.id,
        'proposed_outcome', v_proposal.proposed_outcome,
        'reason_code', v_proposal.reason_code
      ),
      p_request_id, NULL,
      jsonb_build_object('proposal_reference', v_proposal.proposal_reference)
    );
  END IF;

  RETURN QUERY SELECT v_proposal.id, v_proposal.proposal_reference,
    v_proposal.proposal_status, v_inserted = 1;
END;
$$;

CREATE OR REPLACE FUNCTION public.review_marketplace_merchant_verification_decision_proposal(
  p_reviewer_admin_user_id UUID,
  p_admin_role_snapshot TEXT,
  p_proposal_id UUID,
  p_review_action TEXT,
  p_reviewer_note TEXT DEFAULT NULL,
  p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(
  proposal_id UUID,
  proposal_status TEXT,
  verification_case_id UUID,
  case_status TEXT,
  verification_status TEXT,
  merchant_status TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_case_id UUID;
  v_case public.marketplace_merchant_verification_cases%ROWTYPE;
  v_merchant public.marketplace_merchants%ROWTYPE;
  v_proposal public.marketplace_merchant_verification_decision_proposals%ROWTYPE;
  v_next_case_status TEXT;
  v_next_verification_status TEXT;
  v_submitted_count INTEGER := 0;
  v_accepted_count INTEGER := 0;
  v_old_case_status TEXT;
  v_old_verification_status TEXT;
  v_old_merchant_status TEXT;
  v_old_agreement_status TEXT;
BEGIN
  IF p_reviewer_admin_user_id IS NULL OR p_proposal_id IS NULL
     OR p_admin_role_snapshot IS NULL OR length(trim(p_admin_role_snapshot)) = 0
     OR p_review_action IS NULL OR p_review_action NOT IN ('approve','return')
     OR (p_reviewer_note IS NOT NULL AND length(p_reviewer_note) > 1000)
     OR (p_review_action = 'return' AND length(trim(COALESCE(p_reviewer_note,''))) < 10) THEN
    RAISE EXCEPTION 'Invalid merchant verification proposal review request.' USING ERRCODE = '22023';
  END IF;

  -- Use the same case-first lock order as proposal creation.
  SELECT proposal_lookup.verification_case_id INTO v_case_id
  FROM public.marketplace_merchant_verification_decision_proposals AS proposal_lookup
  WHERE proposal_lookup.id = p_proposal_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Verification decision proposal was not found.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_case
  FROM public.marketplace_merchant_verification_cases
  WHERE id = v_case_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Verification case was not found.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_proposal
  FROM public.marketplace_merchant_verification_decision_proposals
  WHERE id = p_proposal_id
  FOR UPDATE;

  IF NOT FOUND OR v_proposal.proposal_status <> 'pending' THEN
    RAISE EXCEPTION 'Verification decision proposal is no longer pending.' USING ERRCODE = '22023';
  END IF;

  IF v_proposal.proposed_by_admin_user_id = p_reviewer_admin_user_id
     OR v_case.opened_by_admin_user_id = p_reviewer_admin_user_id THEN
    RAISE EXCEPTION 'The proposal maker or case opener cannot approve their own verification decision.' USING ERRCODE = '42501';
  END IF;

  IF v_case.case_status NOT IN ('under_review','awaiting_evidence') THEN
    RAISE EXCEPTION 'Verification case is no longer eligible for decision review.' USING ERRCODE = '22023';
  END IF;

  IF p_review_action = 'return' THEN
    UPDATE public.marketplace_merchant_verification_decision_proposals
    SET proposal_status = 'returned',
        reviewed_by_admin_user_id = p_reviewer_admin_user_id,
        reviewed_at = now(),
        reviewer_note = trim(p_reviewer_note)
    WHERE id = v_proposal.id
    RETURNING * INTO v_proposal;

    PERFORM public.record_admin_activity(
      p_reviewer_admin_user_id, p_admin_role_snapshot,
      jsonb_build_object('scope_type','global','scope_id','*'),
      'update', 'merchant_governance', 'merchant_verification_decision_proposal',
      v_proposal.id::text, TRUE, NULL,
      'Returned a merchant verification decision proposal for further review.',
      jsonb_build_object('proposal_status','pending'),
      jsonb_build_object('proposal_status','returned'),
      p_request_id, NULL,
      jsonb_build_object('verification_case_id', v_case.id)
    );

    SELECT * INTO v_merchant
    FROM public.marketplace_merchants
    WHERE id = v_case.merchant_id;

    RETURN QUERY SELECT v_proposal.id, v_proposal.proposal_status, v_case.id,
      v_case.case_status, v_merchant.verification_status, v_merchant.merchant_status;
    RETURN;
  END IF;

  SELECT * INTO v_merchant
  FROM public.marketplace_merchants
  WHERE id = v_case.merchant_id
  FOR UPDATE;

  IF NOT FOUND OR v_merchant.merchant_status <> 'pending'
     OR v_merchant.agreement_status <> 'not_signed'
     OR v_merchant.verification_status NOT IN ('pending','under_review') THEN
    RAISE EXCEPTION 'Merchant state changed and cannot receive this verification decision.' USING ERRCODE = '22023';
  END IF;

  SELECT count(*) FILTER (WHERE evidence.evidence_status = 'submitted'),
         count(*) FILTER (WHERE evidence.evidence_status = 'accepted')
  INTO v_submitted_count, v_accepted_count
  FROM public.marketplace_merchant_verification_evidence AS evidence
  WHERE evidence.verification_case_id = v_case.id;

  IF v_submitted_count > 0 THEN
    RAISE EXCEPTION 'Evidence changed; review all submitted evidence before approval.' USING ERRCODE = '22023';
  END IF;

  IF v_proposal.proposed_outcome = 'verified' THEN
    IF v_case.case_status <> 'under_review' OR v_accepted_count < 1 THEN
      RAISE EXCEPTION 'Verification approval no longer meets the evidence requirements.' USING ERRCODE = '22023';
    END IF;
    v_next_case_status := 'approved';
    v_next_verification_status := 'verified';
  ELSE
    v_next_case_status := 'rejected';
    v_next_verification_status := 'rejected';
  END IF;

  v_old_case_status := v_case.case_status;
  v_old_verification_status := v_merchant.verification_status;
  v_old_merchant_status := v_merchant.merchant_status;
  v_old_agreement_status := v_merchant.agreement_status;

  UPDATE public.marketplace_merchant_verification_decision_proposals
  SET proposal_status = 'approved',
      reviewed_by_admin_user_id = p_reviewer_admin_user_id,
      reviewed_at = now(),
      reviewer_note = NULLIF(trim(p_reviewer_note), '')
  WHERE id = v_proposal.id
  RETURNING * INTO v_proposal;

  UPDATE public.marketplace_merchant_verification_cases
  SET case_status = v_next_case_status,
      decided_at = now(),
      decision_admin_user_id = p_reviewer_admin_user_id,
      decision_reason_code = v_proposal.reason_code,
      private_review_summary = v_proposal.decision_summary,
      updated_at = now()
  WHERE id = v_case.id
  RETURNING * INTO v_case;

  UPDATE public.marketplace_merchants
  SET verification_status = v_next_verification_status,
      merchant_status = 'pending',
      updated_at = now()
  WHERE id = v_merchant.id
  RETURNING * INTO v_merchant;

  PERFORM public.record_admin_activity(
    p_reviewer_admin_user_id, p_admin_role_snapshot,
    jsonb_build_object('scope_type','global','scope_id','*'),
    'approve', 'merchant_governance', 'merchant_verification_decision_proposal',
    v_proposal.id::text, TRUE, NULL,
    'Independently approved a final merchant verification decision.',
    jsonb_build_object(
      'case_status',v_old_case_status,
      'verification_status',v_old_verification_status,
      'merchant_status',v_old_merchant_status,
      'agreement_status',v_old_agreement_status
    ),
    jsonb_build_object(
      'case_status',v_case.case_status,
      'verification_status',v_merchant.verification_status,
      'merchant_status',v_merchant.merchant_status,
      'agreement_status',v_merchant.agreement_status
    ),
    p_request_id, NULL,
    jsonb_build_object(
      'verification_case_id',v_case.id,
      'proposal_reference',v_proposal.proposal_reference,
      'proposed_outcome',v_proposal.proposed_outcome
    )
  );

  RETURN QUERY SELECT v_proposal.id, v_proposal.proposal_status, v_case.id,
    v_case.case_status, v_merchant.verification_status, v_merchant.merchant_status;
END;
$$;

REVOKE ALL ON FUNCTION public.create_marketplace_merchant_verification_decision_proposal(
  UUID, TEXT, UUID, TEXT, UUID, TEXT, TEXT, TEXT, TEXT
) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.review_marketplace_merchant_verification_decision_proposal(
  UUID, TEXT, UUID, TEXT, TEXT, TEXT
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.create_marketplace_merchant_verification_decision_proposal(
  UUID, TEXT, UUID, TEXT, UUID, TEXT, TEXT, TEXT, TEXT
) TO service_role;
GRANT EXECUTE ON FUNCTION public.review_marketplace_merchant_verification_decision_proposal(
  UUID, TEXT, UUID, TEXT, TEXT, TEXT
) TO service_role;

COMMENT ON TABLE public.marketplace_merchant_verification_decision_proposals IS
'Private maker-checker proposals for final merchant verification outcomes. A proposal never changes merchant state until a different authorised checker approves it.';
COMMENT ON FUNCTION public.review_marketplace_merchant_verification_decision_proposal(UUID, TEXT, UUID, TEXT, TEXT, TEXT) IS
'Independent checker approval atomically records the final verification result. Merchant activation and agreement execution remain separate.';

COMMIT;

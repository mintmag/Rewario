-- Stage 9.5.124: idempotent merchant onboarding and verification case foundation.
BEGIN;

CREATE TABLE IF NOT EXISTS public.marketplace_merchant_onboarding_requests (
  idempotency_key UUID PRIMARY KEY,
  payload_hash TEXT NOT NULL CHECK (payload_hash ~ '^[a-f0-9]{64}$'),
  admin_user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  merchant_id UUID REFERENCES public.marketplace_merchants(id) ON DELETE RESTRICT,
  verification_case_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at TIMESTAMPTZ,
  CONSTRAINT merchant_onboarding_completion_pair CHECK (
    (merchant_id IS NULL AND verification_case_id IS NULL AND completed_at IS NULL)
    OR (merchant_id IS NOT NULL AND verification_case_id IS NOT NULL AND completed_at IS NOT NULL)
  )
);

CREATE TABLE IF NOT EXISTS public.marketplace_merchant_verification_cases (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id UUID NOT NULL REFERENCES public.marketplace_merchants(id) ON DELETE RESTRICT,
  case_reference TEXT NOT NULL UNIQUE,
  case_status TEXT NOT NULL DEFAULT 'opened'
    CHECK (case_status IN ('opened','awaiting_evidence','under_review','approved','rejected','closed')),
  assigned_admin_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  opened_by_admin_user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  opened_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  submitted_at TIMESTAMPTZ,
  decided_at TIMESTAMPTZ,
  decision_admin_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  decision_reason_code TEXT,
  private_review_summary TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (id, merchant_id)
);

ALTER TABLE public.marketplace_merchant_onboarding_requests
  ADD CONSTRAINT marketplace_merchant_onboarding_case_fk
  FOREIGN KEY (verification_case_id)
  REFERENCES public.marketplace_merchant_verification_cases(id) ON DELETE RESTRICT;

CREATE TABLE IF NOT EXISTS public.marketplace_merchant_verification_evidence (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  verification_case_id UUID NOT NULL REFERENCES public.marketplace_merchant_verification_cases(id) ON DELETE RESTRICT,
  evidence_type TEXT NOT NULL CHECK (evidence_type IN (
    'cac_certificate','business_registration','tax_document','identity_document',
    'address_proof','bank_account_confirmation','signed_agreement','other'
  )),
  evidence_status TEXT NOT NULL DEFAULT 'submitted'
    CHECK (evidence_status IN ('submitted','accepted','rejected','superseded')),
  private_storage_bucket TEXT NOT NULL,
  private_storage_object_path TEXT NOT NULL,
  original_file_name TEXT NOT NULL CHECK (length(trim(original_file_name)) BETWEEN 1 AND 180),
  mime_type TEXT NOT NULL CHECK (mime_type IN ('application/pdf','image/jpeg','image/png','image/webp')),
  file_size_bytes BIGINT NOT NULL CHECK (file_size_bytes BETWEEN 1 AND 10485760),
  sha256_hex TEXT NOT NULL CHECK (sha256_hex ~ '^[a-f0-9]{64}$'),
  uploaded_by_admin_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  reviewed_by_admin_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  review_note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  reviewed_at TIMESTAMPTZ,
  UNIQUE (private_storage_bucket, private_storage_object_path)
);

CREATE INDEX IF NOT EXISTS marketplace_merchant_cases_status_idx
  ON public.marketplace_merchant_verification_cases(case_status, opened_at DESC);
CREATE INDEX IF NOT EXISTS marketplace_merchant_cases_merchant_idx
  ON public.marketplace_merchant_verification_cases(merchant_id, opened_at DESC);
CREATE INDEX IF NOT EXISTS marketplace_merchant_evidence_case_idx
  ON public.marketplace_merchant_verification_evidence(verification_case_id, created_at DESC);

DROP TRIGGER IF EXISTS marketplace_merchant_cases_updated_at
  ON public.marketplace_merchant_verification_cases;
CREATE TRIGGER marketplace_merchant_cases_updated_at
  BEFORE UPDATE ON public.marketplace_merchant_verification_cases
  FOR EACH ROW EXECUTE FUNCTION private.set_updated_at();

ALTER TABLE public.marketplace_merchant_onboarding_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.marketplace_merchant_verification_cases ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.marketplace_merchant_verification_evidence ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.marketplace_merchant_onboarding_requests,
  public.marketplace_merchant_verification_cases,
  public.marketplace_merchant_verification_evidence FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.marketplace_merchant_onboarding_requests,
  public.marketplace_merchant_verification_cases,
  public.marketplace_merchant_verification_evidence TO service_role;

CREATE OR REPLACE FUNCTION public.create_marketplace_merchant_onboarding_atomic(
  p_admin_user_id UUID,
  p_admin_role_snapshot TEXT,
  p_idempotency_key UUID,
  p_payload_hash TEXT,
  p_legal_business_name TEXT,
  p_public_display_name TEXT,
  p_public_website_url TEXT DEFAULT NULL,
  p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(merchant_id UUID, merchant_reference TEXT, verification_case_id UUID, case_reference TEXT, created BOOLEAN)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_request public.marketplace_merchant_onboarding_requests%ROWTYPE;
  v_merchant public.marketplace_merchants%ROWTYPE;
  v_case public.marketplace_merchant_verification_cases%ROWTYPE;
BEGIN
  IF p_admin_user_id IS NULL OR p_idempotency_key IS NULL OR p_payload_hash IS NULL
     OR p_legal_business_name IS NULL OR p_public_display_name IS NULL
     OR p_payload_hash !~ '^[a-f0-9]{64}$'
     OR p_admin_role_snapshot IS NULL OR length(trim(p_admin_role_snapshot)) = 0
     OR length(trim(p_legal_business_name)) NOT BETWEEN 2 AND 200
     OR length(trim(p_public_display_name)) NOT BETWEEN 2 AND 120
     OR (p_public_website_url IS NOT NULL AND (length(p_public_website_url) > 300 OR p_public_website_url !~ '^https://'))
  THEN
    RAISE EXCEPTION 'Invalid merchant onboarding request.' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.marketplace_merchant_onboarding_requests(
    idempotency_key, payload_hash, admin_user_id
  ) VALUES (p_idempotency_key, p_payload_hash, p_admin_user_id)
  ON CONFLICT (idempotency_key) DO NOTHING;

  SELECT * INTO v_request
  FROM public.marketplace_merchant_onboarding_requests
  WHERE idempotency_key = p_idempotency_key
  FOR UPDATE;

  IF v_request.admin_user_id <> p_admin_user_id OR v_request.payload_hash <> p_payload_hash THEN
    RAISE EXCEPTION 'Idempotency key was already used for a different request.' USING ERRCODE = '22023';
  END IF;

  IF v_request.merchant_id IS NOT NULL THEN
    SELECT * INTO v_merchant FROM public.marketplace_merchants WHERE id = v_request.merchant_id;
    SELECT * INTO v_case FROM public.marketplace_merchant_verification_cases WHERE id = v_request.verification_case_id;
    RETURN QUERY SELECT v_merchant.id, v_merchant.merchant_reference, v_case.id, v_case.case_reference, FALSE;
    RETURN;
  END IF;

  INSERT INTO public.marketplace_merchants(
    merchant_reference, legal_business_name, public_display_name, public_website_url,
    verification_status, agreement_status, merchant_status
  ) VALUES (
    'MER-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 12)),
    trim(p_legal_business_name), trim(p_public_display_name), p_public_website_url,
    'pending', 'not_signed', 'pending'
  ) RETURNING * INTO v_merchant;

  INSERT INTO public.marketplace_merchant_verification_cases(
    merchant_id, case_reference, case_status, opened_by_admin_user_id
  ) VALUES (
    v_merchant.id,
    'MVC-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 12)),
    'opened',
    p_admin_user_id
  ) RETURNING * INTO v_case;

  UPDATE public.marketplace_merchant_onboarding_requests
  SET merchant_id = v_merchant.id,
      verification_case_id = v_case.id,
      completed_at = now()
  WHERE idempotency_key = p_idempotency_key;

  PERFORM public.record_admin_activity(
    p_admin_user_id,
    p_admin_role_snapshot,
    jsonb_build_object('scope_type','global','scope_id','*'),
    'create',
    'merchant_governance',
    'merchant',
    v_merchant.id::text,
    FALSE,
    NULL,
    'Created a merchant onboarding record and opened a verification case.',
    NULL,
    jsonb_build_object(
      'merchant_reference', v_merchant.merchant_reference,
      'verification_case_reference', v_case.case_reference,
      'verification_status', v_merchant.verification_status,
      'merchant_status', v_merchant.merchant_status
    ),
    p_request_id,
    NULL,
    jsonb_build_object('onboarding_request_key', p_idempotency_key::text)
  );

  RETURN QUERY SELECT v_merchant.id, v_merchant.merchant_reference, v_case.id, v_case.case_reference, TRUE;
END;
$$;

REVOKE ALL ON FUNCTION public.create_marketplace_merchant_onboarding_atomic(
  UUID, TEXT, UUID, TEXT, TEXT, TEXT, TEXT, TEXT
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_marketplace_merchant_onboarding_atomic(
  UUID, TEXT, UUID, TEXT, TEXT, TEXT, TEXT, TEXT
) TO service_role;

COMMENT ON TABLE public.marketplace_merchant_verification_cases IS
'Private Rewario due-diligence cases. Opening a case never verifies or activates the merchant.';
COMMENT ON TABLE public.marketplace_merchant_verification_evidence IS
'Private metadata for merchant due-diligence files stored in a private object bucket; never expose object paths to customers.';
COMMENT ON FUNCTION public.create_marketplace_merchant_onboarding_atomic(
  UUID, TEXT, UUID, TEXT, TEXT, TEXT, TEXT, TEXT
) IS 'Atomically creates a pending merchant and verification case with idempotency and append-only admin audit.';

COMMIT;

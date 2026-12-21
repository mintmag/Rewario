-- Stage 9.5.131: private supplier onboarding and governance foundation.
BEGIN;

INSERT INTO public.permissions(permission_key, description)
VALUES
  ('manage_suppliers', 'Create and maintain prospective supplier onboarding records.'),
  ('review_suppliers', 'Review supplier verification cases and governance status.')
ON CONFLICT (permission_key) DO NOTHING;

INSERT INTO public.role_permissions(role_key, permission_key)
VALUES
  ('super_admin','manage_suppliers'),
  ('super_admin','review_suppliers')
ON CONFLICT (role_key, permission_key) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.supplier_verification_cases (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  case_reference TEXT NOT NULL UNIQUE,
  supplier_id UUID NOT NULL REFERENCES public.suppliers(id) ON DELETE RESTRICT,
  case_status TEXT NOT NULL DEFAULT 'opened'
    CHECK (case_status IN ('opened','submitted','under_review','verified','rejected','closed')),
  assigned_to UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  opened_by UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  opened_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  submitted_at TIMESTAMPTZ,
  decided_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  decided_at TIMESTAMPTZ,
  decision_reason TEXT,
  private_review_notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT supplier_verification_case_decision_check
    CHECK ((case_status IN ('verified','rejected') AND decided_at IS NOT NULL AND decided_by IS NOT NULL)
      OR (case_status NOT IN ('verified','rejected') AND decided_at IS NULL AND decided_by IS NULL))
);

CREATE UNIQUE INDEX IF NOT EXISTS supplier_one_open_verification_case_idx
  ON public.supplier_verification_cases(supplier_id)
  WHERE case_status IN ('opened','submitted','under_review');

CREATE TABLE IF NOT EXISTS public.supplier_onboarding_requests (
  idempotency_key UUID PRIMARY KEY,
  payload_hash TEXT NOT NULL CHECK (payload_hash ~ '^[a-f0-9]{64}$'),
  actor_admin_user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  supplier_id UUID REFERENCES public.suppliers(id) ON DELETE RESTRICT,
  verification_case_id UUID REFERENCES public.supplier_verification_cases(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT supplier_onboarding_completion_pair_check
    CHECK ((supplier_id IS NULL AND verification_case_id IS NULL)
      OR (supplier_id IS NOT NULL AND verification_case_id IS NOT NULL))
);

CREATE TABLE IF NOT EXISTS public.supplier_activity_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  supplier_id UUID NOT NULL REFERENCES public.suppliers(id) ON DELETE RESTRICT,
  actor_user_id UUID,
  actor_supplier_member_id UUID,
  event_type TEXT NOT NULL CHECK (event_type IN (
    'supplier_created','verification_case_opened','verification_submitted','verification_decided',
    'agreement_issued','agreement_signed','supplier_activated','supplier_suspended','supplier_terminated',
    'member_invited','member_joined','member_revoked','offer_submitted','offer_updated','offer_reviewed',
    'product_submitted','product_reviewed','catalogue_imported','catalogue_sync'
  )),
  target_type TEXT NOT NULL CHECK (target_type IN ('supplier','verification_case','agreement','member','offer','product','import_batch','sync_event')),
  target_id UUID NOT NULL,
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.supplier_verification_cases ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.supplier_onboarding_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.supplier_activity_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.supplier_verification_cases,
  public.supplier_onboarding_requests,
  public.supplier_activity_events
FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.supplier_verification_cases,
  public.supplier_onboarding_requests,
  public.supplier_activity_events TO service_role;

-- Supplier commercial records are server-owned. All future supplier portal
-- mutations must go through tenant-checked atomic RPCs, never direct REST writes.
REVOKE INSERT, UPDATE, DELETE ON TABLE public.suppliers,
  public.supplier_members,
  public.supplier_product_offers,
  public.supplier_product_submissions,
  public.supplier_product_price_history
FROM service_role;
GRANT SELECT ON TABLE public.suppliers,
  public.supplier_members,
  public.supplier_product_offers,
  public.supplier_product_submissions,
  public.supplier_product_price_history TO service_role;

CREATE OR REPLACE FUNCTION private.reject_supplier_activity_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'Supplier activity events are immutable.';
END;
$$;

DROP TRIGGER IF EXISTS supplier_activity_events_immutable ON public.supplier_activity_events;
CREATE TRIGGER supplier_activity_events_immutable
BEFORE UPDATE OR DELETE ON public.supplier_activity_events
FOR EACH ROW EXECUTE FUNCTION private.reject_supplier_activity_mutation();

REVOKE ALL ON FUNCTION private.reject_supplier_activity_mutation() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.create_supplier_onboarding_atomic(
  p_admin_user_id UUID,
  p_admin_role_snapshot TEXT,
  p_idempotency_key UUID,
  p_payload_hash TEXT,
  p_legal_business_name TEXT,
  p_trading_name TEXT,
  p_business_type TEXT,
  p_country_code TEXT,
  p_business_email TEXT,
  p_business_phone TEXT,
  p_website_url TEXT,
  p_business_address TEXT,
  p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(supplier_id UUID, supplier_reference TEXT, verification_case_id UUID, case_reference TEXT, supplier_status TEXT, created BOOLEAN)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_request public.supplier_onboarding_requests%ROWTYPE;
  v_supplier public.suppliers%ROWTYPE;
  v_case public.supplier_verification_cases%ROWTYPE;
  v_name TEXT;
  v_trading_name TEXT;
  v_business_email TEXT;
  v_business_phone TEXT;
  v_website TEXT;
  v_address TEXT;
  v_country TEXT;
BEGIN
  v_name := NULLIF(trim(p_legal_business_name),'');
  v_trading_name := NULLIF(trim(p_trading_name),'');
  v_business_email := lower(trim(p_business_email));
  v_business_phone := NULLIF(trim(p_business_phone),'');
  v_website := NULLIF(trim(p_website_url),'');
  v_address := NULLIF(trim(p_business_address),'');
  v_country := upper(trim(p_country_code));

  IF p_admin_user_id IS NULL OR p_admin_role_snapshot IS NULL OR length(trim(p_admin_role_snapshot))=0
     OR p_idempotency_key IS NULL OR p_payload_hash IS NULL OR p_payload_hash !~ '^[a-f0-9]{64}$'
     OR v_name IS NULL OR length(v_name) NOT BETWEEN 2 AND 200
     OR (v_trading_name IS NOT NULL AND length(v_trading_name)>200)
     OR p_business_type IS NULL OR p_business_type NOT IN ('manufacturer','distributor','wholesaler','retailer','brand_owner','individual_vendor','other')
     OR v_country IS NULL OR v_country !~ '^[A-Z]{2}$'
     OR v_business_email IS NULL OR length(v_business_email)>254 OR v_business_email !~ '^[^[:space:]@]+@[^[:space:]@]+\\.[^[:space:]@]+$'
     OR (v_business_phone IS NOT NULL AND length(v_business_phone) NOT BETWEEN 7 AND 30)
     OR (v_website IS NOT NULL AND (length(v_website)>2048 OR v_website !~* '^https://'))
     OR (v_address IS NOT NULL AND length(v_address)>500) THEN
    RAISE EXCEPTION 'Invalid supplier onboarding details.' USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.countries AS country WHERE country.iso2=v_country AND country.is_active=TRUE) THEN
    RAISE EXCEPTION 'Choose an active country.' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.supplier_onboarding_requests(idempotency_key,payload_hash,actor_admin_user_id)
  VALUES (p_idempotency_key,p_payload_hash,p_admin_user_id)
  ON CONFLICT (idempotency_key) DO NOTHING;

  SELECT * INTO v_request FROM public.supplier_onboarding_requests AS request_row
  WHERE request_row.idempotency_key=p_idempotency_key FOR UPDATE;

  IF NOT FOUND OR v_request.payload_hash<>p_payload_hash
     OR v_request.actor_admin_user_id<>p_admin_user_id THEN
    RAISE EXCEPTION 'Supplier onboarding idempotency key was used for a different request.' USING ERRCODE = '22023';
  END IF;

  IF v_request.supplier_id IS NOT NULL THEN
    SELECT * INTO v_supplier FROM public.suppliers AS supplier WHERE supplier.id=v_request.supplier_id;
    SELECT * INTO v_case FROM public.supplier_verification_cases AS verification_case
    WHERE verification_case.id=v_request.verification_case_id;
    RETURN QUERY SELECT v_supplier.id,v_supplier.supplier_reference,v_case.id,v_case.case_reference,v_supplier.supplier_status,FALSE;
    RETURN;
  END IF;

  INSERT INTO public.suppliers(
    supplier_reference,legal_business_name,trading_name,business_type,country_code,
    business_email,business_phone,website_url,business_address,
    verification_status,supplier_status,agreement_status
  ) VALUES (
    'SUP-'||upper(substr(replace(gen_random_uuid()::text,'-',''),1,12)),
    v_name,v_trading_name,p_business_type,v_country,
    v_business_email,v_business_phone,v_website,v_address,
    'pending','pending','not_signed'
  ) RETURNING * INTO v_supplier;

  INSERT INTO public.supplier_verification_cases(
    case_reference,supplier_id,case_status,opened_by
  ) VALUES (
    'SVC-'||upper(substr(replace(gen_random_uuid()::text,'-',''),1,12)),
    v_supplier.id,'opened',p_admin_user_id
  ) RETURNING * INTO v_case;

  UPDATE public.supplier_onboarding_requests
  SET supplier_id=v_supplier.id,verification_case_id=v_case.id
  WHERE idempotency_key=p_idempotency_key;

  PERFORM public.record_admin_activity(
    p_admin_user_id,p_admin_role_snapshot,
    jsonb_build_object('scope_type','global','scope_id','*'),
    'create','supplier_governance','supplier',v_supplier.id::text,TRUE,NULL,
    'Created a pending supplier onboarding record and verification case.',
    NULL,
    jsonb_build_object('supplier_reference',v_supplier.supplier_reference,'business_type',v_supplier.business_type,'country_code',v_supplier.country_code,'supplier_status',v_supplier.supplier_status,'verification_status',v_supplier.verification_status),
    p_request_id,NULL,
    jsonb_build_object('verification_case_id',v_case.id,'case_reference',v_case.case_reference)
  );

  INSERT INTO public.supplier_activity_events(
    supplier_id,actor_user_id,event_type,target_type,target_id,details
  ) VALUES
    (v_supplier.id,p_admin_user_id,'supplier_created','supplier',v_supplier.id,
      jsonb_build_object('supplier_reference',v_supplier.supplier_reference,'supplier_status',v_supplier.supplier_status,'request_id',p_request_id)),
    (v_supplier.id,p_admin_user_id,'verification_case_opened','verification_case',v_case.id,
      jsonb_build_object('case_reference',v_case.case_reference,'case_status',v_case.case_status,'request_id',p_request_id));

  RETURN QUERY SELECT v_supplier.id,v_supplier.supplier_reference,v_case.id,v_case.case_reference,v_supplier.supplier_status,TRUE;
END;
$$;

REVOKE ALL ON FUNCTION public.create_supplier_onboarding_atomic(UUID,TEXT,UUID,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_supplier_onboarding_atomic(UUID,TEXT,UUID,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT)
  TO service_role;

COMMENT ON TABLE public.supplier_verification_cases IS
'Private Rewario-controlled supplier verification cases; a supplier is not activated by onboarding.';
COMMENT ON TABLE public.supplier_activity_events IS
'Append-only private supplier governance, membership, offer, product and catalogue activity log.';
COMMENT ON TABLE public.supplier_onboarding_requests IS
'Private idempotency records for supplier onboarding creation.';
COMMENT ON FUNCTION public.create_supplier_onboarding_atomic(UUID,TEXT,UUID,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT) IS
'Creates a pending supplier and open verification case atomically. It never verifies, contracts or activates the supplier.';

COMMIT;

     OR v_business_email IS NULL OR length(v_business_email)>254 OR v_business_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
     OR (v_business_phone IS NOT NULL AND length(v_business_phone) NOT BETWEEN 7 AND 30)
     OR (v_website IS NOT NULL AND (length(v_website)>2048 OR v_website !~* '^https://'))
     OR (v_address IS NOT NULL AND length(v_address)>500) THEN
    RAISE EXCEPTION 'Invalid supplier onboarding details.' USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.countries AS country WHERE country.iso2=v_country AND country.is_active=TRUE) THEN
    RAISE EXCEPTION 'Choose an active country.' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.supplier_onboarding_requests(idempotency_key,payload_hash,actor_admin_user_id)
  VALUES (p_idempotency_key,p_payload_hash,p_admin_user_id)
  ON CONFLICT (idempotency_key) DO NOTHING;

  SELECT * INTO v_request FROM public.supplier_onboarding_requests AS request_row
  WHERE request_row.idempotency_key=p_idempotency_key FOR UPDATE;

  IF NOT FOUND OR v_request.payload_hash<>p_payload_hash
     OR v_request.actor_admin_user_id<>p_admin_user_id THEN
    RAISE EXCEPTION 'Supplier onboarding idempotency key was used for a different request.' USING ERRCODE = '22023';
  END IF;

  IF v_request.supplier_id IS NOT NULL THEN
    SELECT * INTO v_supplier FROM public.suppliers AS supplier WHERE supplier.id=v_request.supplier_id;
    SELECT * INTO v_case FROM public.supplier_verification_cases AS verification_case
    WHERE verification_case.id=v_request.verification_case_id;
    RETURN QUERY SELECT v_supplier.id,v_supplier.supplier_reference,v_case.id,v_case.case_reference,v_supplier.supplier_status,FALSE;
    RETURN;
  END IF;

  INSERT INTO public.suppliers(
    supplier_reference,legal_business_name,trading_name,business_type,country_code,
    business_email,business_phone,website_url,business_address,
    verification_status,supplier_status,agreement_status
  ) VALUES (
    'SUP-'||upper(substr(replace(gen_random_uuid()::text,'-',''),1,12)),
    v_name,v_trading_name,p_business_type,v_country,
    v_business_email,v_business_phone,v_website,v_address,
    'pending','pending','not_signed'
  ) RETURNING * INTO v_supplier;

  INSERT INTO public.supplier_verification_cases(
    case_reference,supplier_id,case_status,opened_by
  ) VALUES (
    'SVC-'||upper(substr(replace(gen_random_uuid()::text,'-',''),1,12)),
    v_supplier.id,'opened',p_admin_user_id
  ) RETURNING * INTO v_case;

  UPDATE public.supplier_onboarding_requests
  SET supplier_id=v_supplier.id,verification_case_id=v_case.id
  WHERE idempotency_key=p_idempotency_key;

  PERFORM public.record_admin_activity(
    p_admin_user_id,p_admin_role_snapshot,
    jsonb_build_object('scope_type','global','scope_id','*'),
    'create','supplier_governance','supplier',v_supplier.id::text,TRUE,NULL,
    'Created a pending supplier onboarding record and verification case.',
    NULL,
    jsonb_build_object('supplier_reference',v_supplier.supplier_reference,'business_type',v_supplier.business_type,'country_code',v_supplier.country_code,'supplier_status',v_supplier.supplier_status,'verification_status',v_supplier.verification_status),
    p_request_id,NULL,
    jsonb_build_object('verification_case_id',v_case.id,'case_reference',v_case.case_reference)
  );

  INSERT INTO public.supplier_activity_events(
    supplier_id,actor_user_id,event_type,target_type,target_id,details
  ) VALUES
    (v_supplier.id,p_admin_user_id,'supplier_created','supplier',v_supplier.id,
      jsonb_build_object('supplier_reference',v_supplier.supplier_reference,'supplier_status',v_supplier.supplier_status,'request_id',p_request_id)),
    (v_supplier.id,p_admin_user_id,'verification_case_opened','verification_case',v_case.id,
      jsonb_build_object('case_reference',v_case.case_reference,'case_status',v_case.case_status,'request_id',p_request_id));

  RETURN QUERY SELECT v_supplier.id,v_supplier.supplier_reference,v_case.id,v_case.case_reference,v_supplier.supplier_status,TRUE;
END;
$$;

REVOKE ALL ON FUNCTION public.create_supplier_onboarding_atomic(UUID,TEXT,UUID,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_supplier_onboarding_atomic(UUID,TEXT,UUID,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT)
  TO service_role;

COMMENT ON TABLE public.supplier_verification_cases IS
'Private Rewario-controlled supplier verification cases; a supplier is not activated by onboarding.';
COMMENT ON TABLE public.supplier_activity_events IS
'Append-only private supplier governance, membership, offer, product and catalogue activity log.';
COMMENT ON TABLE public.supplier_onboarding_requests IS
'Private idempotency records for supplier onboarding creation.';
COMMENT ON FUNCTION public.create_supplier_onboarding_atomic(UUID,TEXT,UUID,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT) IS
'Creates a pending supplier and open verification case atomically. It never verifies, contracts or activates the supplier.';

COMMIT;

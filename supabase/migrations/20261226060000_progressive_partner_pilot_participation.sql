-- Stage 9.5.243 — progressive pilot participation for merchants and suppliers.
-- A documented, auditable lightweight acceptance path complements (does not delete) full PDF agreements.
BEGIN;

ALTER TABLE public.marketplace_merchants
  ADD COLUMN IF NOT EXISTS verification_level TEXT NOT NULL DEFAULT 'standard'
    CHECK (verification_level IN ('pilot_basic','standard','enhanced'));
ALTER TABLE public.suppliers
  ADD COLUMN IF NOT EXISTS verification_level TEXT NOT NULL DEFAULT 'standard'
    CHECK (verification_level IN ('pilot_basic','standard','enhanced'));

CREATE TABLE IF NOT EXISTS public.marketplace_merchant_pilot_acceptances (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  acceptance_reference TEXT NOT NULL UNIQUE DEFAULT ('MPA-' || upper(substr(gen_random_uuid()::text,1,12))),
  merchant_id UUID NOT NULL REFERENCES public.marketplace_merchants(id) ON DELETE RESTRICT,
  terms_version TEXT NOT NULL CHECK (terms_version = 'rewario-pilot-terms-v1'),
  contact_name TEXT NOT NULL CHECK (length(trim(contact_name)) BETWEEN 2 AND 150),
  contact_title TEXT,
  contact_email TEXT,
  contact_phone TEXT,
  acceptance_channel TEXT NOT NULL CHECK (acceptance_channel IN ('email','whatsapp','phone','in_person','web_form')),
  evidence_reference TEXT CHECK (evidence_reference IS NULL OR length(trim(evidence_reference)) BETWEEN 1 AND 500),
  identity_check_method TEXT NOT NULL CHECK (identity_check_method IN ('phone','email','website','in_person','known_referral','basic_document')),
  identity_check_note TEXT NOT NULL CHECK (length(trim(identity_check_note)) BETWEEN 10 AND 1000),
  accepted_by_admin_user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  accepted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  review_due_at TIMESTAMPTZ NOT NULL DEFAULT (now() + interval '90 days'),
  revoked_by_admin_user_id UUID REFERENCES auth.users(id) ON DELETE RESTRICT,
  revoked_at TIMESTAMPTZ,
  revocation_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (contact_email IS NOT NULL OR contact_phone IS NOT NULL),
  CHECK ((revoked_at IS NULL AND revoked_by_admin_user_id IS NULL AND revocation_reason IS NULL)
    OR (revoked_at IS NOT NULL AND revoked_by_admin_user_id IS NOT NULL AND length(trim(COALESCE(revocation_reason,''))) BETWEEN 10 AND 1000))
);
CREATE UNIQUE INDEX IF NOT EXISTS marketplace_merchant_one_active_pilot_acceptance_idx
  ON public.marketplace_merchant_pilot_acceptances(merchant_id) WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS public.supplier_pilot_acceptances (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  acceptance_reference TEXT NOT NULL UNIQUE DEFAULT ('SPA-' || upper(substr(gen_random_uuid()::text,1,12))),
  supplier_id UUID NOT NULL REFERENCES public.suppliers(id) ON DELETE RESTRICT,
  terms_version TEXT NOT NULL CHECK (terms_version = 'rewario-pilot-terms-v1'),
  contact_name TEXT NOT NULL CHECK (length(trim(contact_name)) BETWEEN 2 AND 150),
  contact_title TEXT,
  contact_email TEXT,
  contact_phone TEXT,
  acceptance_channel TEXT NOT NULL CHECK (acceptance_channel IN ('email','whatsapp','phone','in_person','web_form')),
  evidence_reference TEXT CHECK (evidence_reference IS NULL OR length(trim(evidence_reference)) BETWEEN 1 AND 500),
  identity_check_method TEXT NOT NULL CHECK (identity_check_method IN ('phone','email','website','in_person','known_referral','basic_document')),
  identity_check_note TEXT NOT NULL CHECK (length(trim(identity_check_note)) BETWEEN 10 AND 1000),
  accepted_by_admin_user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  accepted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  review_due_at TIMESTAMPTZ NOT NULL DEFAULT (now() + interval '90 days'),
  revoked_by_admin_user_id UUID REFERENCES auth.users(id) ON DELETE RESTRICT,
  revoked_at TIMESTAMPTZ,
  revocation_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (contact_email IS NOT NULL OR contact_phone IS NOT NULL),
  CHECK ((revoked_at IS NULL AND revoked_by_admin_user_id IS NULL AND revocation_reason IS NULL)
    OR (revoked_at IS NOT NULL AND revoked_by_admin_user_id IS NOT NULL AND length(trim(COALESCE(revocation_reason,''))) BETWEEN 10 AND 1000))
);
CREATE UNIQUE INDEX IF NOT EXISTS supplier_one_active_pilot_acceptance_idx
  ON public.supplier_pilot_acceptances(supplier_id) WHERE revoked_at IS NULL;

ALTER TABLE public.marketplace_merchant_pilot_acceptances ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.supplier_pilot_acceptances ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.marketplace_merchant_pilot_acceptances, public.supplier_pilot_acceptances
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.marketplace_merchant_pilot_acceptances, public.supplier_pilot_acceptances TO service_role;

CREATE OR REPLACE FUNCTION public.record_marketplace_merchant_pilot_acceptance(
  p_admin_user_id UUID, p_admin_role_snapshot TEXT, p_merchant_id UUID,
  p_terms_version TEXT, p_contact_name TEXT, p_contact_title TEXT,
  p_contact_email TEXT, p_contact_phone TEXT, p_acceptance_channel TEXT,
  p_evidence_reference TEXT, p_identity_check_method TEXT, p_identity_check_note TEXT,
  p_request_id TEXT DEFAULT NULL
) RETURNS TABLE(acceptance_id UUID, acceptance_reference TEXT, merchant_id UUID, verification_level TEXT, review_due_at TIMESTAMPTZ)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_merchant public.marketplace_merchants%ROWTYPE; v_acceptance public.marketplace_merchant_pilot_acceptances%ROWTYPE;
BEGIN
  IF p_admin_user_id IS NULL OR p_merchant_id IS NULL OR p_admin_role_snapshot IS NULL
    OR p_terms_version IS DISTINCT FROM 'rewario-pilot-terms-v1'
    OR p_contact_name IS NULL OR length(trim(p_contact_name)) NOT BETWEEN 2 AND 150
    OR (nullif(trim(p_contact_email),'') IS NULL AND nullif(trim(p_contact_phone),'') IS NULL)
    OR p_acceptance_channel IS NULL OR p_acceptance_channel NOT IN ('email','whatsapp','phone','in_person','web_form')
    OR p_identity_check_method IS NULL OR p_identity_check_method NOT IN ('phone','email','website','in_person','known_referral','basic_document')
    OR p_identity_check_note IS NULL OR length(trim(p_identity_check_note)) NOT BETWEEN 10 AND 1000
    OR (p_evidence_reference IS NOT NULL AND length(trim(p_evidence_reference)) NOT BETWEEN 1 AND 500)
  THEN RAISE EXCEPTION 'Invalid merchant pilot acceptance.' USING ERRCODE='22023'; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.user_roles ur JOIN public.role_permissions rp ON rp.role_key=ur.role_key
    WHERE ur.user_id=p_admin_user_id AND ur.scope_type='global' AND ur.scope_id='*'
      AND rp.permission_key='manage_marketplace_agreements'
  ) AND NOT EXISTS (
    SELECT 1 FROM public.user_permissions up WHERE up.user_id=p_admin_user_id
      AND up.permission_key='manage_marketplace_agreements' AND up.scope_type='global' AND up.scope_id='*'
      AND (up.expires_at IS NULL OR up.expires_at>now())
  ) THEN RAISE EXCEPTION 'Not authorised to record merchant pilot acceptance.' USING ERRCODE='42501'; END IF;
  SELECT * INTO v_merchant FROM public.marketplace_merchants WHERE id=p_merchant_id FOR UPDATE;
  IF NOT FOUND OR v_merchant.merchant_status NOT IN ('pending','inactive')
    OR v_merchant.verification_status IN ('rejected','suspended')
    OR v_merchant.agreement_status IN ('expired','terminated')
  THEN RAISE EXCEPTION 'Merchant is not eligible for pilot participation.' USING ERRCODE='22023'; END IF;
  IF EXISTS (SELECT 1 FROM public.marketplace_merchant_agreements a WHERE a.merchant_id=p_merchant_id
    AND a.agreement_status IN ('issued','signed_copy_received','signed'))
  THEN RAISE EXCEPTION 'A formal merchant agreement is already in progress or active.' USING ERRCODE='22023'; END IF;
  IF EXISTS (SELECT 1 FROM public.marketplace_merchant_pilot_acceptances a WHERE a.merchant_id=p_merchant_id AND a.revoked_at IS NULL)
  THEN RAISE EXCEPTION 'An active pilot acceptance already exists for this merchant.' USING ERRCODE='23505'; END IF;
  INSERT INTO public.marketplace_merchant_pilot_acceptances(
    merchant_id,terms_version,contact_name,contact_title,contact_email,contact_phone,
    acceptance_channel,evidence_reference,identity_check_method,identity_check_note,accepted_by_admin_user_id
  ) VALUES (
    p_merchant_id,p_terms_version,trim(p_contact_name),nullif(trim(p_contact_title),''),nullif(lower(trim(p_contact_email)),''),
    nullif(trim(p_contact_phone),''),p_acceptance_channel,nullif(trim(p_evidence_reference),''),
    p_identity_check_method,trim(p_identity_check_note),p_admin_user_id
  ) RETURNING * INTO v_acceptance;
  UPDATE public.marketplace_merchants SET verification_status='verified',verification_level='pilot_basic',agreement_status='signed'
    WHERE id=p_merchant_id RETURNING * INTO v_merchant;
  UPDATE public.marketplace_merchant_verification_cases
    SET case_status='approved',decided_at=now(),decision_admin_user_id=p_admin_user_id,
      decision_reason_code='pilot_basic_accepted',private_review_summary='Proportionate pilot checks recorded; this is not standard or enhanced due diligence.'
    WHERE merchant_id=p_merchant_id AND case_status IN ('opened','awaiting_evidence','under_review');
  PERFORM public.record_admin_activity(
    p_admin_user_id,p_admin_role_snapshot,jsonb_build_object('scope_type','global','scope_id','*'),
    'approve','merchant_governance','merchant_pilot_acceptance',v_acceptance.id::text,TRUE,NULL,
    'Recorded proportionate basic checks and the merchant''s acceptance of Rewario pilot participation terms.',
    jsonb_build_object('verification_status',v_merchant.verification_status,'verification_level','standard','agreement_status','not_signed'),
    jsonb_build_object('verification_status','verified','verification_level','pilot_basic','agreement_status','signed'),
    p_request_id,NULL,jsonb_build_object('merchant_id',p_merchant_id,'terms_version',p_terms_version,'acceptance_channel',p_acceptance_channel,'identity_check_method',p_identity_check_method)
  );
  RETURN QUERY SELECT v_acceptance.id,v_acceptance.acceptance_reference,p_merchant_id,'pilot_basic'::TEXT,v_acceptance.review_due_at;
END;
$$;

CREATE OR REPLACE FUNCTION public.record_supplier_pilot_acceptance(
  p_admin_user_id UUID, p_admin_role_snapshot TEXT, p_supplier_id UUID,
  p_terms_version TEXT, p_contact_name TEXT, p_contact_title TEXT,
  p_contact_email TEXT, p_contact_phone TEXT, p_acceptance_channel TEXT,
  p_evidence_reference TEXT, p_identity_check_method TEXT, p_identity_check_note TEXT,
  p_request_id TEXT DEFAULT NULL
) RETURNS TABLE(acceptance_id UUID, acceptance_reference TEXT, supplier_id UUID, verification_level TEXT, review_due_at TIMESTAMPTZ)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_supplier public.suppliers%ROWTYPE; v_acceptance public.supplier_pilot_acceptances%ROWTYPE;
BEGIN
  IF p_admin_user_id IS NULL OR p_supplier_id IS NULL OR p_admin_role_snapshot IS NULL
    OR p_terms_version <> 'rewario-pilot-terms-v1'
    OR p_contact_name IS NULL OR length(trim(p_contact_name)) NOT BETWEEN 2 AND 150
    OR (p_contact_email IS NULL AND p_contact_phone IS NULL)
    OR p_acceptance_channel NOT IN ('email','whatsapp','phone','in_person','web_form')
    OR p_identity_check_method NOT IN ('phone','email','website','in_person','known_referral','basic_document')
    OR p_identity_check_note IS NULL OR length(trim(p_identity_check_note)) NOT BETWEEN 10 AND 1000
    OR (p_evidence_reference IS NOT NULL AND length(trim(p_evidence_reference)) NOT BETWEEN 1 AND 500)
  THEN RAISE EXCEPTION 'Invalid supplier pilot acceptance.' USING ERRCODE='22023'; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.user_roles ur JOIN public.role_permissions rp ON rp.role_key=ur.role_key
    WHERE ur.user_id=p_admin_user_id AND ur.scope_type='global' AND ur.scope_id='*'
      AND rp.permission_key='manage_supplier_agreements'
  ) AND NOT EXISTS (
    SELECT 1 FROM public.user_permissions up WHERE up.user_id=p_admin_user_id
      AND up.permission_key='manage_supplier_agreements' AND up.scope_type='global' AND up.scope_id='*'
      AND (up.expires_at IS NULL OR up.expires_at>now())
  ) THEN RAISE EXCEPTION 'Not authorised to record supplier pilot acceptance.' USING ERRCODE='42501'; END IF;
  SELECT * INTO v_supplier FROM public.suppliers WHERE id=p_supplier_id FOR UPDATE;
  IF NOT FOUND OR v_supplier.supplier_status NOT IN ('pending','inactive')
    OR v_supplier.verification_status IN ('rejected','suspended')
    OR v_supplier.agreement_status IN ('expired','terminated')
  THEN RAISE EXCEPTION 'Supplier is not eligible for pilot participation.' USING ERRCODE='22023'; END IF;
  IF EXISTS (SELECT 1 FROM public.supplier_agreements a WHERE a.supplier_id=p_supplier_id
    AND a.agreement_status IN ('issued','signed_copy_received','signed'))
  THEN RAISE EXCEPTION 'A formal supplier agreement is already in progress or active.' USING ERRCODE='22023'; END IF;
  IF EXISTS (SELECT 1 FROM public.supplier_pilot_acceptances a WHERE a.supplier_id=p_supplier_id AND a.revoked_at IS NULL)
  THEN RAISE EXCEPTION 'An active pilot acceptance already exists for this supplier.' USING ERRCODE='23505'; END IF;
  INSERT INTO public.supplier_pilot_acceptances(
    supplier_id,terms_version,contact_name,contact_title,contact_email,contact_phone,
    acceptance_channel,evidence_reference,identity_check_method,identity_check_note,accepted_by_admin_user_id
  ) VALUES (
    p_supplier_id,p_terms_version,trim(p_contact_name),nullif(trim(p_contact_title),''),nullif(lower(trim(p_contact_email)),''),
    nullif(trim(p_contact_phone),''),p_acceptance_channel,nullif(trim(p_evidence_reference),''),
    p_identity_check_method,trim(p_identity_check_note),p_admin_user_id
  ) RETURNING * INTO v_acceptance;
  UPDATE public.suppliers SET verification_status='verified',verification_level='pilot_basic',agreement_status='signed'
    WHERE id=p_supplier_id RETURNING * INTO v_supplier;
  UPDATE public.supplier_verification_cases
    SET case_status='verified',decided_by=p_admin_user_id,decided_at=now(),
      decision_reason='pilot_basic_accepted: proportionate basic checks only; not standard or enhanced due diligence.'
    WHERE supplier_id=p_supplier_id AND case_status IN ('opened','submitted','under_review');
  PERFORM public.record_admin_activity(
    p_admin_user_id,p_admin_role_snapshot,jsonb_build_object('scope_type','global','scope_id','*'),
    'approve','supplier_governance','supplier_pilot_acceptance',v_acceptance.id::text,TRUE,NULL,
    'Recorded proportionate basic checks and the supplier''s acceptance of Rewario pilot participation terms.',
    jsonb_build_object('verification_status',v_supplier.verification_status,'verification_level','standard','agreement_status','not_signed'),
    jsonb_build_object('verification_status','verified','verification_level','pilot_basic','agreement_status','signed'),
    p_request_id,NULL,jsonb_build_object('supplier_id',p_supplier_id,'terms_version',p_terms_version,'acceptance_channel',p_acceptance_channel,'identity_check_method',p_identity_check_method)
  );
  RETURN QUERY SELECT v_acceptance.id,v_acceptance.acceptance_reference,p_supplier_id,'pilot_basic'::TEXT,v_acceptance.review_due_at;
END;
$$;

CREATE OR REPLACE FUNCTION public.activate_marketplace_merchant_atomic(
  p_admin_user_id UUID,p_admin_role_snapshot TEXT,p_merchant_id UUID,p_request_id TEXT DEFAULT NULL
) RETURNS TABLE(merchant_id UUID,merchant_reference TEXT,merchant_status TEXT,agreement_reference TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_merchant public.marketplace_merchants%ROWTYPE; v_agreement public.marketplace_merchant_agreements%ROWTYPE;
  v_pilot public.marketplace_merchant_pilot_acceptances%ROWTYPE; v_reference TEXT;
BEGIN
  IF p_admin_user_id IS NULL OR p_merchant_id IS NULL OR p_admin_role_snapshot IS NULL OR length(trim(p_admin_role_snapshot))=0
  THEN RAISE EXCEPTION 'Invalid merchant activation request.' USING ERRCODE='22023'; END IF;
  SELECT * INTO v_merchant FROM public.marketplace_merchants WHERE id=p_merchant_id FOR UPDATE;
  IF NOT FOUND OR v_merchant.verification_status<>'verified' OR v_merchant.agreement_status<>'signed'
    OR v_merchant.merchant_status NOT IN ('pending','inactive')
  THEN RAISE EXCEPTION 'Merchant has not satisfied verification, participation and account-state gates.' USING ERRCODE='22023'; END IF;
  SELECT * INTO v_agreement FROM public.marketplace_merchant_agreements a
    WHERE a.merchant_id=v_merchant.id AND a.agreement_status='signed'
    ORDER BY a.issued_at DESC LIMIT 1 FOR UPDATE;
  IF FOUND AND (v_agreement.expires_at IS NOT NULL AND v_agreement.expires_at<=now() OR v_agreement.verified_by_admin_user_id IS NULL)
  THEN RAISE EXCEPTION 'The formal agreement is expired or not independently verified.' USING ERRCODE='22023'; END IF;
  IF NOT FOUND THEN
    SELECT * INTO v_pilot FROM public.marketplace_merchant_pilot_acceptances p
      WHERE p.merchant_id=v_merchant.id AND p.revoked_at IS NULL ORDER BY p.accepted_at DESC LIMIT 1 FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'A current signed agreement or active pilot acceptance is required.' USING ERRCODE='22023'; END IF;
    IF p_admin_user_id=v_pilot.accepted_by_admin_user_id THEN
      RAISE EXCEPTION 'The staff member who recorded pilot acceptance cannot activate the merchant.' USING ERRCODE='42501'; END IF;
    v_reference:=v_pilot.acceptance_reference;
  ELSE
    IF p_admin_user_id IN (v_agreement.issued_by_admin_user_id,v_agreement.signed_copy_uploaded_by_admin_user_id) THEN
      RAISE EXCEPTION 'Agreement issuer or signed-copy uploader cannot activate the merchant.' USING ERRCODE='42501'; END IF;
    v_reference:=v_agreement.agreement_reference;
  END IF;
  UPDATE public.marketplace_merchants SET merchant_status='active' WHERE id=v_merchant.id RETURNING * INTO v_merchant;
  PERFORM public.record_admin_activity(p_admin_user_id,p_admin_role_snapshot,jsonb_build_object('scope_type','global','scope_id','*'),
    'approve','merchant_governance','merchant',v_merchant.id::text,TRUE,NULL,
    'Activated a verified merchant under a current formal agreement or supervised pilot acceptance.',
    jsonb_build_object('merchant_status','pending','verification_level',v_merchant.verification_level),
    jsonb_build_object('merchant_status','active','verification_status',v_merchant.verification_status,'agreement_reference',v_reference),
    p_request_id,NULL,jsonb_build_object('agreement_reference',v_reference));
  RETURN QUERY SELECT v_merchant.id,v_merchant.merchant_reference,v_merchant.merchant_status,v_reference;
END;
$$;

CREATE OR REPLACE FUNCTION public.activate_supplier_atomic(
  p_admin_user_id UUID,p_admin_role_snapshot TEXT,p_supplier_id UUID,p_request_id TEXT DEFAULT NULL
) RETURNS TABLE(supplier_id UUID,supplier_reference TEXT,supplier_status TEXT,agreement_reference TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_supplier public.suppliers%ROWTYPE; v_agreement public.supplier_agreements%ROWTYPE;
  v_pilot public.supplier_pilot_acceptances%ROWTYPE; v_reference TEXT;
BEGIN
  IF p_admin_user_id IS NULL OR p_supplier_id IS NULL OR p_admin_role_snapshot IS NULL OR length(trim(p_admin_role_snapshot))=0
  THEN RAISE EXCEPTION 'Invalid supplier activation request.' USING ERRCODE='22023'; END IF;
  SELECT * INTO v_supplier FROM public.suppliers WHERE id=p_supplier_id FOR UPDATE;
  IF NOT FOUND OR v_supplier.verification_status<>'verified' OR v_supplier.agreement_status<>'signed'
    OR v_supplier.supplier_status NOT IN ('pending','inactive')
  THEN RAISE EXCEPTION 'Supplier has not satisfied verification, participation and account-state gates.' USING ERRCODE='22023'; END IF;
  SELECT * INTO v_agreement FROM public.supplier_agreements a
    WHERE a.supplier_id=v_supplier.id AND a.agreement_status='signed'
    ORDER BY a.issued_at DESC LIMIT 1 FOR UPDATE;
  IF FOUND AND (v_agreement.expires_at IS NOT NULL AND v_agreement.expires_at<=now() OR v_agreement.verified_by_admin_user_id IS NULL)
  THEN RAISE EXCEPTION 'The formal agreement is expired or not independently verified.' USING ERRCODE='22023'; END IF;
  IF NOT FOUND THEN
    SELECT * INTO v_pilot FROM public.supplier_pilot_acceptances p
      WHERE p.supplier_id=v_supplier.id AND p.revoked_at IS NULL ORDER BY p.accepted_at DESC LIMIT 1 FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'A current signed agreement or active pilot acceptance is required.' USING ERRCODE='22023'; END IF;
    IF p_admin_user_id=v_pilot.accepted_by_admin_user_id THEN
      RAISE EXCEPTION 'The staff member who recorded pilot acceptance cannot activate the supplier.' USING ERRCODE='42501'; END IF;
    v_reference:=v_pilot.acceptance_reference;
  ELSE
    IF p_admin_user_id IN (v_agreement.issued_by_admin_user_id,v_agreement.signed_copy_uploaded_by_admin_user_id) THEN
      RAISE EXCEPTION 'Agreement issuer or signed-copy uploader cannot activate the supplier.' USING ERRCODE='42501'; END IF;
    v_reference:=v_agreement.agreement_reference;
  END IF;
  UPDATE public.suppliers SET supplier_status='active' WHERE id=v_supplier.id RETURNING * INTO v_supplier;
  PERFORM public.record_admin_activity(p_admin_user_id,p_admin_role_snapshot,jsonb_build_object('scope_type','global','scope_id','*'),
    'approve','supplier_governance','supplier',v_supplier.id::text,TRUE,NULL,
    'Activated a verified supplier under a current formal agreement or supervised pilot acceptance.',
    jsonb_build_object('supplier_status','pending','verification_level',v_supplier.verification_level),
    jsonb_build_object('supplier_status','active','verification_status',v_supplier.verification_status,'agreement_reference',v_reference),
    p_request_id,NULL,jsonb_build_object('agreement_reference',v_reference));
  RETURN QUERY SELECT v_supplier.id,v_supplier.supplier_reference,v_supplier.supplier_status,v_reference;
END;
$$;

REVOKE ALL ON FUNCTION public.record_marketplace_merchant_pilot_acceptance(UUID,TEXT,UUID,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.record_supplier_pilot_acceptance(UUID,TEXT,UUID,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.record_marketplace_merchant_pilot_acceptance(UUID,TEXT,UUID,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.record_supplier_pilot_acceptance(UUID,TEXT,UUID,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.activate_marketplace_merchant_atomic(UUID,TEXT,UUID,TEXT) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.activate_marketplace_merchant_atomic(UUID,TEXT,UUID,TEXT) TO service_role;
REVOKE ALL ON FUNCTION public.activate_supplier_atomic(UUID,TEXT,UUID,TEXT) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.activate_supplier_atomic(UUID,TEXT,UUID,TEXT) TO service_role;


-- Pilot participants remain staff-supervised. Portal access is a later progression benefit.
CREATE OR REPLACE FUNCTION private.block_pilot_merchant_portal_access()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $
BEGIN
  IF EXISTS (SELECT 1 FROM public.marketplace_merchants m
    WHERE m.id=NEW.merchant_id AND m.verification_level='pilot_basic') THEN
    RAISE EXCEPTION 'Pilot merchants remain staff-supervised and cannot receive merchant portal memberships yet.' USING ERRCODE='42501';
  END IF;
  RETURN NEW;
END;
$;
CREATE OR REPLACE FUNCTION private.block_pilot_supplier_portal_access()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $
BEGIN
  IF EXISTS (SELECT 1 FROM public.suppliers s
    WHERE s.id=NEW.supplier_id AND s.verification_level='pilot_basic') THEN
    RAISE EXCEPTION 'Pilot suppliers remain staff-supervised and cannot receive supplier portal memberships yet.' USING ERRCODE='42501';
  END IF;
  RETURN NEW;
END;
$;
REVOKE ALL ON FUNCTION private.block_pilot_merchant_portal_access() FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION private.block_pilot_supplier_portal_access() FROM PUBLIC,anon,authenticated,service_role;

DROP TRIGGER IF EXISTS block_pilot_merchant_membership_insert ON public.marketplace_merchant_memberships;
CREATE TRIGGER block_pilot_merchant_membership_insert
  BEFORE INSERT ON public.marketplace_merchant_memberships
  FOR EACH ROW EXECUTE FUNCTION private.block_pilot_merchant_portal_access();
DROP TRIGGER IF EXISTS block_pilot_merchant_invitation_insert ON public.marketplace_merchant_invitations;
CREATE TRIGGER block_pilot_merchant_invitation_insert
  BEFORE INSERT ON public.marketplace_merchant_invitations
  FOR EACH ROW EXECUTE FUNCTION private.block_pilot_merchant_portal_access();
DROP TRIGGER IF EXISTS block_pilot_supplier_membership_insert ON public.supplier_members;
CREATE TRIGGER block_pilot_supplier_membership_insert
  BEFORE INSERT ON public.supplier_members
  FOR EACH ROW EXECUTE FUNCTION private.block_pilot_supplier_portal_access();
DROP TRIGGER IF EXISTS block_pilot_supplier_invitation_insert ON public.supplier_member_invitations;
CREATE TRIGGER block_pilot_supplier_invitation_insert
  BEFORE INSERT ON public.supplier_member_invitations
  FOR EACH ROW EXECUTE FUNCTION private.block_pilot_supplier_portal_access();


ALTER TABLE public.partner_service_providers
  ADD COLUMN IF NOT EXISTS verification_level TEXT NOT NULL DEFAULT 'standard'
    CHECK (verification_level IN ('pilot_basic','standard','enhanced'));

-- Service providers use the existing lightweight commercial-agreement model;
-- this acceptance record supplies the same auditable pilot consent and basic-check trail.
CREATE TABLE IF NOT EXISTS public.partner_service_provider_pilot_acceptances (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  acceptance_reference TEXT NOT NULL UNIQUE DEFAULT ('PSA-' || upper(substr(gen_random_uuid()::text,1,12))),
  provider_id UUID NOT NULL REFERENCES public.partner_service_providers(id) ON DELETE RESTRICT,
  agreement_id UUID REFERENCES public.partner_service_agreements(id) ON DELETE RESTRICT,
  terms_version TEXT NOT NULL CHECK (terms_version='rewario-pilot-terms-v1'),
  contact_name TEXT NOT NULL CHECK (length(trim(contact_name)) BETWEEN 2 AND 150),
  contact_title TEXT,
  contact_email TEXT,
  contact_phone TEXT,
  acceptance_channel TEXT NOT NULL CHECK (acceptance_channel IN ('email','whatsapp','phone','in_person','web_form')),
  evidence_reference TEXT CHECK (evidence_reference IS NULL OR length(trim(evidence_reference)) BETWEEN 1 AND 500),
  identity_check_method TEXT NOT NULL CHECK (identity_check_method IN ('phone','email','website','in_person','known_referral','basic_document')),
  identity_check_note TEXT NOT NULL CHECK (length(trim(identity_check_note)) BETWEEN 10 AND 1000),
  accepted_by_admin_user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  accepted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  review_due_at TIMESTAMPTZ NOT NULL DEFAULT (now() + interval '90 days'),
  revoked_by_admin_user_id UUID REFERENCES auth.users(id) ON DELETE RESTRICT,
  revoked_at TIMESTAMPTZ,
  revocation_reason TEXT,
  CHECK (nullif(trim(contact_email),'') IS NOT NULL OR nullif(trim(contact_phone),'') IS NOT NULL),
  CHECK ((revoked_at IS NULL AND revoked_by_admin_user_id IS NULL AND revocation_reason IS NULL)
    OR (revoked_at IS NOT NULL AND revoked_by_admin_user_id IS NOT NULL AND length(trim(COALESCE(revocation_reason,''))) BETWEEN 10 AND 1000))
);
CREATE UNIQUE INDEX IF NOT EXISTS partner_provider_one_active_pilot_acceptance_idx
  ON public.partner_service_provider_pilot_acceptances(provider_id) WHERE revoked_at IS NULL;
ALTER TABLE public.partner_service_provider_pilot_acceptances ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.partner_service_provider_pilot_acceptances FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON TABLE public.partner_service_provider_pilot_acceptances TO service_role;

CREATE OR REPLACE FUNCTION public.record_partner_service_provider_pilot_acceptance(
  p_admin_user_id UUID,p_provider_id UUID,p_terms_version TEXT,p_contact_name TEXT,p_contact_title TEXT,
  p_contact_email TEXT,p_contact_phone TEXT,p_acceptance_channel TEXT,p_evidence_reference TEXT,
  p_identity_check_method TEXT,p_identity_check_note TEXT,p_request_id TEXT DEFAULT NULL
) RETURNS TABLE(acceptance_id UUID,acceptance_reference TEXT,provider_id UUID,agreement_id UUID,review_due_at TIMESTAMPTZ)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $
DECLARE v_provider public.partner_service_providers%ROWTYPE; v_acceptance public.partner_service_provider_pilot_acceptances%ROWTYPE;
  v_agreement public.partner_service_agreements%ROWTYPE; v_reference TEXT;
BEGIN
  IF p_admin_user_id IS NULL OR p_provider_id IS NULL OR p_terms_version IS DISTINCT FROM 'rewario-pilot-terms-v1'
    OR p_contact_name IS NULL OR length(trim(p_contact_name)) NOT BETWEEN 2 AND 150
    OR (nullif(trim(p_contact_email),'') IS NULL AND nullif(trim(p_contact_phone),'') IS NULL)
    OR p_acceptance_channel IS NULL OR p_acceptance_channel NOT IN ('email','whatsapp','phone','in_person','web_form')
    OR p_identity_check_method IS NULL OR p_identity_check_method NOT IN ('phone','email','website','in_person','known_referral','basic_document')
    OR p_identity_check_note IS NULL OR length(trim(p_identity_check_note)) NOT BETWEEN 10 AND 1000
    OR (p_evidence_reference IS NOT NULL AND length(trim(p_evidence_reference)) NOT BETWEEN 1 AND 500)
  THEN RAISE EXCEPTION 'Invalid partner pilot acceptance.' USING ERRCODE='22023'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.user_roles ur WHERE ur.user_id=p_admin_user_id
    AND ur.role_key='super_admin' AND ur.scope_type='global' AND ur.scope_id='*')
  THEN RAISE EXCEPTION 'Only the Global Super Admin may record partner pilot acceptance.' USING ERRCODE='42501'; END IF;
  SELECT * INTO v_provider FROM public.partner_service_providers WHERE id=p_provider_id FOR UPDATE;
  IF NOT FOUND OR v_provider.provider_status NOT IN ('pending_review','approved','inactive')
    OR v_provider.verification_status IN ('failed','expired')
  THEN RAISE EXCEPTION 'Partner provider is not eligible for pilot participation.' USING ERRCODE='22023'; END IF;
  IF EXISTS (SELECT 1 FROM public.partner_service_agreements a WHERE a.provider_id=p_provider_id AND a.agreement_status='active')
  THEN RAISE EXCEPTION 'An active partner commercial agreement already exists for this provider.' USING ERRCODE='22023'; END IF;
  IF EXISTS (SELECT 1 FROM public.partner_service_provider_pilot_acceptances a WHERE a.provider_id=p_provider_id AND a.revoked_at IS NULL)
  THEN RAISE EXCEPTION 'An active pilot acceptance already exists for this provider.' USING ERRCODE='23505'; END IF;
  UPDATE public.partner_service_provider_contacts SET is_primary=FALSE
    WHERE provider_id=p_provider_id AND is_primary=TRUE;
  INSERT INTO public.partner_service_provider_contacts(provider_id,contact_name,job_title,email,phone,contact_type,is_primary,is_active)
  VALUES(p_provider_id,trim(p_contact_name),nullif(trim(p_contact_title),''),nullif(lower(trim(p_contact_email)),''),nullif(trim(p_contact_phone),''),'general',TRUE,TRUE);
  v_reference:='RWP-' || upper(substr(gen_random_uuid()::text,1,12));
  INSERT INTO public.partner_service_agreements(
    provider_id,agreement_reference,agreement_type,agreement_status,effective_from,approved_by,approved_at,
    internal_notes,commercial_terms
  ) VALUES (
    p_provider_id,v_reference,'other','active',current_date,p_admin_user_id,now(),
    'Supervised pilot participation terms accepted through recorded contact confirmation.',
    jsonb_build_object('participation_tier','pilot','terms_version',p_terms_version,'acceptance_channel',p_acceptance_channel,
      'contact_name',trim(p_contact_name),'contact_title',nullif(trim(p_contact_title),''),
      'contact_email',nullif(lower(trim(p_contact_email)),''),'contact_phone',nullif(trim(p_contact_phone),''),
      'evidence_reference',nullif(trim(p_evidence_reference),''),'identity_check_method',p_identity_check_method,
      'identity_check_note',trim(p_identity_check_note),'review_due_at',now()+interval '90 days')
  ) RETURNING * INTO v_agreement;
  INSERT INTO public.partner_service_provider_pilot_acceptances(
    provider_id,agreement_id,terms_version,contact_name,contact_title,contact_email,contact_phone,
    acceptance_channel,evidence_reference,identity_check_method,identity_check_note,accepted_by_admin_user_id
  ) VALUES (
    p_provider_id,v_agreement.id,p_terms_version,trim(p_contact_name),nullif(trim(p_contact_title),''),
    nullif(lower(trim(p_contact_email)),''),nullif(trim(p_contact_phone),''),p_acceptance_channel,
    nullif(trim(p_evidence_reference),''),p_identity_check_method,trim(p_identity_check_note),p_admin_user_id
  ) RETURNING * INTO v_acceptance;
  UPDATE public.partner_service_agreements
    SET commercial_terms=commercial_terms || jsonb_build_object('pilot_acceptance_id',v_acceptance.id)
    WHERE id=v_agreement.id;
  -- Existing offers do not go live merely because the provider accepted pilot terms.
  UPDATE public.partner_service_offers SET offer_status='paused',updated_at=now()
    WHERE provider_id=p_provider_id AND offer_status='published';
  UPDATE public.partner_service_providers SET provider_status='active',verification_status='verified',verification_level='pilot_basic',
    approved_at=now(),approved_by=p_admin_user_id WHERE id=p_provider_id RETURNING * INTO v_provider;
  PERFORM public.record_admin_activity(p_admin_user_id,'super_admin',jsonb_build_object('scope_type','global','scope_id','*'),
    'approve','partner_governance','partner_service_provider_pilot_acceptance',v_acceptance.id::text,TRUE,NULL,
    'Activated a service provider for supervised pilot participation after recorded contact consent and proportionate basic checks.',
    jsonb_build_object('provider_status',v_provider.provider_status,'verification_status','pending_review'),
    jsonb_build_object('provider_status','active','verification_status','verified','agreement_reference',v_agreement.agreement_reference),
    p_request_id,NULL,jsonb_build_object('provider_id',p_provider_id,'terms_version',p_terms_version,'acceptance_channel',p_acceptance_channel));
  RETURN QUERY SELECT v_acceptance.id,v_acceptance.acceptance_reference,p_provider_id,v_agreement.id,v_acceptance.review_due_at;
END;
$;
REVOKE ALL ON FUNCTION public.record_partner_service_provider_pilot_acceptance(UUID,UUID,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.record_partner_service_provider_pilot_acceptance(UUID,UUID,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT) TO service_role;


CREATE OR REPLACE FUNCTION public.revoke_marketplace_merchant_pilot_acceptance(
  p_admin_user_id UUID,p_admin_role_snapshot TEXT,p_acceptance_id UUID,p_reason TEXT,p_request_id TEXT DEFAULT NULL
) RETURNS TABLE(acceptance_id UUID,merchant_id UUID,merchant_status TEXT,verification_level TEXT,agreement_status TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $
DECLARE v_acceptance public.marketplace_merchant_pilot_acceptances%ROWTYPE; v_merchant public.marketplace_merchants%ROWTYPE;
BEGIN
  IF p_admin_user_id IS NULL OR p_acceptance_id IS NULL OR p_admin_role_snapshot IS NULL
    OR p_reason IS NULL OR length(trim(p_reason)) NOT BETWEEN 10 AND 1000
  THEN RAISE EXCEPTION 'A pilot acceptance and a clear progression reason are required.' USING ERRCODE='22023'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.user_roles ur JOIN public.role_permissions rp ON rp.role_key=ur.role_key
    WHERE ur.user_id=p_admin_user_id AND ur.scope_type='global' AND ur.scope_id='*'
      AND rp.permission_key='manage_marketplace_agreements')
    AND NOT EXISTS (SELECT 1 FROM public.user_permissions up WHERE up.user_id=p_admin_user_id
      AND up.permission_key='manage_marketplace_agreements' AND up.scope_type='global' AND up.scope_id='*'
      AND (up.expires_at IS NULL OR up.expires_at>now()))
  THEN RAISE EXCEPTION 'Not authorised to progress this merchant.' USING ERRCODE='42501'; END IF;
  SELECT * INTO v_acceptance FROM public.marketplace_merchant_pilot_acceptances WHERE id=p_acceptance_id FOR UPDATE;
  IF NOT FOUND OR v_acceptance.revoked_at IS NOT NULL THEN RAISE EXCEPTION 'Active merchant pilot acceptance not found.' USING ERRCODE='22023'; END IF;
  SELECT * INTO v_merchant FROM public.marketplace_merchants WHERE id=v_acceptance.merchant_id FOR UPDATE;
  UPDATE public.marketplace_merchant_pilot_acceptances SET revoked_by_admin_user_id=p_admin_user_id,revoked_at=now(),revocation_reason=trim(p_reason)
    WHERE id=v_acceptance.id RETURNING * INTO v_acceptance;
  UPDATE public.marketplace_merchants SET verification_status='pending',verification_level='standard',agreement_status='not_signed',
    merchant_status=CASE WHEN merchant_status='active' THEN 'inactive' ELSE merchant_status END
    WHERE id=v_merchant.id RETURNING * INTO v_merchant;
  UPDATE public.marketplace_merchant_verification_cases
    SET case_status='closed',decided_at=NULL,decision_admin_user_id=NULL,decision_reason_code=NULL,
      private_review_summary='Pilot participation ended; standard verification is required.'
    WHERE merchant_id=v_merchant.id AND case_status='approved';
  INSERT INTO public.marketplace_merchant_verification_cases(
    merchant_id,case_reference,case_status,opened_by_admin_user_id
  ) VALUES (
    v_merchant.id,'MVC-'||upper(substr(replace(gen_random_uuid()::text,'-',''),1,12)),'opened',p_admin_user_id
  );
  PERFORM public.record_admin_activity(p_admin_user_id,p_admin_role_snapshot,jsonb_build_object('scope_type','global','scope_id','*'),
    'update','merchant_governance','merchant_pilot_acceptance',v_acceptance.id::text,TRUE,NULL,
    'Moved a pilot merchant into the standard verification and agreement pathway.',
    jsonb_build_object('verification_level','pilot_basic','merchant_status','active','agreement_status','signed'),
    jsonb_build_object('verification_level','standard','verification_status','pending','merchant_status',v_merchant.merchant_status,'agreement_status','not_signed'),
    p_request_id,NULL,jsonb_build_object('merchant_id',v_merchant.id,'reason',trim(p_reason)));
  RETURN QUERY SELECT v_acceptance.id,v_merchant.id,v_merchant.merchant_status,v_merchant.verification_level,v_merchant.agreement_status;
END;
$;

CREATE OR REPLACE FUNCTION public.revoke_supplier_pilot_acceptance(
  p_admin_user_id UUID,p_admin_role_snapshot TEXT,p_acceptance_id UUID,p_reason TEXT,p_request_id TEXT DEFAULT NULL
) RETURNS TABLE(acceptance_id UUID,supplier_id UUID,supplier_status TEXT,verification_level TEXT,agreement_status TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $
DECLARE v_acceptance public.supplier_pilot_acceptances%ROWTYPE; v_supplier public.suppliers%ROWTYPE;
BEGIN
  IF p_admin_user_id IS NULL OR p_acceptance_id IS NULL OR p_admin_role_snapshot IS NULL
    OR p_reason IS NULL OR length(trim(p_reason)) NOT BETWEEN 10 AND 1000
  THEN RAISE EXCEPTION 'A pilot acceptance and a clear progression reason are required.' USING ERRCODE='22023'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.user_roles ur JOIN public.role_permissions rp ON rp.role_key=ur.role_key
    WHERE ur.user_id=p_admin_user_id AND ur.scope_type='global' AND ur.scope_id='*'
      AND rp.permission_key='manage_supplier_agreements')
    AND NOT EXISTS (SELECT 1 FROM public.user_permissions up WHERE up.user_id=p_admin_user_id
      AND up.permission_key='manage_supplier_agreements' AND up.scope_type='global' AND up.scope_id='*'
      AND (up.expires_at IS NULL OR up.expires_at>now()))
  THEN RAISE EXCEPTION 'Not authorised to progress this supplier.' USING ERRCODE='42501'; END IF;
  SELECT * INTO v_acceptance FROM public.supplier_pilot_acceptances WHERE id=p_acceptance_id FOR UPDATE;
  IF NOT FOUND OR v_acceptance.revoked_at IS NOT NULL THEN RAISE EXCEPTION 'Active supplier pilot acceptance not found.' USING ERRCODE='22023'; END IF;
  SELECT * INTO v_supplier FROM public.suppliers WHERE id=v_acceptance.supplier_id FOR UPDATE;
  UPDATE public.supplier_pilot_acceptances SET revoked_by_admin_user_id=p_admin_user_id,revoked_at=now(),revocation_reason=trim(p_reason)
    WHERE id=v_acceptance.id RETURNING * INTO v_acceptance;
  UPDATE public.suppliers SET verification_status='pending',verification_level='standard',agreement_status='not_signed',
    supplier_status=CASE WHEN supplier_status='active' THEN 'inactive' ELSE supplier_status END
    WHERE id=v_supplier.id RETURNING * INTO v_supplier;
  UPDATE public.supplier_verification_cases
    SET case_status='closed',decided_by=NULL,decided_at=NULL,decision_reason=NULL
    WHERE supplier_id=v_supplier.id AND case_status='verified';
  INSERT INTO public.supplier_verification_cases(case_reference,supplier_id,case_status,opened_by)
  VALUES('SVC-'||upper(substr(replace(gen_random_uuid()::text,'-',''),1,12)),v_supplier.id,'opened',p_admin_user_id);
  PERFORM public.record_admin_activity(p_admin_user_id,p_admin_role_snapshot,jsonb_build_object('scope_type','global','scope_id','*'),
    'update','supplier_governance','supplier_pilot_acceptance',v_acceptance.id::text,TRUE,NULL,
    'Moved a pilot supplier into the standard verification and agreement pathway.',
    jsonb_build_object('verification_level','pilot_basic','supplier_status','active','agreement_status','signed'),
    jsonb_build_object('verification_level','standard','verification_status','pending','supplier_status',v_supplier.supplier_status,'agreement_status','not_signed'),
    p_request_id,NULL,jsonb_build_object('supplier_id',v_supplier.id,'reason',trim(p_reason)));
  RETURN QUERY SELECT v_acceptance.id,v_supplier.id,v_supplier.supplier_status,v_supplier.verification_level,v_supplier.agreement_status;
END;
$;

CREATE OR REPLACE FUNCTION public.revoke_partner_service_provider_pilot_acceptance(
  p_admin_user_id UUID,p_acceptance_id UUID,p_reason TEXT,p_request_id TEXT DEFAULT NULL
) RETURNS TABLE(acceptance_id UUID,provider_id UUID,provider_status TEXT,verification_level TEXT,agreement_id UUID)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $
DECLARE v_acceptance public.partner_service_provider_pilot_acceptances%ROWTYPE; v_provider public.partner_service_providers%ROWTYPE;
BEGIN
  IF p_admin_user_id IS NULL OR p_acceptance_id IS NULL OR p_reason IS NULL OR length(trim(p_reason)) NOT BETWEEN 10 AND 1000
  THEN RAISE EXCEPTION 'A pilot acceptance and a clear progression reason are required.' USING ERRCODE='22023'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.user_roles ur WHERE ur.user_id=p_admin_user_id
    AND ur.role_key='super_admin' AND ur.scope_type='global' AND ur.scope_id='*')
  THEN RAISE EXCEPTION 'Only the Global Super Admin may progress a pilot provider.' USING ERRCODE='42501'; END IF;
  SELECT * INTO v_acceptance FROM public.partner_service_provider_pilot_acceptances WHERE id=p_acceptance_id FOR UPDATE;
  IF NOT FOUND OR v_acceptance.revoked_at IS NOT NULL THEN RAISE EXCEPTION 'Active partner pilot acceptance not found.' USING ERRCODE='22023'; END IF;
  SELECT * INTO v_provider FROM public.partner_service_providers WHERE id=v_acceptance.provider_id FOR UPDATE;
  UPDATE public.partner_service_provider_pilot_acceptances SET revoked_by_admin_user_id=p_admin_user_id,revoked_at=now(),revocation_reason=trim(p_reason)
    WHERE id=v_acceptance.id RETURNING * INTO v_acceptance;
  UPDATE public.partner_service_agreements SET agreement_status='suspended',updated_at=now()
    WHERE id=v_acceptance.agreement_id AND agreement_status='active';
  UPDATE public.partner_service_providers SET provider_status='pending_review',verification_status='pending',verification_level='standard'
    WHERE id=v_provider.id RETURNING * INTO v_provider;
  PERFORM public.record_admin_activity(p_admin_user_id,'super_admin',jsonb_build_object('scope_type','global','scope_id','*'),
    'update','partner_governance','partner_service_provider_pilot_acceptance',v_acceptance.id::text,TRUE,NULL,
    'Moved a pilot service provider into the standard verification and commercial agreement pathway.',
    jsonb_build_object('verification_level','pilot_basic','provider_status','active'),
    jsonb_build_object('verification_level','standard','verification_status','pending','provider_status','pending_review'),
    p_request_id,NULL,jsonb_build_object('provider_id',v_provider.id,'reason',trim(p_reason)));
  RETURN QUERY SELECT v_acceptance.id,v_provider.id,v_provider.provider_status,v_provider.verification_level,v_acceptance.agreement_id;
END;
$;

REVOKE ALL ON FUNCTION public.revoke_marketplace_merchant_pilot_acceptance(UUID,TEXT,UUID,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.revoke_supplier_pilot_acceptance(UUID,TEXT,UUID,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.revoke_partner_service_provider_pilot_acceptance(UUID,UUID,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.revoke_marketplace_merchant_pilot_acceptance(UUID,TEXT,UUID,TEXT,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.revoke_supplier_pilot_acceptance(UUID,TEXT,UUID,TEXT,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.revoke_partner_service_provider_pilot_acceptance(UUID,UUID,TEXT,TEXT) TO service_role;

-- Allow small suppliers to begin with a reachable phone/WhatsApp contact when they do not use business email.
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
  v_business_email := NULLIF(lower(trim(COALESCE(p_business_email,''))),'');
  v_business_phone := NULLIF(trim(p_business_phone),'');
  v_website := NULLIF(trim(p_website_url),'');
  v_address := NULLIF(trim(p_business_address),'');
  v_country := upper(trim(p_country_code));

  IF p_admin_user_id IS NULL OR p_admin_role_snapshot IS NULL OR length(trim(p_admin_role_snapshot))=0
     OR p_idempotency_key IS NULL OR p_payload_hash IS NULL OR p_payload_hash !~ '^[a-f0-9]{64}$'
     OR v_name IS NULL OR length(v_name) NOT BETWEEN 2 AND 200
     OR (v_trading_name IS NOT NULL AND length(v_trading_name)>200)
     OR p_business_type IS NULL OR p_business_type NOT IN ('manufacturer','distributor','wholesaler','retailer','brand_owner','individual_vendor','other')
    OR v_country !~ '^[A-Z]{2}$'
    OR (v_website IS NOT NULL AND (length(v_website)>2048 OR v_website !~* '^https://'))
     OR (v_business_email IS NOT NULL AND (length(v_business_email)>254 OR v_business_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$')) OR (v_business_email IS NULL AND v_business_phone IS NULL)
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


CREATE OR REPLACE FUNCTION public.create_partner_service_provider_prospect(
  p_admin_user_id UUID,p_provider_name TEXT,p_provider_type TEXT,p_country_code TEXT,
  p_website_url TEXT,p_public_description TEXT,p_request_id TEXT DEFAULT NULL
) RETURNS TABLE(provider_id UUID,provider_code TEXT,provider_status TEXT,verification_status TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $
DECLARE v_provider public.partner_service_providers%ROWTYPE; v_country TEXT; v_website TEXT; v_description TEXT;
BEGIN
  v_country:=upper(trim(COALESCE(p_country_code,'')));
  v_website:=nullif(trim(COALESCE(p_website_url,'')),'');
  v_description:=nullif(trim(COALESCE(p_public_description,'')),'');
  IF p_admin_user_id IS NULL OR p_provider_name IS NULL OR length(trim(p_provider_name)) NOT BETWEEN 2 AND 180
    OR p_provider_type IS NULL OR p_provider_type NOT IN ('airline','travel_agency','hotel','ride_hailing','transport_operator','car_rental','experience_provider','other')
    OR v_country !~ '^[A-Z]{2}    OR (v_website IS NOT NULL AND (length(v_website)>2048 OR v_website !~* '^https://'))
    OR (v_description IS NOT NULL AND length(v_description)>2000)
  THEN RAISE EXCEPTION 'Invalid partner prospect details.' USING ERRCODE='22023'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.user_roles ur WHERE ur.user_id=p_admin_user_id
    AND ur.role_key='super_admin' AND ur.scope_type='global' AND ur.scope_id='*')
  THEN RAISE EXCEPTION 'Only the Global Super Admin may create a partner prospect.' USING ERRCODE='42501'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.countries c WHERE c.iso2=v_country AND c.is_active=TRUE)
  THEN RAISE EXCEPTION 'Choose an active country.' USING ERRCODE='22023'; END IF;
  INSERT INTO public.partner_service_providers(
    provider_code,provider_name,provider_type,registration_country_code,website_url,public_description,
    provider_status,verification_status
  ) VALUES (
    'PILOT-'||upper(substr(replace(gen_random_uuid()::text,'-',''),1,12)),
    trim(p_provider_name),p_provider_type,v_country,v_website,v_description,'pending_review','unverified'
  ) RETURNING * INTO v_provider;
  PERFORM public.record_admin_activity(p_admin_user_id,'super_admin',jsonb_build_object('scope_type','global','scope_id','*'),
    'create','partner_governance','partner_service_provider',v_provider.id::text,TRUE,NULL,
    'Created a low-friction partner prospect for introductory and pilot assessment.',
    NULL,jsonb_build_object('provider_code',v_provider.provider_code,'provider_type',v_provider.provider_type,
      'registration_country_code',v_provider.registration_country_code,'provider_status',v_provider.provider_status),
    p_request_id,NULL,jsonb_build_object('pilot_prospect',TRUE));
  RETURN QUERY SELECT v_provider.id,v_provider.provider_code,v_provider.provider_status,v_provider.verification_status;
END;
$;
REVOKE ALL ON FUNCTION public.create_partner_service_provider_prospect(UUID,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.create_partner_service_provider_prospect(UUID,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT) TO service_role;

COMMIT;

    OR (v_website IS NOT NULL AND (length(v_website)>2048 OR v_website !~* '^https://'))
    OR (v_description IS NOT NULL AND length(v_description)>2000)
  THEN RAISE EXCEPTION 'Invalid partner prospect details.' USING ERRCODE='22023'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.user_roles ur WHERE ur.user_id=p_admin_user_id
    AND ur.role_key='super_admin' AND ur.scope_type='global' AND ur.scope_id='*')
  THEN RAISE EXCEPTION 'Only the Global Super Admin may create a partner prospect.' USING ERRCODE='42501'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.countries c WHERE c.iso2=v_country AND c.is_active=TRUE)
  THEN RAISE EXCEPTION 'Choose an active country.' USING ERRCODE='22023'; END IF;
  INSERT INTO public.partner_service_providers(
    provider_code,provider_name,provider_type,registration_country_code,website_url,public_description,
    provider_status,verification_status
  ) VALUES (
    'PILOT-'||upper(substr(replace(gen_random_uuid()::text,'-',''),1,12)),
    trim(p_provider_name),p_provider_type,v_country,v_website,v_description,'pending_review','unverified'
  ) RETURNING * INTO v_provider;
  PERFORM public.record_admin_activity(p_admin_user_id,'super_admin',jsonb_build_object('scope_type','global','scope_id','*'),
    'create','partner_governance','partner_service_provider',v_provider.id::text,TRUE,NULL,
    'Created a low-friction partner prospect for introductory and pilot assessment.',
    NULL,jsonb_build_object('provider_code',v_provider.provider_code,'provider_type',v_provider.provider_type,
      'registration_country_code',v_provider.registration_country_code,'provider_status',v_provider.provider_status),
    p_request_id,NULL,jsonb_build_object('pilot_prospect',TRUE));
  RETURN QUERY SELECT v_provider.id,v_provider.provider_code,v_provider.provider_status,v_provider.verification_status;
END;
$;
REVOKE ALL ON FUNCTION public.create_partner_service_provider_prospect(UUID,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.create_partner_service_provider_prospect(UUID,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT) TO service_role;

COMMIT;

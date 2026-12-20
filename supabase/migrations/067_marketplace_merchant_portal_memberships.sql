-- Stage 9.5.129: merchant portal identities, invitations and membership governance.
BEGIN;

INSERT INTO public.permissions(permission_key, description)
VALUES ('manage_marketplace_memberships', 'Create and revoke merchant portal invitations and administer initial merchant ownership.')
ON CONFLICT (permission_key) DO NOTHING;

INSERT INTO public.role_permissions(role_key, permission_key)
VALUES ('super_admin', 'manage_marketplace_memberships')
ON CONFLICT (role_key, permission_key) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.marketplace_merchant_memberships (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id UUID NOT NULL REFERENCES public.marketplace_merchants(id) ON DELETE RESTRICT,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  member_email TEXT NOT NULL CHECK (member_email = lower(trim(member_email)) AND length(member_email) BETWEEN 5 AND 254),
  member_role TEXT NOT NULL CHECK (member_role IN ('merchant_owner','merchant_admin','catalog_manager','store_manager','viewer')),
  membership_status TEXT NOT NULL DEFAULT 'active' CHECK (membership_status IN ('active','suspended','revoked')),
  invited_by_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  accepted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (merchant_id,user_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS marketplace_merchant_single_active_owner_idx
  ON public.marketplace_merchant_memberships(merchant_id)
  WHERE member_role='merchant_owner' AND membership_status='active';

CREATE INDEX IF NOT EXISTS marketplace_merchant_memberships_user_idx
  ON public.marketplace_merchant_memberships(user_id,membership_status);

CREATE TABLE IF NOT EXISTS public.marketplace_merchant_invitations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  invitation_reference TEXT NOT NULL UNIQUE,
  merchant_id UUID NOT NULL REFERENCES public.marketplace_merchants(id) ON DELETE RESTRICT,
  target_email TEXT NOT NULL CHECK (target_email = lower(trim(target_email)) AND length(target_email) BETWEEN 5 AND 254),
  member_role TEXT NOT NULL CHECK (member_role IN ('merchant_owner','merchant_admin','catalog_manager','store_manager','viewer')),
  token_hash TEXT NOT NULL UNIQUE CHECK (token_hash ~ '^[a-f0-9]{64}$'),
  invitation_status TEXT NOT NULL DEFAULT 'pending' CHECK (invitation_status IN ('pending','accepted','revoked','expired')),
  invited_by_user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  accepted_by_user_id UUID REFERENCES auth.users(id) ON DELETE RESTRICT,
  accepted_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((invitation_status='accepted' AND accepted_at IS NOT NULL AND accepted_by_user_id IS NOT NULL)
      OR (invitation_status<>'accepted' AND accepted_at IS NULL AND accepted_by_user_id IS NULL))
);

CREATE UNIQUE INDEX IF NOT EXISTS marketplace_merchant_pending_invite_email_idx
  ON public.marketplace_merchant_invitations(merchant_id,target_email)
  WHERE invitation_status='pending';

CREATE UNIQUE INDEX IF NOT EXISTS marketplace_merchant_single_pending_owner_invite_idx
  ON public.marketplace_merchant_invitations(merchant_id)
  WHERE invitation_status='pending' AND member_role='merchant_owner';

CREATE INDEX IF NOT EXISTS marketplace_merchant_invitations_merchant_idx
  ON public.marketplace_merchant_invitations(merchant_id,invitation_status,created_at DESC);

CREATE TABLE IF NOT EXISTS public.marketplace_merchant_activity_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id UUID NOT NULL REFERENCES public.marketplace_merchants(id) ON DELETE RESTRICT,
  actor_user_id UUID,
  actor_membership_id UUID,
  event_type TEXT NOT NULL CHECK (event_type IN ('invitation_created','invitation_accepted','invitation_revoked','invitation_expired','membership_created')),
  target_type TEXT NOT NULL CHECK (target_type IN ('invitation','membership')),
  target_id UUID NOT NULL,
  details JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(details)='object'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS marketplace_merchant_activity_merchant_idx
  ON public.marketplace_merchant_activity_events(merchant_id,created_at DESC);

ALTER TABLE public.marketplace_merchant_memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.marketplace_merchant_invitations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.marketplace_merchant_activity_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.marketplace_merchant_memberships,
  public.marketplace_merchant_invitations,
  public.marketplace_merchant_activity_events
FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.marketplace_merchant_memberships,
  public.marketplace_merchant_invitations,
  public.marketplace_merchant_activity_events TO service_role;

CREATE OR REPLACE FUNCTION private.reject_marketplace_merchant_activity_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'Merchant activity events are immutable.';
END;
$$;

DROP TRIGGER IF EXISTS marketplace_merchant_activity_events_immutable
  ON public.marketplace_merchant_activity_events;
CREATE TRIGGER marketplace_merchant_activity_events_immutable
BEFORE UPDATE OR DELETE ON public.marketplace_merchant_activity_events
FOR EACH ROW EXECUTE FUNCTION private.reject_marketplace_merchant_activity_mutation();

REVOKE ALL ON FUNCTION private.reject_marketplace_merchant_activity_mutation() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.create_marketplace_merchant_invitation_atomic(
  p_actor_user_id UUID,
  p_merchant_id UUID,
  p_target_email TEXT,
  p_target_role TEXT,
  p_token_hash TEXT,
  p_expires_at TIMESTAMPTZ,
  p_is_rewario_admin BOOLEAN DEFAULT FALSE,
  p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invitation_id UUID, invitation_reference TEXT, target_email TEXT, member_role TEXT, expires_at TIMESTAMPTZ)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_merchant public.marketplace_merchants%ROWTYPE;
  v_actor public.marketplace_merchant_memberships%ROWTYPE;
  v_invitation public.marketplace_merchant_invitations%ROWTYPE;
  v_target_email TEXT;
BEGIN
  v_target_email := lower(trim(coalesce(p_target_email,'')));
  IF p_actor_user_id IS NULL OR p_merchant_id IS NULL
     OR v_target_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
     OR length(v_target_email) > 254
     OR p_target_role IS NULL OR p_target_role NOT IN ('merchant_owner','merchant_admin','catalog_manager','store_manager','viewer')
     OR p_token_hash IS NULL OR p_token_hash !~ '^[a-f0-9]{64}$'
     OR p_expires_at IS NULL OR p_expires_at <= now()+interval '15 minutes'
     OR p_expires_at > now()+interval '7 days'
     OR p_is_rewario_admin IS NULL THEN
    RAISE EXCEPTION 'Invalid merchant invitation details.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_merchant FROM public.marketplace_merchants
  WHERE id=p_merchant_id FOR UPDATE;
  IF NOT FOUND OR v_merchant.merchant_status <> 'active'
     OR v_merchant.verification_status <> 'verified'
     OR v_merchant.agreement_status <> 'signed' THEN
    RAISE EXCEPTION 'Only active, verified and contracted merchants may receive portal members.' USING ERRCODE = '22023';
  END IF;

  IF p_is_rewario_admin THEN
    IF p_target_role <> 'merchant_owner' OR EXISTS (
      SELECT 1 FROM public.marketplace_merchant_memberships AS membership
      WHERE membership.merchant_id=p_merchant_id
        AND membership.member_role='merchant_owner'
        AND membership.membership_status='active'
    ) THEN
      RAISE EXCEPTION 'Rewario staff may only invite the initial merchant owner.' USING ERRCODE = '22023';
    END IF;
  ELSE
    SELECT * INTO v_actor FROM public.marketplace_merchant_memberships
    WHERE merchant_id=p_merchant_id AND user_id=p_actor_user_id
      AND membership_status='active'
    FOR UPDATE;
    IF NOT FOUND OR v_actor.member_role NOT IN ('merchant_owner','merchant_admin') THEN
      RAISE EXCEPTION 'Only an active merchant owner or administrator may invite team members.' USING ERRCODE = '42501';
    END IF;
    IF v_actor.member_role='merchant_owner' AND p_target_role NOT IN ('merchant_admin','catalog_manager','store_manager','viewer') THEN
      RAISE EXCEPTION 'Merchant owners may invite administrators or operational team members, but cannot invite another owner.' USING ERRCODE = '22023';
    END IF;
    IF v_actor.member_role='merchant_admin' AND p_target_role NOT IN ('catalog_manager','store_manager','viewer') THEN
      RAISE EXCEPTION 'Merchant administrators may invite catalog, store or viewer roles only.' USING ERRCODE = '22023';
    END IF;
  END IF;

  WITH expired_invitations AS (
    UPDATE public.marketplace_merchant_invitations AS invitation
    SET invitation_status='expired'
    WHERE invitation.merchant_id=p_merchant_id
      AND invitation.invitation_status='pending'
      AND invitation.expires_at <= now()
    RETURNING invitation.id,invitation.target_email,invitation.member_role
  )
  INSERT INTO public.marketplace_merchant_activity_events(
    merchant_id,actor_user_id,actor_membership_id,event_type,target_type,target_id,details
  )
  SELECT p_merchant_id,p_actor_user_id,CASE WHEN p_is_rewario_admin THEN NULL ELSE v_actor.id END,
    'invitation_expired','invitation',expired.id,
    jsonb_build_object('target_email',expired.target_email,'member_role',expired.member_role,'request_id',p_request_id)
  FROM expired_invitations AS expired;

  INSERT INTO public.marketplace_merchant_invitations(
    invitation_reference,merchant_id,target_email,member_role,token_hash,
    invited_by_user_id,expires_at
  ) VALUES (
    'MI-' || upper(substr(replace(gen_random_uuid()::text,'-',''),1,12)),
    p_merchant_id,v_target_email,p_target_role,p_token_hash,
    p_actor_user_id,p_expires_at
  ) RETURNING * INTO v_invitation;

  INSERT INTO public.marketplace_merchant_activity_events(
    merchant_id,actor_user_id,actor_membership_id,event_type,target_type,target_id,details
  ) VALUES (
    p_merchant_id,p_actor_user_id,CASE WHEN p_is_rewario_admin THEN NULL ELSE v_actor.id END,
    'invitation_created','invitation',v_invitation.id,
    jsonb_build_object('target_email',v_target_email,'member_role',p_target_role,'expires_at',p_expires_at,'source',CASE WHEN p_is_rewario_admin THEN 'rewario_admin' ELSE 'merchant_portal' END,'request_id',p_request_id)
  );

  RETURN QUERY SELECT v_invitation.id,v_invitation.invitation_reference,
    v_invitation.target_email,v_invitation.member_role,v_invitation.expires_at;
END;
$$;

CREATE OR REPLACE FUNCTION public.accept_marketplace_merchant_invitation_atomic(
  p_user_id UUID,
  p_token_hash TEXT,
  p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(membership_id UUID, merchant_id UUID, member_role TEXT, membership_status TEXT, created BOOLEAN)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_email TEXT;
  v_email_confirmed_at TIMESTAMPTZ;
  v_invitation public.marketplace_merchant_invitations%ROWTYPE;
  v_merchant public.marketplace_merchants%ROWTYPE;
  v_membership public.marketplace_merchant_memberships%ROWTYPE;
BEGIN
  IF p_user_id IS NULL OR p_token_hash IS NULL OR p_token_hash !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'Invalid merchant invitation token.' USING ERRCODE = '22023';
  END IF;

  SELECT lower(email),email_confirmed_at INTO v_email,v_email_confirmed_at
  FROM auth.users WHERE id=p_user_id;
  IF NOT FOUND OR v_email IS NULL OR v_email_confirmed_at IS NULL THEN
    RAISE EXCEPTION 'Sign in with the invited, email-verified account to accept this invitation.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_invitation FROM public.marketplace_merchant_invitations
  WHERE token_hash=p_token_hash FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'This merchant invitation is invalid or unavailable.' USING ERRCODE = '22023'; END IF;

  IF v_invitation.invitation_status='accepted' AND v_invitation.accepted_by_user_id=p_user_id THEN
    SELECT * INTO v_membership FROM public.marketplace_merchant_memberships AS membership_lookup
    WHERE membership_lookup.merchant_id=v_invitation.merchant_id
      AND membership_lookup.user_id=p_user_id;
    IF FOUND THEN
      RETURN QUERY SELECT v_membership.id,v_membership.merchant_id,v_membership.member_role,v_membership.membership_status,FALSE;
      RETURN;
    END IF;
  END IF;

  IF v_invitation.invitation_status <> 'pending' OR v_invitation.expires_at <= now()
     OR v_invitation.target_email <> v_email THEN
    RAISE EXCEPTION 'This merchant invitation is expired, revoked or does not match the signed-in email.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_merchant FROM public.marketplace_merchants
  WHERE id=v_invitation.merchant_id FOR UPDATE;
  IF NOT FOUND OR v_merchant.merchant_status <> 'active'
     OR v_merchant.verification_status <> 'verified'
     OR v_merchant.agreement_status <> 'signed' THEN
    RAISE EXCEPTION 'The merchant is not currently eligible for portal access.' USING ERRCODE = '22023';
  END IF;

  IF v_invitation.member_role='merchant_owner' AND EXISTS (
    SELECT 1 FROM public.marketplace_merchant_memberships AS membership
    WHERE membership.merchant_id=v_merchant.id
      AND membership.member_role='merchant_owner'
      AND membership.membership_status='active'
  ) THEN
    RAISE EXCEPTION 'The merchant already has an active owner. Contact Rewario support.' USING ERRCODE = '23505';
  END IF;

  INSERT INTO public.marketplace_merchant_memberships(
    merchant_id,user_id,member_email,member_role,membership_status,invited_by_user_id
  ) VALUES (
    v_merchant.id,p_user_id,v_email,v_invitation.member_role,'active',v_invitation.invited_by_user_id
  ) RETURNING * INTO v_membership;

  UPDATE public.marketplace_merchant_invitations
  SET invitation_status='accepted',accepted_by_user_id=p_user_id,accepted_at=now()
  WHERE id=v_invitation.id;

  INSERT INTO public.marketplace_merchant_activity_events(
    merchant_id,actor_user_id,actor_membership_id,event_type,target_type,target_id,details
  ) VALUES (
    v_merchant.id,p_user_id,v_membership.id,'invitation_accepted','invitation',v_invitation.id,
    jsonb_build_object('membership_id',v_membership.id,'member_role',v_membership.member_role,'request_id',p_request_id)
  );

  RETURN QUERY SELECT v_membership.id,v_membership.merchant_id,v_membership.member_role,v_membership.membership_status,TRUE;
END;
$$;

CREATE OR REPLACE FUNCTION public.revoke_marketplace_merchant_invitation_atomic(
  p_actor_user_id UUID,
  p_invitation_id UUID,
  p_is_rewario_admin BOOLEAN DEFAULT FALSE,
  p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invitation_id UUID, invitation_status TEXT)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_invitation public.marketplace_merchant_invitations%ROWTYPE;
  v_actor public.marketplace_merchant_memberships%ROWTYPE;
BEGIN
  IF p_actor_user_id IS NULL OR p_invitation_id IS NULL OR p_is_rewario_admin IS NULL THEN
    RAISE EXCEPTION 'Invalid invitation revocation request.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_invitation FROM public.marketplace_merchant_invitations
  WHERE id=p_invitation_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Invitation was not found.' USING ERRCODE = '22023'; END IF;

  IF NOT p_is_rewario_admin THEN
    SELECT * INTO v_actor FROM public.marketplace_merchant_memberships
    WHERE merchant_id=v_invitation.merchant_id AND user_id=p_actor_user_id
      AND membership_status='active' FOR UPDATE;
    IF NOT FOUND OR v_actor.member_role NOT IN ('merchant_owner','merchant_admin')
       OR (v_actor.member_role='merchant_admin' AND v_invitation.member_role IN ('merchant_owner','merchant_admin')) THEN
      RAISE EXCEPTION 'You are not authorised to revoke this invitation.' USING ERRCODE = '42501';
    END IF;
  END IF;

  IF v_invitation.invitation_status='revoked' THEN
    RETURN QUERY SELECT v_invitation.id,v_invitation.invitation_status;
    RETURN;
  END IF;
  IF v_invitation.invitation_status <> 'pending' THEN
    RAISE EXCEPTION 'Only a pending invitation can be revoked.' USING ERRCODE = '22023';
  END IF;

  UPDATE public.marketplace_merchant_invitations
  SET invitation_status='revoked'
  WHERE id=v_invitation.id
  RETURNING * INTO v_invitation;

  INSERT INTO public.marketplace_merchant_activity_events(
    merchant_id,actor_user_id,actor_membership_id,event_type,target_type,target_id,details
  ) VALUES (
    v_invitation.merchant_id,p_actor_user_id,CASE WHEN p_is_rewario_admin THEN NULL ELSE v_actor.id END,
    'invitation_revoked','invitation',v_invitation.id,
    jsonb_build_object('target_email',v_invitation.target_email,'member_role',v_invitation.member_role,'request_id',p_request_id)
  );

  RETURN QUERY SELECT v_invitation.id,v_invitation.invitation_status;
END;
$$;

REVOKE ALL ON FUNCTION public.create_marketplace_merchant_invitation_atomic(UUID,UUID,TEXT,TEXT,TEXT,TIMESTAMPTZ,BOOLEAN,TEXT)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.accept_marketplace_merchant_invitation_atomic(UUID,TEXT,TEXT)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.revoke_marketplace_merchant_invitation_atomic(UUID,UUID,BOOLEAN,TEXT)
  FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.create_marketplace_merchant_invitation_atomic(UUID,UUID,TEXT,TEXT,TEXT,TIMESTAMPTZ,BOOLEAN,TEXT)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.accept_marketplace_merchant_invitation_atomic(UUID,TEXT,TEXT)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.revoke_marketplace_merchant_invitation_atomic(UUID,UUID,BOOLEAN,TEXT)
  TO service_role;

COMMENT ON TABLE public.marketplace_merchant_memberships IS
'Private merchant-tenant memberships. A user receives no merchant access until they accept a matching, email-verified, single-use invitation.';
COMMENT ON TABLE public.marketplace_merchant_invitations IS
'Private, expiring merchant portal invitations. Only a SHA-256 token hash is stored; the plaintext token is returned once at creation.';
COMMENT ON TABLE public.marketplace_merchant_activity_events IS
'Append-only merchant tenant audit events for invitation and membership lifecycle changes.';

COMMIT;

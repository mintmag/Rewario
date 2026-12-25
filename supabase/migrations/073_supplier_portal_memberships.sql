-- Stage 9.5.137: supplier portal invitations and tenant-safe team membership.
BEGIN;

INSERT INTO public.permissions(permission_key, description)
VALUES ('manage_supplier_memberships', 'Invite and revoke supplier portal team memberships.')
ON CONFLICT (permission_key) DO NOTHING;
INSERT INTO public.role_permissions(role_key, permission_key)
VALUES ('super_admin','manage_supplier_memberships')
ON CONFLICT (role_key, permission_key) DO NOTHING;

ALTER TABLE public.supplier_members
  ADD COLUMN IF NOT EXISTS member_email TEXT,
  ADD COLUMN IF NOT EXISTS invitation_accepted_at TIMESTAMPTZ;

UPDATE public.supplier_members AS member
SET member_email = lower(auth_user.email)
FROM auth.users AS auth_user
WHERE auth_user.id = member.user_id AND member.member_email IS NULL;

ALTER TABLE public.supplier_members
  ADD CONSTRAINT supplier_member_email_normalized_check
  CHECK (member_email IS NULL OR (member_email = lower(trim(member_email)) AND length(member_email) BETWEEN 5 AND 254));

CREATE UNIQUE INDEX IF NOT EXISTS supplier_single_active_owner_idx
  ON public.supplier_members(supplier_id)
  WHERE member_role='owner' AND membership_status='active';

CREATE INDEX IF NOT EXISTS supplier_members_tenant_user_status_idx
  ON public.supplier_members(supplier_id,user_id,membership_status);

CREATE TABLE IF NOT EXISTS public.supplier_member_invitations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  invitation_reference TEXT NOT NULL UNIQUE,
  supplier_id UUID NOT NULL REFERENCES public.suppliers(id) ON DELETE RESTRICT,
  target_email TEXT NOT NULL CHECK (target_email=lower(trim(target_email)) AND length(target_email) BETWEEN 5 AND 254),
  member_role TEXT NOT NULL CHECK (member_role IN ('owner','manager','catalogue_manager','inventory_manager','staff')),
  can_manage_products BOOLEAN NOT NULL DEFAULT FALSE,
  can_manage_inventory BOOLEAN NOT NULL DEFAULT FALSE,
  can_manage_prices BOOLEAN NOT NULL DEFAULT FALSE,
  can_manage_staff BOOLEAN NOT NULL DEFAULT FALSE,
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
CREATE UNIQUE INDEX IF NOT EXISTS supplier_pending_invitation_email_idx
  ON public.supplier_member_invitations(supplier_id,target_email)
  WHERE invitation_status='pending';
CREATE UNIQUE INDEX IF NOT EXISTS supplier_single_pending_owner_invitation_idx
  ON public.supplier_member_invitations(supplier_id)
  WHERE invitation_status='pending' AND member_role='owner';
CREATE INDEX IF NOT EXISTS supplier_member_invites_tenant_idx
  ON public.supplier_member_invitations(supplier_id,invitation_status,created_at DESC);

ALTER TABLE public.supplier_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.supplier_member_invitations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.supplier_members, public.supplier_member_invitations FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON TABLE public.supplier_members, public.supplier_member_invitations TO service_role;

CREATE OR REPLACE FUNCTION public.create_supplier_member_invitation_atomic(
  p_actor_user_id UUID,p_supplier_id UUID,p_target_email TEXT,p_target_role TEXT,
  p_token_hash TEXT,p_expires_at TIMESTAMPTZ,p_is_rewario_admin BOOLEAN DEFAULT FALSE,
  p_can_manage_products BOOLEAN DEFAULT FALSE,p_can_manage_inventory BOOLEAN DEFAULT FALSE,
  p_can_manage_prices BOOLEAN DEFAULT FALSE,p_can_manage_staff BOOLEAN DEFAULT FALSE,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invitation_id UUID,invitation_reference TEXT,target_email TEXT,member_role TEXT,expires_at TIMESTAMPTZ)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_supplier public.suppliers%ROWTYPE; v_actor public.supplier_members%ROWTYPE; v_invite public.supplier_member_invitations%ROWTYPE;
 v_email TEXT; v_role TEXT;
BEGIN
 v_email:=lower(trim(coalesce(p_target_email,''))); v_role:=p_target_role;
 IF p_actor_user_id IS NULL OR p_supplier_id IS NULL OR v_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
 OR length(v_email)>254 OR v_role IS NULL OR v_role NOT IN ('owner','manager','catalogue_manager','inventory_manager','staff')
 OR p_token_hash IS NULL OR p_expires_at IS NULL OR p_is_rewario_admin IS NULL
 OR p_token_hash !~ '^[a-f0-9]{64}$' OR p_expires_at<=now()+interval '15 minutes'
 OR p_expires_at>now()+interval '7 days' OR p_is_rewario_admin IS NULL THEN
   RAISE EXCEPTION 'Invalid supplier invitation details.' USING ERRCODE='22023';
 END IF;
 SELECT * INTO v_supplier FROM public.suppliers WHERE id=p_supplier_id FOR UPDATE;
 IF NOT FOUND OR v_supplier.supplier_status<>'active' OR v_supplier.verification_status<>'verified' OR v_supplier.agreement_status<>'signed' THEN
   RAISE EXCEPTION 'Only active, verified and contracted suppliers may receive portal members.' USING ERRCODE='22023';
 END IF;
 IF p_is_rewario_admin THEN
   IF v_role<>'owner' OR EXISTS(SELECT 1 FROM public.supplier_members m WHERE m.supplier_id=p_supplier_id AND m.member_role='owner' AND m.membership_status='active') THEN
     RAISE EXCEPTION 'Rewario staff may invite only the initial supplier owner.' USING ERRCODE='22023';
   END IF;
 ELSE
   SELECT * INTO v_actor FROM public.supplier_members
    WHERE supplier_id=p_supplier_id AND user_id=p_actor_user_id AND membership_status='active' FOR UPDATE;
   IF NOT FOUND OR v_actor.member_role NOT IN ('owner','manager') OR NOT v_actor.can_manage_staff THEN
     RAISE EXCEPTION 'An active supplier owner or staff administrator permission is required.' USING ERRCODE='42501';
   END IF;
   IF v_actor.member_role='manager' AND v_role NOT IN ('catalogue_manager','inventory_manager','staff') THEN
     RAISE EXCEPTION 'Supplier managers cannot invite owners or managers.' USING ERRCODE='42501';
   END IF;
   IF v_actor.member_role='owner' AND v_role='owner' THEN
     RAISE EXCEPTION 'A supplier cannot invite a second owner.' USING ERRCODE='22023';
   END IF;
 END IF;
 UPDATE public.supplier_member_invitations AS invitation SET invitation_status='expired'
 WHERE invitation.supplier_id=p_supplier_id AND invitation.invitation_status='pending' AND invitation.expires_at<=now();
 INSERT INTO public.supplier_member_invitations(
  invitation_reference,supplier_id,target_email,member_role,can_manage_products,can_manage_inventory,
  can_manage_prices,can_manage_staff,token_hash,invited_by_user_id,expires_at
 ) VALUES (
  'SI-'||upper(substr(replace(gen_random_uuid()::text,'-',''),1,12)),p_supplier_id,v_email,v_role,
  coalesce(p_can_manage_products,false),coalesce(p_can_manage_inventory,false),
  coalesce(p_can_manage_prices,false),coalesce(p_can_manage_staff,false),p_token_hash,p_actor_user_id,p_expires_at
 ) RETURNING * INTO v_invite;
 INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
 VALUES(p_supplier_id,p_actor_user_id,'member_invited','member',v_invite.id,
  jsonb_build_object('email',v_email,'role',v_role,'request_id',p_request_id));
 RETURN QUERY SELECT v_invite.id,v_invite.invitation_reference,v_invite.target_email,v_invite.member_role,v_invite.expires_at;
END; $$;

CREATE OR REPLACE FUNCTION public.accept_supplier_member_invitation_atomic(
 p_user_id UUID,p_token_hash TEXT,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(membership_id UUID,supplier_id UUID,member_role TEXT,membership_status TEXT,created BOOLEAN)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_email TEXT; v_confirmed TIMESTAMPTZ; v_invite public.supplier_member_invitations%ROWTYPE;
 v_supplier public.suppliers%ROWTYPE; v_member public.supplier_members%ROWTYPE;
BEGIN
 IF p_user_id IS NULL OR p_token_hash !~ '^[a-f0-9]{64}$' THEN RAISE EXCEPTION 'Invalid supplier invitation token.' USING ERRCODE='22023'; END IF;
 SELECT lower(email),email_confirmed_at INTO v_email,v_confirmed FROM auth.users WHERE id=p_user_id;
 IF NOT FOUND OR v_email IS NULL OR v_confirmed IS NULL THEN RAISE EXCEPTION 'Sign in with the invited, email-verified account.' USING ERRCODE='22023'; END IF;
 SELECT * INTO v_invite FROM public.supplier_member_invitations WHERE token_hash=p_token_hash FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Supplier invitation is invalid or unavailable.' USING ERRCODE='22023'; END IF;
 IF v_invite.invitation_status='accepted' AND v_invite.accepted_by_user_id=p_user_id THEN
  SELECT * INTO v_member FROM public.supplier_members WHERE supplier_id=v_invite.supplier_id AND user_id=p_user_id;
  IF FOUND THEN RETURN QUERY SELECT v_member.id,v_member.supplier_id,v_member.member_role,v_member.membership_status,FALSE; RETURN; END IF;
 END IF;
 IF v_invite.invitation_status<>'pending' OR v_invite.expires_at<=now() OR v_invite.target_email<>v_email THEN
  RAISE EXCEPTION 'Invitation expired, revoked or email does not match.' USING ERRCODE='22023';
 END IF;
 SELECT * INTO v_supplier FROM public.suppliers WHERE id=v_invite.supplier_id FOR UPDATE;
 IF NOT FOUND OR v_supplier.supplier_status<>'active' OR v_supplier.verification_status<>'verified' OR v_supplier.agreement_status<>'signed' THEN
  RAISE EXCEPTION 'Supplier is not currently eligible for portal access.' USING ERRCODE='22023';
 END IF;
 IF v_invite.member_role='owner' AND EXISTS(SELECT 1 FROM public.supplier_members m WHERE m.supplier_id=v_supplier.id AND m.member_role='owner' AND m.membership_status='active') THEN
  RAISE EXCEPTION 'Supplier already has an active owner.' USING ERRCODE='23505';
 END IF;
 INSERT INTO public.supplier_members(supplier_id,user_id,member_role,membership_status,can_manage_products,can_manage_inventory,can_manage_prices,can_manage_staff,invited_by,joined_at,member_email,invitation_accepted_at)
 VALUES(v_supplier.id,p_user_id,v_invite.member_role,'active',v_invite.can_manage_products,v_invite.can_manage_inventory,
  v_invite.can_manage_prices,v_invite.can_manage_staff,v_invite.invited_by_user_id,now(),v_email,now())
 RETURNING * INTO v_member;
 UPDATE public.supplier_member_invitations SET invitation_status='accepted',accepted_by_user_id=p_user_id,accepted_at=now() WHERE id=v_invite.id;
 INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,actor_supplier_member_id,event_type,target_type,target_id,details)
 VALUES(v_supplier.id,p_user_id,v_member.id,'member_joined','member',v_member.id,
  jsonb_build_object('role',v_member.member_role,'invitation_id',v_invite.id,'request_id',p_request_id));
 RETURN QUERY SELECT v_member.id,v_member.supplier_id,v_member.member_role,v_member.membership_status,TRUE;
END; $$;

CREATE OR REPLACE FUNCTION public.revoke_supplier_member_invitation_atomic(
 p_actor_user_id UUID,p_invitation_id UUID,p_is_rewario_admin BOOLEAN DEFAULT FALSE,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invitation_id UUID,invitation_status TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_invite public.supplier_member_invitations%ROWTYPE; v_actor public.supplier_members%ROWTYPE;
BEGIN
 IF p_actor_user_id IS NULL OR p_invitation_id IS NULL OR p_is_rewario_admin IS NULL THEN RAISE EXCEPTION 'Invalid invitation revocation request.' USING ERRCODE='22023'; END IF;
 SELECT * INTO v_invite FROM public.supplier_member_invitations WHERE id=p_invitation_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Invitation not found.' USING ERRCODE='22023'; END IF;
 IF NOT p_is_rewario_admin THEN
  SELECT * INTO v_actor FROM public.supplier_members WHERE supplier_id=v_invite.supplier_id AND user_id=p_actor_user_id AND membership_status='active' FOR UPDATE;
  IF NOT FOUND OR v_actor.member_role NOT IN ('owner','manager') OR NOT v_actor.can_manage_staff
    OR (v_actor.member_role='manager' AND v_invite.member_role IN ('owner','manager')) THEN
   RAISE EXCEPTION 'Not authorised to revoke this invitation.' USING ERRCODE='42501';
  END IF;
 END IF;
 IF v_invite.invitation_status='revoked' THEN RETURN QUERY SELECT v_invite.id,v_invite.invitation_status; RETURN; END IF;
 IF v_invite.invitation_status<>'pending' THEN RAISE EXCEPTION 'Only pending invitations can be revoked.' USING ERRCODE='22023'; END IF;
 UPDATE public.supplier_member_invitations SET invitation_status='revoked' WHERE id=v_invite.id RETURNING * INTO v_invite;
 INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
 VALUES(v_invite.supplier_id,p_actor_user_id,'member_revoked','member',v_invite.id,
  jsonb_build_object('email',v_invite.target_email,'role',v_invite.member_role,'request_id',p_request_id));
 RETURN QUERY SELECT v_invite.id,v_invite.invitation_status;
END; $$;

REVOKE ALL ON FUNCTION public.create_supplier_member_invitation_atomic(UUID,UUID,TEXT,TEXT,TEXT,TIMESTAMPTZ,BOOLEAN,BOOLEAN,BOOLEAN,BOOLEAN,BOOLEAN,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.accept_supplier_member_invitation_atomic(UUID,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.revoke_supplier_member_invitation_atomic(UUID,UUID,BOOLEAN,TEXT) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.create_supplier_member_invitation_atomic(UUID,UUID,TEXT,TEXT,TEXT,TIMESTAMPTZ,BOOLEAN,BOOLEAN,BOOLEAN,BOOLEAN,BOOLEAN,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.accept_supplier_member_invitation_atomic(UUID,TEXT,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.revoke_supplier_member_invitation_atomic(UUID,UUID,BOOLEAN,TEXT) TO service_role;

COMMENT ON TABLE public.supplier_member_invitations IS
'Private single-use supplier portal invitations. Only token hashes are stored; acceptance requires an exact email match to an email-verified account.';
COMMENT ON TABLE public.supplier_members IS
'Private supplier-tenant membership records. Supplier portal access is granted only after verified email invitation acceptance and active supplier eligibility.';
COMMIT;

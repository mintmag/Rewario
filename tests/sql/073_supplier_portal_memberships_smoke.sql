DO $$
DECLARE
 v_admin UUID:=gen_random_uuid(); v_owner UUID:=gen_random_uuid(); v_staff UUID:=gen_random_uuid(); v_other UUID:=gen_random_uuid();
 v_supplier UUID; v_case UUID; v_invite UUID; v_token TEXT:=encode(gen_random_bytes(32),'hex');
 v_member UUID; v_staff_invite UUID; v_count INTEGER; v_failed BOOLEAN:=FALSE;
BEGIN
 IF to_regclass('public.supplier_member_invitations') IS NULL THEN RAISE EXCEPTION 'Supplier invitation table is missing'; END IF;
 IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.supplier_members'::regclass)
    OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.supplier_member_invitations'::regclass) THEN
  RAISE EXCEPTION 'Supplier membership records must have RLS enabled';
 END IF;
 IF has_table_privilege('anon','public.supplier_members','SELECT')
 OR has_table_privilege('authenticated','public.supplier_members','SELECT')
 OR has_table_privilege('anon','public.supplier_member_invitations','SELECT')
 OR has_table_privilege('authenticated','public.supplier_member_invitations','SELECT')
 OR has_table_privilege('service_role','public.supplier_members','INSERT')
 OR has_table_privilege('service_role','public.supplier_members','UPDATE')
 OR has_table_privilege('service_role','public.supplier_member_invitations','INSERT')
 OR has_table_privilege('service_role','public.supplier_member_invitations','UPDATE') THEN
  RAISE EXCEPTION 'Supplier team records must be read through privileged API and mutated only by atomic RPCs';
 END IF;
 IF has_function_privilege('anon','public.accept_supplier_member_invitation_atomic(uuid,text,text)','EXECUTE')
 OR has_function_privilege('authenticated','public.accept_supplier_member_invitation_atomic(uuid,text,text)','EXECUTE')
 OR NOT has_function_privilege('service_role','public.accept_supplier_member_invitation_atomic(uuid,text,text)','EXECUTE') THEN
  RAISE EXCEPTION 'Supplier invitation acceptance RPC grants are unsafe';
 END IF;
 INSERT INTO auth.users(id,aud,role,email,encrypted_password,email_confirmed_at)
 VALUES
 (v_admin,'authenticated','authenticated','supplier-team-admin-'||v_admin::text||'@example.invalid','not-a-login',now()),
 (v_owner,'authenticated','authenticated','supplier-team-owner-'||v_owner::text||'@example.invalid','not-a-login',now()),
 (v_staff,'authenticated','authenticated','supplier-team-staff-'||v_staff::text||'@example.invalid','not-a-login',now()),
 (v_other,'authenticated','authenticated','supplier-team-other-'||v_other::text||'@example.invalid','not-a-login',now());
 SELECT supplier_id,verification_case_id INTO v_supplier,v_case
 FROM public.create_supplier_onboarding_atomic(v_admin,'super_admin',gen_random_uuid(),repeat('c',64),
 'Supplier Team Smoke Limited','Supplier Team Smoke','other','NG',
 'supplier-team-smoke@example.invalid',NULL,NULL,NULL,'supplier-team-smoke');
 UPDATE public.suppliers SET verification_status='verified',agreement_status='signed',supplier_status='active' WHERE id=v_supplier;
 SELECT invitation_id INTO v_invite FROM public.create_supplier_member_invitation_atomic(
  v_admin,v_supplier,'supplier-team-owner-'||v_owner::text||'@example.invalid','owner',encode(digest(v_token,'sha256'),'hex'),
  now()+interval '72 hours',TRUE,TRUE,TRUE,TRUE,TRUE,'supplier-team-owner-invite');
 SELECT membership_id INTO v_member FROM public.accept_supplier_member_invitation_atomic(v_owner,encode(digest(v_token,'sha256'),'hex'),'supplier-team-owner-accept');
 IF NOT EXISTS(SELECT 1 FROM public.supplier_members WHERE id=v_member AND supplier_id=v_supplier AND member_role='owner' AND membership_status='active' AND can_manage_staff AND can_manage_products AND can_manage_inventory AND can_manage_prices) THEN
  RAISE EXCEPTION 'Initial supplier owner membership was not provisioned with the authorised capability snapshot';
 END IF;
 v_token:=encode(gen_random_bytes(32),'hex');
 SELECT invitation_id INTO v_staff_invite FROM public.create_supplier_member_invitation_atomic(
  v_owner,v_supplier,'supplier-team-staff-'||v_staff::text||'@example.invalid','catalogue_manager',encode(digest(v_token,'sha256'),'hex'),
  now()+interval '72 hours',FALSE,TRUE,FALSE,TRUE,FALSE,'supplier-team-staff-invite');
 PERFORM public.accept_supplier_member_invitation_atomic(v_staff,encode(digest(v_token,'sha256'),'hex'),'supplier-team-staff-accept');
 IF NOT EXISTS(SELECT 1 FROM public.supplier_members WHERE supplier_id=v_supplier AND user_id=v_staff AND member_role='catalogue_manager' AND can_manage_products AND NOT can_manage_staff) THEN
  RAISE EXCEPTION 'Supplier staff invitation did not preserve its scoped capabilities';
 END IF;
 BEGIN
  PERFORM public.create_supplier_member_invitation_atomic(v_owner,v_supplier,'supplier-team-other-'||v_other::text||'@example.invalid','owner',repeat('d',64),now()+interval '72 hours',FALSE,FALSE,FALSE,FALSE,FALSE,'supplier-team-second-owner');
 EXCEPTION WHEN insufficient_privilege OR invalid_parameter_value THEN v_failed:=TRUE;
 END;
 IF NOT v_failed THEN RAISE EXCEPTION 'Supplier owner was allowed to invite a second owner'; END IF;
 SELECT count(*) INTO v_count FROM public.supplier_activity_events WHERE supplier_id=v_supplier AND event_type IN ('member_invited','member_joined');
 IF v_count<4 THEN RAISE EXCEPTION 'Supplier membership lifecycle events were not recorded'; END IF;
 RAISE NOTICE 'Stage 9.5.137 supplier portal membership smoke passed.';
END $$;

DO $$
DECLARE
  v_admin UUID := gen_random_uuid();
  v_owner UUID := gen_random_uuid();
  v_manager UUID := gen_random_uuid();
  v_merchant UUID := gen_random_uuid();
  v_owner_invite UUID;
  v_owner_membership UUID;
  v_manager_invite UUID;
  v_old_invite UUID;
  v_new_invite UUID;
  v_manager_membership UUID;
  v_invite_hash TEXT := repeat('a',64);
  v_manager_hash TEXT := repeat('b',64);
  v_created BOOLEAN;
  v_role TEXT;
  v_status TEXT;
  v_count INTEGER;
  v_name TEXT;
  v_signature TEXT;
BEGIN
  FOREACH v_name IN ARRAY ARRAY[
    'marketplace_merchant_memberships',
    'marketplace_merchant_invitations',
    'marketplace_merchant_activity_events'
  ] LOOP
    IF to_regclass('public.'||v_name) IS NULL
       OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid=to_regclass('public.'||v_name)) THEN
      RAISE EXCEPTION 'Merchant portal table missing or RLS disabled: %',v_name;
    END IF;
    IF has_table_privilege('anon','public.'||v_name,'SELECT,INSERT,UPDATE,DELETE')
       OR has_table_privilege('authenticated','public.'||v_name,'SELECT,INSERT,UPDATE,DELETE') THEN
      RAISE EXCEPTION 'Client roles must not access private merchant portal table: %',v_name;
    END IF;
    IF NOT has_table_privilege('service_role','public.'||v_name,'SELECT')
       OR has_table_privilege('service_role','public.'||v_name,'INSERT,UPDATE,DELETE') THEN
      RAISE EXCEPTION 'Merchant portal table writes must be RPC-only: %',v_name;
    END IF;
  END LOOP;

  FOREACH v_signature IN ARRAY ARRAY[
    'public.create_marketplace_merchant_invitation_atomic(uuid,uuid,text,text,text,timestamp with time zone,boolean,text)',
    'public.accept_marketplace_merchant_invitation_atomic(uuid,text,text)',
    'public.revoke_marketplace_merchant_invitation_atomic(uuid,uuid,boolean,text)'
  ] LOOP
    IF to_regprocedure(v_signature) IS NULL
       OR NOT has_function_privilege('service_role',v_signature,'EXECUTE')
       OR has_function_privilege('anon',v_signature,'EXECUTE')
       OR has_function_privilege('authenticated',v_signature,'EXECUTE') THEN
      RAISE EXCEPTION 'Merchant portal RPC privilege boundary failed: %',v_signature;
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM pg_proc p
      WHERE p.oid=to_regprocedure(v_signature)
        AND p.prosecdef
        AND array_to_string(p.proconfig,',') LIKE '%search_path=""%'
    ) THEN
      RAISE EXCEPTION 'Merchant portal RPC must use SECURITY DEFINER and empty search_path: %',v_signature;
    END IF;
  END LOOP;

  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes WHERE schemaname='public'
      AND indexname='marketplace_merchant_single_active_owner_idx'
  ) THEN RAISE EXCEPTION 'Single active merchant owner constraint is missing'; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes WHERE schemaname='public'
      AND indexname='marketplace_merchant_single_pending_owner_invite_idx'
  ) THEN RAISE EXCEPTION 'Single pending initial owner invitation constraint is missing'; END IF;

  INSERT INTO auth.users(id,aud,role,email,encrypted_password,email_confirmed_at)
  VALUES
    (v_admin,'authenticated','authenticated','portal-admin-'||v_admin::text||'@example.invalid','not-a-login',now()),
    (v_owner,'authenticated','authenticated','portal-owner-'||v_owner::text||'@example.invalid','not-a-login',now()),
    (v_manager,'authenticated','authenticated','portal-manager-'||v_manager::text||'@example.invalid','not-a-login',now());

  INSERT INTO public.marketplace_merchants(
    id,merchant_reference,legal_business_name,public_display_name,
    verification_status,agreement_status,merchant_status
  ) VALUES (
    v_merchant,'PORTAL-'||upper(substr(replace(v_merchant::text,'-',''),1,12)),
    'Portal Smoke Retail Limited','Portal Smoke Retail','verified','signed','active'
  );

  SELECT invitation_id INTO v_owner_invite
  FROM public.create_marketplace_merchant_invitation_atomic(
    v_admin,v_merchant,'portal-owner-'||v_owner::text||'@example.invalid',
    'merchant_owner',v_invite_hash,now()+interval '3 days',TRUE,'merchant-portal-smoke-owner'
  );

  SELECT membership_id,member_role,membership_status,created
  INTO v_owner_membership,v_role,v_status,v_created
  FROM public.accept_marketplace_merchant_invitation_atomic(v_owner,v_invite_hash,'merchant-portal-smoke-accept-owner');

  IF v_created IS DISTINCT FROM TRUE OR v_role<>'merchant_owner' OR v_status<>'active'
     OR NOT EXISTS (SELECT 1 FROM public.marketplace_merchant_memberships WHERE id=v_owner_membership AND merchant_id=v_merchant AND user_id=v_owner) THEN
    RAISE EXCEPTION 'Initial merchant owner invitation did not create an active owner membership';
  END IF;

  -- A replay by the same verified account is safe and does not create a second membership.
  SELECT membership_id,created INTO v_manager_membership,v_created
  FROM public.accept_marketplace_merchant_invitation_atomic(v_owner,v_invite_hash,'merchant-portal-smoke-owner-replay');
  IF v_manager_membership<>v_owner_membership OR v_created IS DISTINCT FROM FALSE THEN
    RAISE EXCEPTION 'Accepted merchant invitation replay must return the same membership';
  END IF;

  SELECT invitation_id INTO v_manager_invite
  FROM public.create_marketplace_merchant_invitation_atomic(
    v_owner,v_merchant,'portal-manager-'||v_manager::text||'@example.invalid',
    'catalog_manager',v_manager_hash,now()+interval '3 days',FALSE,'merchant-portal-smoke-manager'
  );

  SELECT membership_id,member_role,membership_status,created
  INTO v_manager_membership,v_role,v_status,v_created
  FROM public.accept_marketplace_merchant_invitation_atomic(v_manager,v_manager_hash,'merchant-portal-smoke-accept-manager');
  IF v_created IS DISTINCT FROM TRUE OR v_role<>'catalog_manager' OR v_status<>'active' THEN
    RAISE EXCEPTION 'Merchant owner could not invite a catalog manager';
  END IF;

  BEGIN
    PERFORM * FROM public.create_marketplace_merchant_invitation_atomic(
      v_owner,v_merchant,'second-owner-'||v_admin::text||'@example.invalid',
      'merchant_owner',repeat('c',64),now()+interval '3 days',FALSE,'merchant-portal-smoke-owner-deny'
    );
    RAISE EXCEPTION 'Merchant owner must not be able to invite another owner';
  EXCEPTION WHEN SQLSTATE '22023' THEN NULL;
  END;

  SELECT invitation_id INTO v_old_invite
  FROM public.create_marketplace_merchant_invitation_atomic(
    v_owner,v_merchant,'portal-reinvite-'||v_admin::text||'@example.invalid',
    'viewer',repeat('d',64),now()+interval '3 days',FALSE,'merchant-portal-smoke-old-invite'
  );
  UPDATE public.marketplace_merchant_invitations
  SET expires_at=now()-interval '1 minute' WHERE id=v_old_invite;
  SELECT invitation_id INTO v_new_invite
  FROM public.create_marketplace_merchant_invitation_atomic(
    v_owner,v_merchant,'portal-reinvite-'||v_admin::text||'@example.invalid',
    'viewer',repeat('e',64),now()+interval '3 days',FALSE,'merchant-portal-smoke-new-invite'
  );
  IF (SELECT invitation_status FROM public.marketplace_merchant_invitations WHERE id=v_old_invite)<>'expired'
     OR (SELECT invitation_status FROM public.marketplace_merchant_invitations WHERE id=v_new_invite)<>'pending' THEN
    RAISE EXCEPTION 'Expired invitations must be closed before a replacement invitation is issued';
  END IF;

  SELECT count(*) INTO v_count FROM public.marketplace_merchant_activity_events
  WHERE merchant_id=v_merchant;
  IF v_count<>7 THEN
    RAISE EXCEPTION 'Expected seven immutable merchant portal lifecycle events, found %',v_count;
  END IF;

  BEGIN
    UPDATE public.marketplace_merchant_activity_events
    SET details='{}'::jsonb WHERE merchant_id=v_merchant;
    RAISE EXCEPTION 'Merchant activity events must reject updates';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM='Merchant activity events must reject updates' THEN RAISE; END IF;
  END;
END;
$$;

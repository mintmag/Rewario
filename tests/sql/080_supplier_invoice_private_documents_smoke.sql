DO $$
DECLARE
  v_uploader UUID:=gen_random_uuid();
  v_reviewer UUID:=gen_random_uuid();
  v_approver UUID:=gen_random_uuid();
  v_supplier UUID;
  v_case UUID;
  v_order UUID;
  v_session UUID;
  v_invoice UUID;
  v_supplier_invoice_2 UUID;
  v_session_2 UUID;
  v_created BOOLEAN;
  v_status TEXT;
  v_path TEXT;
  v_count INTEGER;
  v_signature TEXT;
BEGIN
  IF to_regclass('public.supplier_invoices') IS NULL
     OR to_regclass('public.supplier_invoice_upload_sessions') IS NULL THEN
    RAISE EXCEPTION 'Supplier invoice tables are missing';
  END IF;
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.supplier_invoices'::regclass)
     OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.supplier_invoice_upload_sessions'::regclass) THEN
    RAISE EXCEPTION 'Supplier invoice tables must have RLS enabled';
  END IF;
  IF has_table_privilege('anon','public.supplier_invoices','SELECT,INSERT,UPDATE,DELETE')
     OR has_table_privilege('authenticated','public.supplier_invoices','SELECT,INSERT,UPDATE,DELETE')
     OR has_table_privilege('service_role','public.supplier_invoices','INSERT,UPDATE,DELETE')
     OR has_table_privilege('anon','public.supplier_invoice_upload_sessions','SELECT,INSERT,UPDATE,DELETE')
     OR has_table_privilege('authenticated','public.supplier_invoice_upload_sessions','SELECT,INSERT,UPDATE,DELETE') THEN
    RAISE EXCEPTION 'Supplier invoice metadata grants are too broad';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM storage.buckets WHERE id='rewario-supplier-invoices-private'
      AND public=FALSE AND file_size_limit=10485760
      AND allowed_mime_types @> ARRAY['application/pdf']::text[]
  ) THEN RAISE EXCEPTION 'Supplier invoice bucket must be private and PDF-only'; END IF;
  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='storage' AND tablename='objects'
    AND policyname ILIKE '%supplier%invoice%') THEN
    RAISE EXCEPTION 'Supplier invoice files must not have direct browser storage policies';
  END IF;

  IF (SELECT count(*) FROM public.role_permissions WHERE role_key='finance_manager'
    AND permission_key IN ('manage_supplier_finance','review_supplier_invoices','approve_supplier_invoices'))<>3 THEN
    RAISE EXCEPTION 'Finance managers must have the supplier invoice workflow permissions';
  END IF;

  FOREACH v_signature IN ARRAY ARRAY[
    'public.create_supplier_invoice_upload_session(uuid,uuid,text,uuid,uuid,text,date,text,bigint,text,bigint,text,text)',
    'public.complete_supplier_invoice_upload(uuid,text,uuid,boolean,text)',
    'public.review_supplier_invoice_atomic(uuid,text,uuid,text,text,text)',
    'public.approve_supplier_invoice_atomic(uuid,text,uuid,text,text)'
  ] LOOP
    IF to_regprocedure(v_signature) IS NULL
       OR NOT has_function_privilege('service_role',v_signature,'EXECUTE')
       OR has_function_privilege('anon',v_signature,'EXECUTE')
       OR has_function_privilege('authenticated',v_signature,'EXECUTE') THEN
      RAISE EXCEPTION 'Supplier invoice RPC privileges failed: %',v_signature;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid=to_regprocedure(v_signature)
      AND p.prosecdef AND array_to_string(p.proconfig,',') LIKE '%search_path=""%') THEN
      RAISE EXCEPTION 'Supplier invoice RPC must be SECURITY DEFINER with empty search_path: %',v_signature;
    END IF;
  END LOOP;

  INSERT INTO auth.users(id,aud,role,email,encrypted_password,email_confirmed_at)
  VALUES
    (v_uploader,'authenticated','authenticated','invoice-uploader-'||v_uploader||'@example.invalid','not-a-login',now()),
    (v_reviewer,'authenticated','authenticated','invoice-reviewer-'||v_reviewer||'@example.invalid','not-a-login',now()),
    (v_approver,'authenticated','authenticated','invoice-approver-'||v_approver||'@example.invalid','not-a-login',now());

  SELECT supplier_id INTO v_supplier
  FROM public.create_supplier_onboarding_atomic(
    v_uploader,'super_admin',gen_random_uuid(),repeat('e',64),
    'Invoice Workflow Smoke Limited','Invoice Smoke','distributor','NG',
    'supplier-invoice-'||v_uploader||'@example.invalid',NULL,NULL,NULL,'supplier-invoice-smoke'
  );

  INSERT INTO public.surprise_procurement_orders(procurement_reference,supplier_id,currency_code,procurement_status,subtotal_minor,total_cost_minor)
  VALUES ('PO-INV-'||upper(substr(replace(gen_random_uuid()::text,'-',''),1,12)),v_supplier,'NGN','submitted',12750000,12750000)
  RETURNING id INTO v_order;

  v_path:='supplier-invoices/'||v_supplier::text||'/'||gen_random_uuid()::text;
  SELECT upload_session_id,created INTO v_session,v_created
  FROM public.create_supplier_invoice_upload_session(
    v_uploader,gen_random_uuid(),repeat('a',64),v_supplier,v_order,'INV-TEST-001',
    current_date,'NGN',12500000,'invoice-test.pdf',1024,repeat('b',64),v_path
  );
  IF v_created IS DISTINCT FROM TRUE THEN RAISE EXCEPTION 'Invoice upload session was not created'; END IF;

  -- A second pending session cannot claim the same supplier invoice number.
  BEGIN
    PERFORM * FROM public.create_supplier_invoice_upload_session(
      v_uploader,gen_random_uuid(),repeat('f',64),v_supplier,v_order,'INV-TEST-001',
      current_date,'NGN',12500000,'invoice-test-duplicate.pdf',1024,repeat('c',64),
      'supplier-invoices/'||v_supplier::text||'/'||gen_random_uuid()::text
    );
    RAISE EXCEPTION 'Duplicate pending supplier invoice number must be blocked';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;

  SELECT invoice_id,invoice_status,created INTO v_invoice,v_status,v_created
  FROM public.complete_supplier_invoice_upload(v_uploader,'super_admin',v_session,TRUE,'supplier-invoice-smoke');
  IF v_created IS DISTINCT FROM TRUE OR v_status<>'submitted' OR v_invoice IS NULL THEN
    RAISE EXCEPTION 'Invoice upload must create a submitted invoice record';
  END IF;

  -- A completed invoice number cannot be re-registered under a new idempotency key.
  BEGIN
    PERFORM * FROM public.create_supplier_invoice_upload_session(
      v_uploader,gen_random_uuid(),repeat('9',64),v_supplier,v_order,'inv-test-001',
      current_date,'NGN',1,'invoice-test-replay.pdf',1024,repeat('8',64),
      'supplier-invoices/'||v_supplier::text||'/'||gen_random_uuid()::text
    );
    RAISE EXCEPTION 'Duplicate completed supplier invoice number must be blocked';
  EXCEPTION WHEN SQLSTATE '22023' THEN NULL;
  END;

  BEGIN
    PERFORM * FROM public.review_supplier_invoice_atomic(v_uploader,'super_admin',v_invoice,'verified','self review','invoice-self-review');
    RAISE EXCEPTION 'Invoice uploader must not review the same invoice';
  EXCEPTION WHEN SQLSTATE '42501' THEN NULL;
  END;

  SELECT invoice_status INTO v_status
  FROM public.review_supplier_invoice_atomic(v_reviewer,'super_admin',v_invoice,'verified','PDF checked against the purchase order.','invoice-review');
  IF v_status<>'verified' THEN RAISE EXCEPTION 'Independent invoice verification failed'; END IF;

  BEGIN
    PERFORM * FROM public.approve_supplier_invoice_atomic(v_uploader,'super_admin',v_invoice,'uploader must not approve','invoice-uploader-approval');
    RAISE EXCEPTION 'Invoice uploader must not approve the same invoice';
  EXCEPTION WHEN SQLSTATE '42501' THEN NULL;
  END;

  BEGIN
    PERFORM * FROM public.approve_supplier_invoice_atomic(v_reviewer,'super_admin',v_invoice,'same reviewer','invoice-same-reviewer');
    RAISE EXCEPTION 'Invoice reviewer must not approve the same invoice';
  EXCEPTION WHEN SQLSTATE '42501' THEN NULL;
  END;

  SELECT invoice_status INTO v_status
  FROM public.approve_supplier_invoice_atomic(v_approver,'super_admin',v_invoice,'Approved after independent document verification.','invoice-approval');
  IF v_status<>'approved' THEN RAISE EXCEPTION 'Verified supplier invoice approval failed'; END IF;

  IF NOT EXISTS (SELECT 1 FROM public.supplier_invoices
    WHERE id=v_invoice AND uploaded_by_user_id=v_uploader
      AND verified_by_admin_user_id=v_reviewer AND approved_by_admin_user_id=v_approver
      AND verified_at IS NOT NULL AND approved_at IS NOT NULL) THEN
    RAISE EXCEPTION 'Invoice maker-checker identities and timestamps were not recorded';
  END IF;

  SELECT count(*) INTO v_count FROM public.supplier_activity_events
  WHERE target_type='supplier_invoice' AND target_id=v_invoice
    AND event_type IN ('supplier_invoice_uploaded','supplier_invoice_verified','supplier_invoice_approved');
  IF v_count<>3 THEN RAISE EXCEPTION 'Expected upload, verification and approval activity events; found %',v_count; END IF;
  IF (SELECT count(*) FROM public.administrative_activity_logs WHERE target_type='supplier_invoice' AND target_id=v_invoice::text AND module_name='supplier_finance')<>3 THEN
    RAISE EXCEPTION 'Invoice upload, verification and approval must be written to the central admin audit log';
  END IF;

  IF EXISTS (SELECT 1 FROM public.supplier_invoices WHERE id=v_invoice AND invoice_status='approved'
    AND verified_by_admin_user_id=approved_by_admin_user_id) THEN
    RAISE EXCEPTION 'Invoice approver must be different from verifier';
  END IF;

  -- Cumulative invoices must never exceed the approved purchase-order value.
  BEGIN
    PERFORM * FROM public.create_supplier_invoice_upload_session(
      v_uploader,gen_random_uuid(),repeat('5',64),v_supplier,v_order,'INV-OVER-LIMIT',
      current_date,'NGN',250001,'invoice-over-limit.pdf',1024,repeat('4',64),
      'supplier-invoices/'||v_supplier::text||'/'||gen_random_uuid()::text
    );
    RAISE EXCEPTION 'Invoices must not exceed the purchase-order value';
  EXCEPTION WHEN SQLSTATE '22023' THEN NULL;
  END;

  -- Supplier-portal submissions create supplier activity without a false admin audit entry.
  SELECT upload_session_id INTO v_session_2
  FROM public.create_supplier_invoice_upload_session(
    v_uploader,gen_random_uuid(),repeat('7',64),v_supplier,v_order,'INV-TEST-002',
    current_date,'NGN',250000,'supplier-invoice-2.pdf',1024,repeat('6',64),
    'supplier-invoices/'||v_supplier::text||'/'||gen_random_uuid()::text
  );
  SELECT invoice_id,invoice_status INTO v_supplier_invoice_2,v_status
  FROM public.complete_supplier_invoice_upload(v_uploader,'supplier_owner',v_session_2,FALSE,'supplier-portal-invoice-smoke');
  IF v_supplier_invoice_2 IS NULL OR v_status<>'submitted' THEN
    RAISE EXCEPTION 'Supplier-portal invoice submission must create a submitted invoice';
  END IF;
  IF EXISTS (SELECT 1 FROM public.administrative_activity_logs WHERE target_type='supplier_invoice' AND target_id=v_supplier_invoice_2::text) THEN
    RAISE EXCEPTION 'Supplier-portal invoice submission must not be recorded as a Rewario admin action';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.supplier_activity_events WHERE target_type='supplier_invoice'
    AND target_id=v_supplier_invoice_2 AND event_type='supplier_invoice_uploaded' AND actor_user_id=v_uploader) THEN
    RAISE EXCEPTION 'Supplier-portal invoice submission must retain supplier actor identity';
  END IF;
END;
$$;

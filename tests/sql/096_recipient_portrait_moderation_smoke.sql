-- Disposable local-stack smoke test for recipient portrait moderation.
DO $test$
BEGIN
  IF to_regclass('public.recipient_portrait_moderation_events') IS NULL THEN
    RAISE EXCEPTION 'Recipient portrait moderation event table is missing.';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.permissions WHERE permission_key = 'review_recipient_portraits'
  ) THEN RAISE EXCEPTION 'Portrait review permission is missing.'; END IF;
  IF pg_catalog.has_function_privilege('anon',
    'public.decide_recipient_portrait_moderation(uuid,uuid,text,text,text,text,text)','EXECUTE')
    OR pg_catalog.has_function_privilege('authenticated',
    'public.decide_recipient_portrait_moderation(uuid,uuid,text,text,text,text,text)','EXECUTE')
    OR NOT pg_catalog.has_function_privilege('service_role',
    'public.decide_recipient_portrait_moderation(uuid,uuid,text,text,text,text,text)','EXECUTE')
  THEN RAISE EXCEPTION 'Portrait moderation RPC execution grants are incorrect.'; END IF;
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_class
    WHERE oid = 'public.recipient_portrait_moderation_events'::regclass
      AND relrowsecurity IS DISTINCT FROM TRUE
  ) THEN RAISE EXCEPTION 'Portrait moderation event table must have RLS enabled.'; END IF;
END;
$test$;

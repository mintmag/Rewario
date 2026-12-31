DO $$
DECLARE
 v_id uuid:=gen_random_uuid();
 v_context uuid:=gen_random_uuid();
 v_good text:=repeat('a',64);
 v_bad text:=repeat('b',64);
 v_result record;
BEGIN
 IF to_regclass('public.service_media_verification_challenges') IS NULL THEN
  RAISE EXCEPTION 'Service media verification challenge table is missing';
 END IF;
 IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.service_media_verification_challenges'::regclass) THEN
  RAISE EXCEPTION 'Recipient verification challenges must have RLS enabled';
 END IF;
 IF has_table_privilege('anon','public.service_media_verification_challenges','SELECT')
 OR has_table_privilege('authenticated','public.service_media_verification_challenges','SELECT')
 OR NOT has_table_privilege('service_role','public.service_media_verification_challenges','INSERT')
 OR has_function_privilege('anon','public.consume_service_media_verification_challenge(uuid,text)','EXECUTE')
 OR has_function_privilege('authenticated','public.consume_service_media_verification_challenge(uuid,text)','EXECUTE')
 OR NOT has_function_privilege('service_role','public.consume_service_media_verification_challenge(uuid,text)','EXECUTE') THEN
  RAISE EXCEPTION 'Recipient verification data or RPC privileges are unsafe';
 END IF;

 INSERT INTO public.service_media_verification_challenges(
  id,context_type,context_id,recipient_contact_hash,otp_hash,expires_at,delivery_status
 ) VALUES(v_id,'physical_surprise',v_context,repeat('c',64),v_good,now()+interval '5 minutes','sent');

 SELECT * INTO v_result FROM public.consume_service_media_verification_challenge(v_id,v_bad);
 IF v_result.verified IS DISTINCT FROM false THEN
  RAISE EXCEPTION 'Incorrect OTP was accepted';
 END IF;
 IF NOT EXISTS(SELECT 1 FROM public.service_media_verification_challenges WHERE id=v_id AND attempt_count=1 AND consumed_at IS NULL) THEN
  RAISE EXCEPTION 'Incorrect OTP attempt was not counted safely';
 END IF;

 SELECT * INTO v_result FROM public.consume_service_media_verification_challenge(v_id,v_good);
 IF v_result.verified IS DISTINCT FROM true OR v_result.context_type<>'physical_surprise' OR v_result.context_id<>v_context THEN
  RAISE EXCEPTION 'Correct OTP did not return the verified gift context';
 END IF;
 SELECT * INTO v_result FROM public.consume_service_media_verification_challenge(v_id,v_good);
 IF v_result.verified IS DISTINCT FROM false THEN
  RAISE EXCEPTION 'A consumed OTP was accepted more than once';
 END IF;

 DELETE FROM public.service_media_verification_challenges WHERE id=v_id;
 RAISE NOTICE 'Stage 9.5.154 recipient media verification smoke passed.';
END $$;

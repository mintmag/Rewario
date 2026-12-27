-- Trusted webhook settlement must be provider-specific, idempotent and quote/order bound.
DO $test$
BEGIN
  IF pg_catalog.pg_get_functiondef('public.confirm_paystack_redemption_top_up_payment(uuid,text,bigint,text,text,text)'::regprocedure) NOT LIKE '%payment_purpose <> ''redemption_top_up''%'
     OR pg_catalog.pg_get_functiondef('public.confirm_paystack_redemption_top_up_payment(uuid,text,bigint,text,text,text)'::regprocedure) NOT LIKE '%recipient_approved_user_id%'
     OR pg_catalog.pg_get_functiondef('public.confirm_paystack_redemption_top_up_payment(uuid,text,bigint,text,text,text)'::regprocedure) NOT LIKE '%redemption_order_id%'
     OR pg_catalog.pg_get_functiondef('public.confirm_paystack_redemption_top_up_payment(uuid,text,bigint,text,text,text)'::regprocedure) NOT LIKE '%status=''paid''%'
  THEN RAISE EXCEPTION 'paystack recipient top-up settlement is missing exact quote/order/paid-state checks.'; END IF;
IF pg_catalog.pg_get_functiondef('public.confirm_flutterwave_redemption_top_up_payment(uuid,text,bigint,text,text,text)'::regprocedure) NOT LIKE '%payment_purpose <> ''redemption_top_up''%'
     OR pg_catalog.pg_get_functiondef('public.confirm_flutterwave_redemption_top_up_payment(uuid,text,bigint,text,text,text)'::regprocedure) NOT LIKE '%recipient_approved_user_id%'
     OR pg_catalog.pg_get_functiondef('public.confirm_flutterwave_redemption_top_up_payment(uuid,text,bigint,text,text,text)'::regprocedure) NOT LIKE '%redemption_order_id%'
     OR pg_catalog.pg_get_functiondef('public.confirm_flutterwave_redemption_top_up_payment(uuid,text,bigint,text,text,text)'::regprocedure) NOT LIKE '%status=''paid''%'
     OR pg_catalog.pg_get_functiondef('public.confirm_flutterwave_redemption_top_up_payment(uuid,text,bigint,text,text,text)'::regprocedure) NOT LIKE '%v_payment.created_at > v_quote.expires_at%'
  THEN RAISE EXCEPTION 'flutterwave recipient top-up settlement is missing exact quote/order/paid-state checks.'; END IF;
  IF pg_catalog.pg_get_functiondef('public.fail_paystack_redemption_top_up_payment(uuid,text,bigint,text,text,text,text)'::regprocedure) NOT LIKE '%release_gift_redemption_order%'
     OR pg_catalog.pg_get_functiondef('public.fail_paystack_redemption_top_up_payment(uuid,text,bigint,text,text,text,text)'::regprocedure) NOT LIKE '%status=''payment_failed''%'
     OR has_function_privilege('anon','public.fail_paystack_redemption_top_up_payment(uuid,text,bigint,text,text,text,text)','EXECUTE')
     OR has_function_privilege('authenticated','public.fail_paystack_redemption_top_up_payment(uuid,text,bigint,text,text,text,text)','EXECUTE')
  THEN RAISE EXCEPTION 'paystack failed-payment reconciliation must release the reservation and remain service-role-only.'; END IF;
  IF pg_catalog.pg_get_functiondef('public.fail_flutterwave_redemption_top_up_payment(uuid,text,bigint,text,text,text,text)'::regprocedure) NOT LIKE '%release_gift_redemption_order%'
     OR pg_catalog.pg_get_functiondef('public.fail_flutterwave_redemption_top_up_payment(uuid,text,bigint,text,text,text,text)'::regprocedure) NOT LIKE '%status=''payment_failed''%'
     OR has_function_privilege('anon','public.fail_flutterwave_redemption_top_up_payment(uuid,text,bigint,text,text,text,text)','EXECUTE')
     OR has_function_privilege('authenticated','public.fail_flutterwave_redemption_top_up_payment(uuid,text,bigint,text,text,text,text)','EXECUTE')
  THEN RAISE EXCEPTION 'flutterwave failed-payment reconciliation must release the reservation and remain service-role-only.'; END IF;
  IF (SELECT checkout_enabled FROM private.gift_redemption_top_up_controls WHERE singleton=TRUE) IS DISTINCT FROM FALSE
  THEN RAISE EXCEPTION 'Recipient top-up checkout must remain disabled.'; END IF;
END;
$test$;

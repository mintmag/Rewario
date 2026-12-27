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
  THEN RAISE EXCEPTION 'flutterwave recipient top-up settlement is missing exact quote/order/paid-state checks.'; END IF;
  IF (SELECT checkout_enabled FROM private.gift_redemption_top_up_controls WHERE singleton=TRUE) IS DISTINCT FROM FALSE
  THEN RAISE EXCEPTION 'Recipient top-up checkout must remain disabled.'; END IF;
END;
$test$;

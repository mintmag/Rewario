-- Rewario recipient top-up fulfilment gate smoke test.
DO $test$
DECLARE
  v_definition TEXT;
BEGIN
  SELECT pg_catalog.pg_get_functiondef(p.oid)
    INTO v_definition
    FROM pg_catalog.pg_proc AS p
    JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public'
     AND p.proname = 'fulfill_gift_redemption_order'
     AND pg_catalog.pg_get_function_identity_arguments(p.oid) =
       'p_order_id uuid, p_provider_reference text';

  IF v_definition IS NULL
     OR v_definition NOT LIKE '%Recipient top-up payment is not verified%'
     OR v_definition NOT LIKE '%p.payment_purpose <> ''redemption_top_up''%'
     OR v_definition NOT LIKE '%p.user_id <> q.recipient_user_id%'
     OR v_definition NOT LIKE '%p.amount_minor <> q.shortfall_minor%'
     OR v_definition NOT LIKE '%p.status <> ''succeeded''%'
  THEN
    RAISE EXCEPTION 'Gift redemption fulfilment must require a reconciled, succeeded, recipient-owned payment for the exact shortfall.';
  END IF;

  IF has_function_privilege('anon','public.fulfill_gift_redemption_order(uuid,text)','EXECUTE')
     OR has_function_privilege('authenticated','public.fulfill_gift_redemption_order(uuid,text)','EXECUTE')
     OR NOT has_function_privilege('service_role','public.fulfill_gift_redemption_order(uuid,text)','EXECUTE')
  THEN
    RAISE EXCEPTION 'Fulfilment RPC execution boundary changed unexpectedly.';
  END IF;
END;
$test$;

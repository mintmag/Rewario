DO $test$
DECLARE
    v_paystack_id UUID;
    v_count INTEGER;
    v_enabled INTEGER;
BEGIN
    SELECT id INTO v_paystack_id
    FROM public.payment_providers
    WHERE provider_code = 'paystack';

    IF v_paystack_id IS NULL THEN
        RAISE EXCEPTION 'Paystack provider registry row was not seeded.';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM public.payment_providers
        WHERE id = v_paystack_id
          AND supports_collections
          AND supports_webhooks
          AND supports_payment_verification
          AND NOT supports_payouts
    ) THEN
        RAISE EXCEPTION 'Paystack provider capabilities are incorrect.';
    END IF;

    SELECT COUNT(*), COUNT(*) FILTER (WHERE is_enabled)
    INTO v_count, v_enabled
    FROM public.payment_provider_configs
    WHERE provider_id = v_paystack_id
      AND currency_code = 'NGN'
      AND payment_method IN ('card', 'bank_transfer', 'bank_account', 'ussd');

    IF v_count <> 4 OR v_enabled <> 0 THEN
        RAISE EXCEPTION 'Expected four disabled Paystack Nigeria routes; found %, enabled %.', v_count, v_enabled;
    END IF;

    IF EXISTS (
        SELECT 1
        FROM public.payment_provider_configs pc
        JOIN public.countries c ON c.id = pc.country_id
        WHERE pc.provider_id = v_paystack_id
          AND c.iso2 = 'NG'
          AND pc.payment_method = 'card'
          AND pc.is_primary
    ) THEN
        RAISE EXCEPTION 'Paystack seed incorrectly displaced an existing primary card route.';
    END IF;

    IF (
        SELECT COUNT(*)
        FROM public.payment_provider_configs pc
        JOIN public.countries c ON c.id = pc.country_id
        WHERE c.iso2 = 'NG'
          AND pc.currency_code = 'NGN'
          AND pc.payment_method = 'card'
          AND pc.is_primary
          AND pc.is_enabled
    ) <> 1 THEN
        RAISE EXCEPTION 'Existing primary card route was not preserved.';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM public.payment_provider_configs
        WHERE provider_id = v_paystack_id
          AND credential_secret_name IS DISTINCT FROM 'PAYSTACK_SECRET_KEY'
    ) THEN
        RAISE EXCEPTION 'Paystack secret name metadata is incorrect.';
    END IF;
END;
$test$;

SELECT 'Migration 031 Paystack Nigeria provider seed smoke tests passed.' AS result;

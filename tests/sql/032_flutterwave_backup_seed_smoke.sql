DO $test$
DECLARE
    v_flutterwave_id UUID;
    v_paystack_id UUID;
    v_count INTEGER;
    v_enabled INTEGER;
    v_primary INTEGER;
BEGIN
    SELECT id INTO v_flutterwave_id
    FROM public.payment_providers
    WHERE provider_code = 'flutterwave';

    SELECT id INTO v_paystack_id
    FROM public.payment_providers
    WHERE provider_code = 'paystack';

    IF v_flutterwave_id IS NULL OR v_paystack_id IS NULL THEN
        RAISE EXCEPTION 'Both payment provider registry entries must exist.';
    END IF;

    SELECT
        COUNT(*),
        COUNT(*) FILTER (WHERE is_enabled),
        COUNT(*) FILTER (WHERE is_primary)
    INTO v_count, v_enabled, v_primary
    FROM public.payment_provider_configs
    WHERE provider_id = v_flutterwave_id
      AND currency_code = 'NGN'
      AND payment_method IN ('card', 'bank_transfer', 'ussd');

    IF v_count <> 3 OR v_enabled <> 0 OR v_primary <> 0 THEN
        RAISE EXCEPTION 'Flutterwave backup routes must be three, disabled and non-primary.';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM public.payment_provider_configs
        WHERE provider_id = v_flutterwave_id
          AND credential_secret_name IS DISTINCT FROM 'FLUTTERWAVE_SECRET_KEY'
    ) THEN
        RAISE EXCEPTION 'Flutterwave secret name metadata is incorrect.';
    END IF;

    -- The existing Paystack primary route remains the primary card route
    -- where it was already primary before the backup provider was seeded.
    IF NOT EXISTS (
        SELECT 1
        FROM public.payment_provider_configs
        WHERE provider_id = v_paystack_id
          AND payment_method = 'bank_transfer'
          AND is_primary
          AND NOT is_enabled
    ) THEN
        RAISE EXCEPTION 'Paystack primary route was not preserved.';
    END IF;
END;
$test$;

SELECT 'Migration 032 Flutterwave backup seed smoke tests passed.' AS result;

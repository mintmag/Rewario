DO $test$
DECLARE
    v_provider_count INTEGER;
    v_config_count INTEGER;
BEGIN
    SELECT COUNT(*) INTO v_provider_count
    FROM public.notification_providers
    WHERE provider_code IN ('termii', 'meta_whatsapp', 'resend');

    SELECT COUNT(*) INTO v_config_count
    FROM public.notification_provider_configs c
    JOIN public.notification_providers p ON p.id = c.provider_id
    WHERE p.provider_code IN ('termii', 'meta_whatsapp', 'resend')
      AND c.country_code = 'NG'
      AND c.environment IN ('test', 'production');

    IF v_provider_count <> 3 OR v_config_count <> 6 THEN
        RAISE EXCEPTION 'Expected three notification providers and six disabled Nigeria test/production configurations.';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM public.notification_providers
        WHERE provider_code IN ('termii', 'meta_whatsapp', 'resend')
          AND (is_active OR NOT is_test_mode)
    ) OR EXISTS (
        SELECT 1
        FROM public.notification_provider_configs c
        JOIN public.notification_providers p ON p.id = c.provider_id
        WHERE p.provider_code IN ('termii', 'meta_whatsapp', 'resend')
          AND (c.is_active OR c.is_primary)
    ) THEN
        RAISE EXCEPTION 'Fresh notification provider seed must remain disabled and non-primary.';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM public.notification_provider_configs
        WHERE secret_reference NOT IN (
            'TERMII_API_KEY',
            'META_WHATSAPP_ACCESS_TOKEN',
            'RESEND_API_KEY'
        )
    ) THEN
        RAISE EXCEPTION 'Notification provider seed contains an unexpected secret reference.';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM public.notification_provider_configs c
        JOIN public.notification_providers p ON p.id = c.provider_id
        WHERE (p.provider_code = 'termii' AND c.secret_reference <> 'TERMII_API_KEY')
           OR (p.provider_code = 'meta_whatsapp' AND c.secret_reference <> 'META_WHATSAPP_ACCESS_TOKEN')
           OR (p.provider_code = 'resend' AND c.secret_reference <> 'RESEND_API_KEY')
    ) THEN
        RAISE EXCEPTION 'Notification provider seed must contain secret references, not secret values.';
    END IF;
END;
$test$;

SELECT 'Migration 035 notification provider seed smoke tests passed.' AS result;

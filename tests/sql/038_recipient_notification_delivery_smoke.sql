-- Migration 038 recipient notification delivery-control integration tests.
-- Run after migrations 037 and 038 and the 037 smoke fixture.

DO $test$
DECLARE
    v_job public.notification_jobs%ROWTYPE;
    v_claimed INTEGER;
    v_again INTEGER;
    v_result JSONB;
    v_wrong_token_rejected BOOLEAN := FALSE;
    v_email_job UUID;
    v_sms_job public.notification_jobs%ROWTYPE;
    v_optout JSONB;
    v_token TEXT := repeat('a', 64);
    v_suppression_count INTEGER;
BEGIN
    -- Disabled providers must leave recipient jobs queued and untouched.
    INSERT INTO public.notification_providers (provider_code, is_active, is_test_mode)
    VALUES
        ('termii', FALSE, TRUE),
        ('meta_whatsapp', FALSE, TRUE),
        ('resend', FALSE, TRUE);

    INSERT INTO public.notification_provider_configs (
        provider_id, country_code, channel, environment,
        secret_reference, sender_identifier, configuration,
        is_active, is_primary
    )
    SELECT id, 'NG', 'sms', 'production',
        'TERMII_API_KEY', 'TERMII_SENDER_ID',
        '{"from_secret_name":"TERMII_FROM","api_base_url":"https://api.ng.termii.com"}'::JSONB, FALSE, TRUE
    FROM public.notification_providers WHERE provider_code = 'termii'
    UNION ALL
    SELECT id, 'NG', 'whatsapp', 'production',
        'META_WHATSAPP_ACCESS_TOKEN', 'META_WHATSAPP_PHONE_NUMBER_ID',
        '{"graph_api_version_secret_name":"META_GRAPH_API_VERSION","template_approved":true,"approved_template_name":"rewario_gift_received_v1","template_language_code":"en"}'::JSONB,
        FALSE, TRUE
    FROM public.notification_providers WHERE provider_code = 'meta_whatsapp'
    UNION ALL
    SELECT id, 'NG', 'email', 'production',
        'RESEND_API_KEY', 'RESEND_FROM_EMAIL', '{}'::JSONB, FALSE, TRUE
    FROM public.notification_providers WHERE provider_code = 'resend';

    SELECT COUNT(*) INTO v_claimed
    FROM public.claim_gift_recipient_notification_jobs(10);

    IF v_claimed <> 0 THEN
        RAISE EXCEPTION 'Recipient jobs were claimed while all providers were disabled.';
    END IF;

    UPDATE public.notification_providers
    SET is_active = TRUE, is_test_mode = FALSE;

    UPDATE public.notification_provider_configs
    SET is_active = TRUE;

    SELECT COUNT(*) INTO v_claimed
    FROM public.claim_gift_recipient_notification_jobs(10);

    IF v_claimed <> 3 THEN
        RAISE EXCEPTION 'Expected three eligible recipient jobs to be atomically claimed; got %.', v_claimed;
    END IF;

    IF EXISTS (
        SELECT 1 FROM public.notification_jobs
        WHERE category = 'gift_received'
          AND digital_gift_id = '40000000-0000-4000-8000-000000000031'
          AND (status <> 'processing' OR claim_token IS NULL OR lease_expires_at IS NULL OR attempt_count <> 1)
    ) THEN
        RAISE EXCEPTION 'Claimed recipient jobs do not have valid leases and attempt counts.';
    END IF;

    SELECT COUNT(*) INTO v_again
    FROM public.claim_gift_recipient_notification_jobs(10);

    IF v_again <> 0 THEN
        RAISE EXCEPTION 'A second worker claim duplicated jobs that already have active leases.';
    END IF;

    -- A lease with no attempt row proves the provider call was not reached;
    -- it can safely return to the queue and receive a fresh claim token.
    SELECT * INTO v_job
    FROM public.notification_jobs
    WHERE digital_gift_id = '40000000-0000-4000-8000-000000000031'
      AND channel = 'email';

    UPDATE public.notification_jobs
    SET lease_expires_at = pg_catalog.clock_timestamp() - INTERVAL '1 second'
    WHERE id = v_job.id;

    SELECT COUNT(*) INTO v_again
    FROM public.claim_gift_recipient_notification_jobs(10);

    IF v_again <> 1 THEN
        RAISE EXCEPTION 'An expired lease with no provider attempt was not safely reclaimed.';
    END IF;

    SELECT * INTO v_job
    FROM public.notification_jobs
    WHERE id = v_job.id;

    IF v_job.attempt_count <> 2 OR v_job.status <> 'processing' THEN
        RAISE EXCEPTION 'Reclaimed job did not receive a new attempt number and lease.';
    END IF;

    -- If an attempt started but was not reconciled, delivery outcome is
    -- ambiguous. The worker must fail closed rather than risk a duplicate.
    INSERT INTO public.notification_jobs (
        job_reference, recipient_contact, contact_type, channel, purpose,
        category, digital_gift_id, status, claim_token, claimed_at,
        lease_expires_at, max_attempts, attempt_count, expires_at, idempotency_key
    )
    VALUES (
        'RWAMBIGUOUSLEASE00000000000001',
        'recipient@example.com',
        'email',
        'email',
        'transactional',
        'gift_received',
        '40000000-0000-4000-8000-000000000031',
        'processing',
        gen_random_uuid(),
        pg_catalog.clock_timestamp() - INTERVAL '3 minutes',
        pg_catalog.clock_timestamp() - INTERVAL '1 minute',
        3,
        1,
        pg_catalog.clock_timestamp() + INTERVAL '7 days',
        'ambiguous-provider-attempt-test'
    );

    INSERT INTO public.notification_attempts (
        notification_job_id, attempt_number, status, response_metadata
    )
    SELECT id, 1, 'started', '{}'::JSONB
    FROM public.notification_jobs
    WHERE idempotency_key = 'ambiguous-provider-attempt-test';

    PERFORM public.claim_gift_recipient_notification_jobs(10);

    IF NOT EXISTS (
        SELECT 1
        FROM public.notification_jobs j
        JOIN public.notification_attempts a
          ON a.notification_job_id = j.id
         AND a.attempt_number = j.attempt_count
        WHERE j.idempotency_key = 'ambiguous-provider-attempt-test'
          AND j.status = 'failed'
          AND a.status = 'unknown'
    ) THEN
        RAISE EXCEPTION 'An expired ambiguous provider attempt was automatically retried.';
    END IF;

    SELECT * INTO v_job
    FROM public.notification_jobs
    WHERE digital_gift_id = '40000000-0000-4000-8000-000000000031'
      AND channel = 'email';

    -- An opt-out for gift notifications must not cancel unrelated transactional notices.
    INSERT INTO public.notification_jobs (
        job_reference, recipient_contact, contact_type, channel,
        purpose, category, idempotency_key
    )
    VALUES (
        'RWUNRELATEDTRANSACTIONAL000001',
        '+2348098765432',
        'phone',
        'sms',
        'transactional',
        'payment',
        'unrelated-transactional-notice-test'
    );

    -- A one-time opt-out token can only be issued for the active claim.
    SELECT * INTO v_sms_job
    FROM public.notification_jobs
    WHERE digital_gift_id = '40000000-0000-4000-8000-000000000031'
      AND channel = 'sms';

    IF public.validate_gift_recipient_notification_claim(v_sms_job.id, v_sms_job.claim_token) IS NOT TRUE THEN
        RAISE EXCEPTION 'A valid active claim failed its final send-time eligibility check.';
    END IF;

    v_optout := public.issue_recipient_notification_optout_token(
        v_sms_job.id,
        v_sms_job.claim_token,
        pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_token, 'UTF8')), 'hex')
    );

    IF v_optout->>'issued' <> 'true' THEN
        RAISE EXCEPTION 'A valid claimed recipient job could not issue an opt-out token.';
    END IF;

    v_optout := public.consume_recipient_notification_optout_token(
        pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(repeat('b', 64), 'UTF8')), 'hex')
    );
    IF v_optout->>'processed' <> 'false' THEN
        RAISE EXCEPTION 'An invalid opt-out token was accepted.';
    END IF;

    v_optout := public.consume_recipient_notification_optout_token(
        pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_token, 'UTF8')), 'hex')
    );
    IF v_optout->>'processed' <> 'true' THEN
        RAISE EXCEPTION 'A valid opt-out token did not withdraw recipient consent.';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM public.notification_optout_tokens
        WHERE job_id = v_sms_job.id
          AND consumed_at IS NOT NULL
          AND pg_catalog.octet_length(token_hash) = 32
          AND token_hash <> pg_catalog.convert_to(v_token, 'UTF8')
    ) THEN
        RAISE EXCEPTION 'Opt-out token storage did not retain only a consumed SHA-256 token hash.';
    END IF;

    IF pg_catalog.has_table_privilege('anon', 'public.notification_optout_tokens', 'SELECT')
       OR pg_catalog.has_table_privilege('authenticated', 'public.notification_optout_tokens', 'SELECT')
       OR pg_catalog.has_table_privilege('anon', 'public.notification_contact_suppressions', 'SELECT')
       OR pg_catalog.has_table_privilege('authenticated', 'public.notification_contact_suppressions', 'SELECT')
    THEN
        RAISE EXCEPTION 'Client roles can read private recipient opt-out or suppression records.';
    END IF;

    IF public.validate_gift_recipient_notification_claim(v_sms_job.id, v_sms_job.claim_token) IS NOT FALSE THEN
        RAISE EXCEPTION 'A withdrawn recipient consent remained valid for delivery.';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM public.notification_jobs
        WHERE idempotency_key = 'unrelated-transactional-notice-test'
          AND status = 'queued'
    ) THEN
        RAISE EXCEPTION 'Gift opt-out incorrectly cancelled an unrelated transactional notification.';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM public.notification_consents
        WHERE related_gift_id = '40000000-0000-4000-8000-000000000031'
          AND channel = 'sms'
          AND consent_status = 'withdrawn'
          AND withdrawn_at IS NOT NULL
    ) THEN
        RAISE EXCEPTION 'One-time opt-out did not withdraw the SMS channel consent.';
    END IF;

    v_optout := public.consume_recipient_notification_optout_token(
        pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_token, 'UTF8')), 'hex')
    );
    IF v_optout->>'processed' <> 'false' THEN
        RAISE EXCEPTION 'A one-time opt-out token was accepted more than once.';
    END IF;


    BEGIN
        PERFORM public.complete_gift_recipient_notification_job(
            v_job.id,
            gen_random_uuid(),
            'accepted',
            'provider-message-123',
            NULL
        );
    EXCEPTION WHEN OTHERS THEN
        v_wrong_token_rejected := TRUE;
    END;

    IF NOT v_wrong_token_rejected THEN
        RAISE EXCEPTION 'A stale or incorrect claim token completed a recipient job.';
    END IF;

    v_result := public.complete_gift_recipient_notification_job(
        v_job.id,
        v_job.claim_token,
        'accepted',
        'provider-message-123',
        NULL
    );

    IF v_result->>'status' <> 'sent' THEN
        RAISE EXCEPTION 'Accepted provider response did not mark the job sent.';
    END IF;

    SELECT id INTO v_email_job
    FROM public.notification_jobs
    WHERE digital_gift_id = '40000000-0000-4000-8000-000000000031'
      AND channel = 'email';

    v_result := public.suppress_notification_contact(
        'recipient@example.com',
        'email',
        'email',
        'transactional',
        'recipient_opt_out',
        'recipient',
        '40000000-0000-4000-8000-000000000031'
    );

    IF v_result->>'suppressed' <> 'true' THEN
        RAISE EXCEPTION 'Recipient suppression was not recorded.';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM public.notification_consents
        WHERE related_gift_id = '40000000-0000-4000-8000-000000000031'
          AND channel = 'email'
          AND consent_status = 'withdrawn'
          AND withdrawn_at IS NOT NULL
    ) THEN
        RAISE EXCEPTION 'Suppression did not withdraw the corresponding consent.';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM public.notification_contact_suppressions
        WHERE channel = 'email'
          AND purpose = 'transactional'
          AND contact_hash = private.notification_contact_hash('recipient@example.com')
    ) OR EXISTS (
        SELECT 1 FROM public.notification_contact_suppressions
        WHERE channel = 'email'
          AND purpose = 'transactional'
          AND contact_hash = pg_catalog.convert_to('recipient@example.com', 'UTF8')
    ) THEN
        RAISE EXCEPTION 'Suppression ledger did not store only the hashed contact.';
    END IF;

    IF EXISTS (
        SELECT 1 FROM public.notification_jobs
        WHERE digital_gift_id = '40000000-0000-4000-8000-000000000031'
          AND channel = 'email'
          AND status IN ('queued', 'scheduled', 'processing')
    ) THEN
        RAISE EXCEPTION 'Suppressed email notification remained eligible for delivery.';
    END IF;

    IF pg_catalog.has_function_privilege(
        'anon',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'authenticated',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Client roles can claim recipient notification jobs.';
    END IF;
END;
$test$;

SELECT 'Migration 038 recipient notification delivery-control tests passed.' AS result;

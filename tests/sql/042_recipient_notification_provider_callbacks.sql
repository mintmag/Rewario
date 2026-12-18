-- Stage 9.5.37 provider callback reconciliation tests.
-- Run after migrations 037-042 and the 037 smoke fixture.

DO $test$
DECLARE
    v_provider UUID;
    v_job UUID;
    v_attempt UUID;
    v_job_late_success UUID;
    v_attempt_late_success UUID;
    v_result JSONB;
    v_event_time TIMESTAMPTZ := pg_catalog.clock_timestamp();
BEGIN
    INSERT INTO public.notification_providers (
        provider_code, is_active, is_test_mode
    ) VALUES (
        'termii', TRUE, FALSE
    )
    ON CONFLICT (provider_code) DO UPDATE
       SET is_active = TRUE, is_test_mode = FALSE
    RETURNING id INTO v_provider;

    INSERT INTO public.notification_jobs (
        job_reference, recipient_contact, contact_type, channel, purpose,
        category, digital_gift_id, status, max_attempts, attempt_count,
        expires_at, idempotency_key
    ) VALUES (
        'RWCBTEST0000000000000000000001',
        '+2348000000000', 'phone', 'sms', 'transactional',
        'gift_received', '40000000-0000-4000-8000-000000000031',
        'sent', 3, 1, pg_catalog.clock_timestamp() + INTERVAL '7 days',
        'stage-9-5-37-callback-test'
    ) RETURNING id INTO v_job;

    INSERT INTO public.notification_attempts (
        notification_job_id, attempt_number, provider_id, provider_message_id, status
    ) VALUES (
        v_job, 1, v_provider, 'termii-callback-message-unique-042', 'accepted'
    ) RETURNING id INTO v_attempt;

    v_result := public.record_recipient_notification_delivery_event(
        'termii', 'termii-callback-message-unique-042',
        'termii-event-delivered-042', 'delivered', v_event_time,
        '{"provider":"termii","provider_status":"delivered"}'::JSONB
    );

    IF v_result->>'processed' <> 'true' OR v_result->>'duplicate' <> 'false' THEN
        RAISE EXCEPTION 'A valid delivered callback was not recorded: %', v_result;
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM public.notification_jobs
        WHERE id = v_job AND status = 'delivered'
    ) OR NOT EXISTS (
        SELECT 1 FROM public.notification_attempts
        WHERE id = v_attempt AND status = 'delivered'
    ) THEN
        RAISE EXCEPTION 'Delivered callback did not update the attempt and job.';
    END IF;

    v_result := public.record_recipient_notification_delivery_event(
        'termii', 'termii-callback-message-unique-042',
        'termii-event-delivered-042', 'delivered', v_event_time,
        '{"provider":"termii","provider_status":"delivered"}'::JSONB
    );
    IF v_result->>'duplicate' <> 'true' THEN
        RAISE EXCEPTION 'Duplicate provider callback was not idempotent.';
    END IF;

    v_result := public.record_recipient_notification_delivery_event(
        'termii', 'termii-callback-message-unique-042',
        'termii-event-read-042', 'read', v_event_time + INTERVAL '1 second',
        '{"provider":"termii","provider_status":"read"}'::JSONB
    );
    IF v_result->>'processed' <> 'true' THEN
        RAISE EXCEPTION 'Read callback was not accepted.';
    END IF;

    v_result := public.record_recipient_notification_delivery_event(
        'termii', 'termii-callback-message-unique-042',
        'termii-event-late-failure-042', 'failed', v_event_time + INTERVAL '2 seconds',
        '{"provider":"termii","provider_status":"failed"}'::JSONB
    );
    IF v_result->>'ignored_stale' <> 'true' THEN
        RAISE EXCEPTION 'A late failure callback regressed a read notification.';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM public.notification_jobs
        WHERE id = v_job AND status = 'read'
    ) OR NOT EXISTS (
        SELECT 1 FROM public.notification_attempts
        WHERE id = v_attempt AND status = 'read'
    ) THEN
        RAISE EXCEPTION 'A late failure callback regressed the read state.';
    END IF;

    v_result := public.record_recipient_notification_delivery_event(
        'resend', 'termii-callback-message-unique-042',
        'wrong-provider-event-042', 'delivered', v_event_time,
        '{}'::JSONB
    );
    IF v_result->>'processed' <> 'false' THEN
        RAISE EXCEPTION 'A callback from the wrong provider matched an attempt.';
    END IF;

    IF EXISTS (
        SELECT 1 FROM public.notification_delivery_events
        WHERE notification_attempt_id = v_attempt
          AND provider_payload ?| ARRAY['recipient', 'email', 'phone', 'message', 'body', 'token']
    ) THEN
        RAISE EXCEPTION 'Sensitive provider payload fields were persisted.';
    END IF;

    -- A later, cryptographically authenticated delivery confirmation
    -- supersedes a provisional failure when callbacks arrive out of order.
    INSERT INTO public.notification_jobs (
        job_reference, recipient_contact, contact_type, channel, purpose,
        category, digital_gift_id, status, max_attempts, attempt_count,
        expires_at, idempotency_key
    ) VALUES (
        'RWCBTEST0000000000000000000002',
        '+2348000000001', 'phone', 'sms', 'transactional',
        'gift_received', '40000000-0000-4000-8000-000000000031',
        'sent', 3, 1, pg_catalog.clock_timestamp() + INTERVAL '7 days',
        'stage-9-5-37-late-success-test'
    ) RETURNING id INTO v_job_late_success;

    INSERT INTO public.notification_attempts (
        notification_job_id, attempt_number, provider_id, provider_message_id, status
    ) VALUES (
        v_job_late_success, 1, v_provider, 'termii-callback-message-late-success-042', 'accepted'
    ) RETURNING id INTO v_attempt_late_success;

    PERFORM public.record_recipient_notification_delivery_event(
        'termii', 'termii-callback-message-late-success-042',
        'termii-event-failure-before-delivery-042', 'failed', v_event_time,
        '{"provider":"termii","provider_status":"failed"}'::JSONB
    );

    IF NOT EXISTS (
        SELECT 1 FROM public.notification_jobs
        WHERE id = v_job_late_success AND status = 'failed'
    ) THEN
        RAISE EXCEPTION 'A provider failure callback did not mark the undelivered job failed.';
    END IF;

    v_result := public.record_recipient_notification_delivery_event(
        'termii', 'termii-callback-message-late-success-042',
        'termii-event-stale-delivery-042', 'delivered', v_event_time - INTERVAL '1 second',
        '{"provider":"termii","provider_status":"delivered","recipient":"+2348000000001","message":"must not persist"}'::JSONB
    );
    IF v_result->>'ignored_stale' <> 'true' THEN
        RAISE EXCEPTION 'A stale success callback older than a failure was not ignored.';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM public.notification_delivery_events
        WHERE provider_event_id = 'termii-event-stale-delivery-042'
          AND provider_payload = '{"provider":"termii","provider_status":"delivered"}'::JSONB
    ) THEN
        RAISE EXCEPTION 'The callback RPC did not enforce its SQL-level metadata allow-list.';
    END IF;

    PERFORM public.record_recipient_notification_delivery_event(
        'termii', 'termii-callback-message-late-success-042',
        'termii-event-delivered-after-failure-042', 'delivered', v_event_time + INTERVAL '1 second',
        '{"provider":"termii","provider_status":"delivered"}'::JSONB
    );

    IF NOT EXISTS (
        SELECT 1 FROM public.notification_jobs
        WHERE id = v_job_late_success AND status = 'delivered'
    ) OR NOT EXISTS (
        SELECT 1 FROM public.notification_attempts
        WHERE id = v_attempt_late_success AND status = 'delivered'
    ) THEN
        RAISE EXCEPTION 'A later provider delivery confirmation did not supersede the earlier failure.';
    END IF;

    IF pg_catalog.has_function_privilege(
        'anon',
        'public.record_recipient_notification_delivery_event(text,text,text,text,timestamp with time zone,jsonb)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'authenticated',
        'public.record_recipient_notification_delivery_event(text,text,text,text,timestamp with time zone,jsonb)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Client roles can invoke the provider callback RPC.';
    END IF;
END;
$test$;

SELECT 'Stage 9.5.37 provider delivery callback tests passed.' AS result;

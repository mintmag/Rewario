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
    v_suppression_count INTEGER;
BEGIN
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

    SELECT * INTO v_job
    FROM public.notification_jobs
    WHERE digital_gift_id = '40000000-0000-4000-8000-000000000031'
      AND channel = 'email';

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

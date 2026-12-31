-- Gift notification consent and queue integration tests.
-- Run after fixture 037 and migration 037.

INSERT INTO auth.users (id)
VALUES
    ('20000000-0000-4000-8000-000000000031'),
    ('20000000-0000-4000-8000-000000000032'),
    ('20000000-0000-4000-8000-000000000033');

INSERT INTO public.digital_gifts (
    id, sender_user_id, gift_reference, recipient_name,
    recipient_email, recipient_whatsapp_phone, recipient_sms_phone,
    sender_display_mode, sender_display_name, company_name, company_logo_url, status
)
VALUES
(
    '40000000-0000-4000-8000-000000000031',
    '20000000-0000-4000-8000-000000000031',
    'RWCONSENTTEST0000000000000001',
    'Gift Recipient',
    'recipient@example.com',
    '+2348012345678',
    '+2348098765432',
    'named',
    'Sender Name',
    NULL,
    NULL,
    'activated'
),
(
    '40000000-0000-4000-8000-000000000032',
    '20000000-0000-4000-8000-000000000032',
    'RWCONSENTTEST0000000000000002',
    'Second Recipient',
    'second@example.com',
    NULL,
    NULL,
    'anonymous',
    NULL,
    NULL,
    NULL,
    'activated'
),
(
    '40000000-0000-4000-8000-000000000033',
    '20000000-0000-4000-8000-000000000033',
    'RWCONSENTTEST0000000000000003',
    NULL,
    NULL,
    NULL,
    NULL,
    'anonymous',
    NULL,
    NULL,
    NULL,
    'activated'
);

INSERT INTO public.gift_credential_outbox (gift_id)
VALUES
    ('40000000-0000-4000-8000-000000000031'),
    ('40000000-0000-4000-8000-000000000032'),
    ('40000000-0000-4000-8000-000000000033');

DO $test$
DECLARE
    v_consent JSONB;
    v_queue JSONB;
    v_duplicate JSONB;
BEGIN
    -- A sender cannot create consent for a gift they do not own.
    BEGIN
        PERFORM public.record_gift_notification_consent(
            '40000000-0000-4000-8000-000000000031',
            '20000000-0000-4000-8000-000000000032',
            TRUE
        );
        RAISE EXCEPTION 'Wrong sender was able to attest recipient notification consent.';
    EXCEPTION
        WHEN OTHERS THEN
            IF SQLERRM = 'Wrong sender was able to attest recipient notification consent.' THEN
                RAISE;
            END IF;
    END;

    -- Explicit opt-in records separate consent for email, WhatsApp and SMS.
    v_consent := public.record_gift_notification_consent(
        '40000000-0000-4000-8000-000000000031',
        '20000000-0000-4000-8000-000000000031',
        TRUE
    );

    IF (v_consent->>'consented')::BOOLEAN IS NOT TRUE
       OR (v_consent->>'channels_recorded')::INTEGER <> 3
    THEN
        RAISE EXCEPTION 'Explicit recipient consent did not record all three supplied channels.';
    END IF;

    IF (
        SELECT COUNT(*)
        FROM public.notification_consents
        WHERE related_gift_id = '40000000-0000-4000-8000-000000000031'
          AND consent_status = 'granted'
          AND purpose = 'transactional'
    ) <> 3 THEN
        RAISE EXCEPTION 'Expected one consent record per recipient channel.';
    END IF;

    -- Duplicate calls are idempotent and do not create duplicate consent rows.
    v_consent := public.record_gift_notification_consent(
        '40000000-0000-4000-8000-000000000031',
        '20000000-0000-4000-8000-000000000031',
        TRUE
    );

    IF (v_consent->>'channels_recorded')::INTEGER <> 0
       OR (
           SELECT COUNT(*)
           FROM public.notification_consents
           WHERE related_gift_id = '40000000-0000-4000-8000-000000000031'
       ) <> 3
    THEN
        RAISE EXCEPTION 'Duplicate consent call created duplicate channel records.';
    END IF;

    -- Consent defaults to false; supplying a contact does not authorize sending.
    v_consent := public.record_gift_notification_consent(
        '40000000-0000-4000-8000-000000000032',
        '20000000-0000-4000-8000-000000000032',
        FALSE
    );

    IF (v_consent->>'consented')::BOOLEAN IS NOT FALSE
       OR EXISTS (
           SELECT 1
           FROM public.notification_consents
           WHERE related_gift_id = '40000000-0000-4000-8000-000000000032'
       )
    THEN
        RAISE EXCEPTION 'Recipient notification consent was recorded without explicit attestation.';
    END IF;

    -- A true attestation without any recipient contact is rejected.
    BEGIN
        PERFORM public.record_gift_notification_consent(
            '40000000-0000-4000-8000-000000000033',
            '20000000-0000-4000-8000-000000000033',
            TRUE
        );
        RAISE EXCEPTION 'Consent without a contact destination was accepted.';
    EXCEPTION
        WHEN OTHERS THEN
            IF SQLERRM = 'Consent without a contact destination was accepted.' THEN
                RAISE;
            END IF;
    END;

    -- Only consented, matching channels create recipient notification jobs.
    v_queue := public.queue_gift_recipient_notifications(
        '40000000-0000-4000-8000-000000000031'
    );

    IF (v_queue->>'queued')::INTEGER <> 3 THEN
        RAISE EXCEPTION 'Expected three recipient notification jobs for the consented gift.';
    END IF;

    IF (
        SELECT COUNT(*)
        FROM public.notification_jobs
        WHERE digital_gift_id = '40000000-0000-4000-8000-000000000031'
          AND status = 'queued'
          AND purpose = 'transactional'
    ) <> 3 THEN
        RAISE EXCEPTION 'Recipient notification jobs were not queued for all consented channels.';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM public.notification_jobs
        WHERE digital_gift_id = '40000000-0000-4000-8000-000000000031'
          AND (
              rendered_content IS NOT NULL
              OR recipient_user_id IS NOT NULL
              OR content_metadata ? 'reveal_pin'
              OR content_metadata ? 'redemption_secret'
              OR content_metadata ? 'credential'
          )
    ) THEN
        RAISE EXCEPTION 'Recipient notification job contains raw credentials or requires a recipient account.';
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM public.notification_jobs
        WHERE digital_gift_id = '40000000-0000-4000-8000-000000000031'
          AND channel = 'whatsapp'
          AND recipient_contact = '+2348012345678'
          AND contact_type = 'whatsapp'
    ) OR NOT EXISTS (
        SELECT 1
        FROM public.notification_jobs
        WHERE digital_gift_id = '40000000-0000-4000-8000-000000000031'
          AND channel = 'sms'
          AND recipient_contact = '+2348098765432'
          AND contact_type = 'phone'
    ) OR NOT EXISTS (
        SELECT 1
        FROM public.notification_jobs
        WHERE digital_gift_id = '40000000-0000-4000-8000-000000000031'
          AND channel = 'email'
          AND recipient_contact = 'recipient@example.com'
          AND contact_type = 'email'
    ) THEN
        RAISE EXCEPTION 'SMS, WhatsApp and email contact channels were not kept separate.';
    END IF;

    -- Queue retries are idempotent.
    v_duplicate := public.queue_gift_recipient_notifications(
        '40000000-0000-4000-8000-000000000031'
    );

    IF (v_duplicate->>'queued')::INTEGER <> 0
       OR (
           SELECT COUNT(*)
           FROM public.notification_jobs
           WHERE digital_gift_id = '40000000-0000-4000-8000-000000000031'
       ) <> 3
    THEN
        RAISE EXCEPTION 'Notification queue retry created duplicate jobs.';
    END IF;

    -- A gift without consent produces no recipient-facing jobs.
    v_queue := public.queue_gift_recipient_notifications(
        '40000000-0000-4000-8000-000000000032'
    );

    IF (v_queue->>'queued')::INTEGER <> 0
       OR EXISTS (
           SELECT 1
           FROM public.notification_jobs
           WHERE digital_gift_id = '40000000-0000-4000-8000-000000000032'
       )
    THEN
        RAISE EXCEPTION 'Recipient notification jobs were queued without consent.';
    END IF;

    IF pg_catalog.has_function_privilege(
        'anon',
        'public.record_gift_notification_consent(uuid,uuid,boolean)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'authenticated',
        'public.record_gift_notification_consent(uuid,uuid,boolean)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.queue_gift_recipient_notifications(uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'authenticated',
        'public.queue_gift_recipient_notifications(uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Client roles can directly mutate recipient notification consent or jobs.';
    END IF;
END;
$test$;

SELECT 'Migration 037 gift notification consent and queue tests passed.' AS result;

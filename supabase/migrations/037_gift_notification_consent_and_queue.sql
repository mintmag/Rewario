-- ============================================================
-- REWARIO
-- STAGE 9.5.35
-- MIGRATION 037 — GIFT RECIPIENT NOTIFICATION CONSENT AND QUEUE
--
-- Records sender attestation for each supplied recipient channel.
-- After secure activation, creates notification jobs containing
-- template metadata only; no gift credentials are placed in jobs.
-- ============================================================

BEGIN;

ALTER TABLE public.notification_consents
    ADD COLUMN IF NOT EXISTS related_gift_id UUID
        REFERENCES public.digital_gifts(id)
        ON DELETE RESTRICT,
    ADD COLUMN IF NOT EXISTS attested_by_user_id UUID
        REFERENCES auth.users(id)
        ON DELETE SET NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_notification_consents_gift_channel
ON public.notification_consents (related_gift_id, channel)
WHERE related_gift_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.record_gift_notification_consent(
    p_gift_id UUID,
    p_sender_user_id UUID,
    p_attested BOOLEAN
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_gift public.digital_gifts%ROWTYPE;
    v_inserted INTEGER := 0;
    v_rows INTEGER := 0;
    v_attested_at TIMESTAMPTZ := pg_catalog.clock_timestamp();
    v_statement TEXT :=
        'I confirm that the recipient has agreed to receive a one-time transactional notification about this gift at the contact details supplied.';
BEGIN
    IF p_gift_id IS NULL OR p_sender_user_id IS NULL OR p_attested IS NULL THEN
        RAISE EXCEPTION 'Gift notification consent request is invalid.';
    END IF;

    SELECT *
    INTO v_gift
    FROM public.digital_gifts g
    WHERE g.id = p_gift_id
      AND g.sender_user_id = p_sender_user_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Gift notification consent does not belong to this sender.';
    END IF;

    IF p_attested = FALSE THEN
        RETURN pg_catalog.jsonb_build_object(
            'gift_id', v_gift.id,
            'consented', FALSE,
            'channels_recorded', 0
        );
    END IF;

    IF v_gift.recipient_email IS NULL
       AND v_gift.recipient_whatsapp_phone IS NULL
       AND v_gift.recipient_sms_phone IS NULL
    THEN
        RAISE EXCEPTION 'Recipient notification consent requires at least one contact destination.';
    END IF;

    IF v_gift.recipient_email IS NOT NULL THEN
        INSERT INTO public.notification_consents (
            user_id,
            contact_type,
            contact_value,
            country_code,
            channel,
            purpose,
            consent_status,
            lawful_basis,
            consent_source,
            consent_text_version,
            consent_evidence,
            granted_at,
            related_gift_id,
            attested_by_user_id
        )
        VALUES (
            NULL,
            'email',
            v_gift.recipient_email,
            'NG',
            'email',
            'transactional',
            'granted',
            'sender_attestation',
            'gift_sender_attestation',
            'rewario-gift-notification-v1',
            pg_catalog.jsonb_build_object(
                'gift_id', v_gift.id,
                'sender_user_id', p_sender_user_id,
                'statement', v_statement,
                'attested_at', v_attested_at
            ),
            v_attested_at,
            v_gift.id,
            p_sender_user_id
        )
        ON CONFLICT (related_gift_id, channel)
        WHERE related_gift_id IS NOT NULL
        DO NOTHING;
        GET DIAGNOSTICS v_rows = ROW_COUNT;
        v_inserted := v_inserted + v_rows;
    END IF;

    IF v_gift.recipient_whatsapp_phone IS NOT NULL THEN
        INSERT INTO public.notification_consents (
            user_id, contact_type, contact_value, country_code, channel,
            purpose, consent_status, lawful_basis, consent_source,
            consent_text_version, consent_evidence, granted_at,
            related_gift_id, attested_by_user_id
        )
        VALUES (
            NULL, 'whatsapp', v_gift.recipient_whatsapp_phone, 'NG', 'whatsapp',
            'transactional', 'granted', 'sender_attestation',
            'gift_sender_attestation', 'rewario-gift-notification-v1',
            pg_catalog.jsonb_build_object(
                'gift_id', v_gift.id,
                'sender_user_id', p_sender_user_id,
                'statement', v_statement,
                'attested_at', v_attested_at
            ),
            v_attested_at, v_gift.id, p_sender_user_id
        )
        ON CONFLICT (related_gift_id, channel)
        WHERE related_gift_id IS NOT NULL
        DO NOTHING;
        GET DIAGNOSTICS v_rows = ROW_COUNT;
        v_inserted := v_inserted + v_rows;
    END IF;

    IF v_gift.recipient_sms_phone IS NOT NULL THEN
        INSERT INTO public.notification_consents (
            user_id, contact_type, contact_value, country_code, channel,
            purpose, consent_status, lawful_basis, consent_source,
            consent_text_version, consent_evidence, granted_at,
            related_gift_id, attested_by_user_id
        )
        VALUES (
            NULL, 'phone', v_gift.recipient_sms_phone, 'NG', 'sms',
            'transactional', 'granted', 'sender_attestation',
            'gift_sender_attestation', 'rewario-gift-notification-v1',
            pg_catalog.jsonb_build_object(
                'gift_id', v_gift.id,
                'sender_user_id', p_sender_user_id,
                'statement', v_statement,
                'attested_at', v_attested_at
            ),
            v_attested_at, v_gift.id, p_sender_user_id
        )
        ON CONFLICT (related_gift_id, channel)
        WHERE related_gift_id IS NOT NULL
        DO NOTHING;
        GET DIAGNOSTICS v_rows = ROW_COUNT;
        v_inserted := v_inserted + v_rows;
    END IF;

    RETURN pg_catalog.jsonb_build_object(
        'gift_id', v_gift.id,
        'consented', TRUE,
        'channels_recorded', v_inserted
    );
END;
$function$;

CREATE OR REPLACE FUNCTION public.queue_gift_recipient_notifications(
    p_gift_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_gift public.digital_gifts%ROWTYPE;
    v_outbox_id UUID;
    v_inserted INTEGER := 0;
BEGIN
    IF p_gift_id IS NULL THEN
        RAISE EXCEPTION 'Gift notification queue request is invalid.';
    END IF;

    SELECT *
    INTO v_gift
    FROM public.digital_gifts g
    WHERE g.id = p_gift_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Gift was not found for recipient notification queueing.';
    END IF;

    IF v_gift.status NOT IN (
        'activated', 'delivered', 'scheduled', 'opened', 'partially_redeemed'
    ) THEN
        RAISE EXCEPTION 'Gift is not eligible for recipient notification queueing.';
    END IF;

    SELECT o.id
    INTO v_outbox_id
    FROM public.gift_credential_outbox o
    WHERE o.gift_id = v_gift.id;

    IF v_outbox_id IS NULL THEN
        RAISE EXCEPTION 'Gift secure credential activation record is missing.';
    END IF;

    INSERT INTO public.notification_jobs (
        job_reference,
        recipient_user_id,
        recipient_name,
        recipient_contact,
        contact_type,
        country_code,
        channel,
        purpose,
        category,
        subject,
        rendered_content,
        content_metadata,
        related_entity_type,
        related_entity_id,
        digital_gift_id,
        priority,
        status,
        next_attempt_at,
        expires_at,
        max_attempts,
        attempt_count,
        idempotency_key,
        requires_acknowledgement
    )
    SELECT
        'RWGIFTNOTICE'
            || pg_catalog.upper(pg_catalog.replace(v_gift.id::TEXT, '-', ''))
            || pg_catalog.upper(pg_catalog.left(c.channel, 3)),
        NULL,
        v_gift.recipient_name,
        c.contact_value,
        c.contact_type,
        'NG',
        c.channel,
        'transactional',
        'gift_received',
        CASE WHEN c.channel = 'email'
            THEN 'A Rewario gift is waiting for you'
            ELSE NULL
        END,
        NULL,
        pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
            'template_code', 'rewario_gift_received_v1',
            'gift_reference', v_gift.gift_reference,
            'recipient_name', v_gift.recipient_name,
            'sender_display_mode', v_gift.sender_display_mode,
            'sender_display_name', CASE
                WHEN v_gift.sender_display_mode = 'named'
                    THEN v_gift.sender_display_name
                WHEN v_gift.sender_display_mode = 'company'
                    THEN v_gift.company_name
                ELSE NULL
            END,
            'company_logo_url', CASE
                WHEN v_gift.sender_display_mode = 'company'
                    THEN v_gift.company_logo_url
                ELSE NULL
            END
        )),
        'gift',
        v_gift.id,
        v_gift.id,
        10,
        'queued',
        pg_catalog.clock_timestamp(),
        pg_catalog.clock_timestamp() + INTERVAL '7 days',
        3,
        0,
        'gift-recipient-notice:' || v_gift.id::TEXT || ':' || c.channel,
        FALSE
    FROM public.notification_consents c
    WHERE c.related_gift_id = v_gift.id
      AND c.consent_status = 'granted'
      AND c.withdrawn_at IS NULL
      AND c.purpose = 'transactional'
      AND (c.expires_at IS NULL OR c.expires_at > pg_catalog.clock_timestamp())
      AND (
          (c.channel = 'email'
              AND c.contact_type = 'email'
              AND c.contact_value = v_gift.recipient_email)
          OR
          (c.channel = 'whatsapp'
              AND c.contact_type = 'whatsapp'
              AND c.contact_value = v_gift.recipient_whatsapp_phone)
          OR
          (c.channel = 'sms'
              AND c.contact_type = 'phone'
              AND c.contact_value = v_gift.recipient_sms_phone)
      )
    ON CONFLICT (idempotency_key) DO NOTHING;

    GET DIAGNOSTICS v_inserted = ROW_COUNT;

    RETURN pg_catalog.jsonb_build_object(
        'gift_id', v_gift.id,
        'queued', v_inserted,
        'credential_outbox_id', v_outbox_id
    );
END;
$function$;

REVOKE ALL ON FUNCTION public.record_gift_notification_consent(UUID, UUID, BOOLEAN)
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.queue_gift_recipient_notifications(UUID)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.record_gift_notification_consent(UUID, UUID, BOOLEAN)
TO service_role;

GRANT EXECUTE ON FUNCTION public.queue_gift_recipient_notifications(UUID)
TO service_role;

DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.record_gift_notification_consent(uuid,uuid,boolean)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.queue_gift_recipient_notifications(uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 037 verification failed: service_role cannot record consent or queue notices.';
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
        RAISE EXCEPTION 'Migration 037 verification failed: client roles can mutate recipient notification consent or jobs.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.record_gift_notification_consent(UUID, UUID, BOOLEAN) IS
'Records the sender attestation for the supplied recipient contact channels. Consent is false by default and stored per gift/channel.';

COMMENT ON FUNCTION public.queue_gift_recipient_notifications(UUID) IS
'Creates recipient-facing transactional notification jobs only for channels with an explicit, unexpired sender attestation. Jobs contain template metadata and never contain gift credentials.';

COMMIT;

-- ============================================================
-- END OF MIGRATION 037
-- ============================================================

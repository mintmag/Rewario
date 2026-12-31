-- ============================================================
-- REWARIO
-- STAGE 9.5.37
-- MIGRATION 042 — PROVIDER DELIVERY CALLBACK RECONCILIATION
--
-- Provider callbacks are authenticated at the Edge Function boundary.
-- This RPC resolves only recipient gift-notification attempts, stores
-- sanitized event metadata, and applies monotonic delivery progression.
-- ============================================================

BEGIN;

CREATE OR REPLACE FUNCTION public.record_recipient_notification_delivery_event(
    p_provider_code TEXT,
    p_provider_message_id TEXT,
    p_provider_event_id TEXT,
    p_event_type TEXT,
    p_event_timestamp TIMESTAMPTZ,
    p_sanitized_metadata JSONB DEFAULT '{}'::JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_provider_id UUID;
    v_attempt_id UUID;
    v_job_id UUID;
    v_channel TEXT;
    v_attempt_status TEXT;
    v_job_status TEXT;
    v_event_type TEXT := p_event_type;
    v_timestamp TIMESTAMPTZ := COALESCE(p_event_timestamp, pg_catalog.clock_timestamp());
    v_inserted UUID;
    v_current_rank INTEGER;
    v_incoming_rank INTEGER;
    v_latest_success TIMESTAMPTZ;
    v_latest_failure TIMESTAMPTZ;
    v_metadata JSONB;
    v_match_count INTEGER;
BEGIN
    IF p_provider_code NOT IN ('termii', 'meta_whatsapp', 'resend')
       OR p_provider_message_id IS NULL OR pg_catalog.length(p_provider_message_id) NOT BETWEEN 1 AND 255
       OR p_provider_event_id IS NULL OR pg_catalog.length(p_provider_event_id) NOT BETWEEN 1 AND 255
       OR v_event_type NOT IN ('sent', 'delivered', 'read', 'failed', 'undelivered', 'expired')
       OR v_timestamp > pg_catalog.clock_timestamp() + INTERVAL '10 minutes'
       OR v_timestamp < pg_catalog.clock_timestamp() - INTERVAL '30 days'
       OR pg_catalog.jsonb_typeof(COALESCE(p_sanitized_metadata, '{}'::JSONB)) <> 'object'
    THEN
        RETURN pg_catalog.jsonb_build_object('processed', false, 'reason', 'invalid_event');
    END IF;

    SELECT id INTO v_provider_id
    FROM public.notification_providers
    WHERE provider_code = p_provider_code;

    IF v_provider_id IS NULL THEN
        RETURN pg_catalog.jsonb_build_object('processed', false, 'reason', 'unmatched');
    END IF;

    -- Persist only the small provider/status allow-list, even if a future
    -- internal caller accidentally passes a wider metadata object.
    v_metadata := pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
        'provider', CASE WHEN p_sanitized_metadata->>'provider' IN ('termii','meta_whatsapp','resend')
                         THEN p_sanitized_metadata->>'provider' ELSE NULL END,
        'provider_status', CASE WHEN pg_catalog.length(p_sanitized_metadata->>'provider_status') <= 64
                                THEN p_sanitized_metadata->>'provider_status' ELSE NULL END,
        'provider_event_type', CASE WHEN pg_catalog.length(p_sanitized_metadata->>'provider_event_type') <= 64
                                    THEN p_sanitized_metadata->>'provider_event_type' ELSE NULL END
    ));

    -- Fail closed if a provider reuses a message ID across attempts.
    SELECT pg_catalog.count(*) INTO v_match_count
    FROM public.notification_attempts a
    JOIN public.notification_jobs j ON j.id = a.notification_job_id
    WHERE a.provider_id = v_provider_id
      AND a.provider_message_id = p_provider_message_id
      AND j.category = 'gift_received'
      AND j.purpose = 'transactional';

    IF v_match_count <> 1 THEN
        RETURN pg_catalog.jsonb_build_object('processed', false, 'reason', 'unmatched_or_ambiguous');
    END IF;

    -- Exact provider message ID must identify one and only one attempt.
    SELECT a.id, a.notification_job_id, j.channel, a.status, j.status
      INTO v_attempt_id, v_job_id, v_channel, v_attempt_status, v_job_status
    FROM public.notification_attempts a
    JOIN public.notification_jobs j ON j.id = a.notification_job_id
    WHERE a.provider_id = v_provider_id
      AND a.provider_message_id = p_provider_message_id
      AND j.category = 'gift_received'
      AND j.purpose = 'transactional'
    FOR UPDATE OF a, j;

    IF v_attempt_id IS NULL THEN
        RETURN pg_catalog.jsonb_build_object('processed', false, 'reason', 'unmatched');
    END IF;

    IF (p_provider_code = 'termii' AND v_channel <> 'sms')
       OR (p_provider_code = 'meta_whatsapp' AND v_channel <> 'whatsapp')
       OR (p_provider_code = 'resend' AND v_channel <> 'email')
    THEN
        RETURN pg_catalog.jsonb_build_object('processed', false, 'reason', 'channel_mismatch');
    END IF;

    -- A duplicate provider event is a successful idempotent no-op.
    INSERT INTO public.notification_delivery_events (
        notification_job_id, notification_attempt_id, provider_id,
        provider_event_id, event_type, event_timestamp, provider_payload, processed_at
    )
    VALUES (
        v_job_id, v_attempt_id, v_provider_id,
        p_provider_event_id, v_event_type, v_timestamp,
        v_metadata, pg_catalog.clock_timestamp()
    )
    ON CONFLICT (provider_id, provider_event_id)
      WHERE provider_event_id IS NOT NULL
    DO NOTHING
    RETURNING id INTO v_inserted;

    IF v_inserted IS NULL THEN
        RETURN pg_catalog.jsonb_build_object('processed', true, 'duplicate', true);
    END IF;

    SELECT MAX(event_timestamp) INTO v_latest_success
    FROM public.notification_delivery_events
    WHERE notification_attempt_id = v_attempt_id
      AND event_type IN ('sent', 'delivered', 'read')
      AND id <> v_inserted;

    SELECT MAX(event_timestamp) INTO v_latest_failure
    FROM public.notification_delivery_events
    WHERE notification_attempt_id = v_attempt_id
      AND event_type IN ('failed', 'undelivered', 'expired')
      AND id <> v_inserted;

    -- A failure arriving after a successful delivery/read event cannot
    -- downgrade the known-good state. Likewise, an older success callback
    -- cannot overwrite a newer provider failure callback.
    IF v_event_type IN ('failed', 'undelivered', 'expired')
       AND (v_attempt_status IN ('sent', 'delivered', 'read') OR v_latest_success IS NOT NULL)
    THEN
        RETURN pg_catalog.jsonb_build_object('processed', true, 'ignored_stale', true);
    END IF;

    v_current_rank := CASE v_attempt_status
        WHEN 'read' THEN 3 WHEN 'delivered' THEN 2 WHEN 'sent' THEN 1
        WHEN 'accepted' THEN 0 ELSE -1 END;
    v_incoming_rank := CASE v_event_type
        WHEN 'read' THEN 3 WHEN 'delivered' THEN 2 WHEN 'sent' THEN 1 ELSE -1 END;

    IF v_incoming_rank >= 0 AND v_incoming_rank >= v_current_rank
       AND (v_latest_success IS NULL OR v_timestamp >= v_latest_success)
       AND (v_latest_failure IS NULL OR v_timestamp >= v_latest_failure)
    THEN
        UPDATE public.notification_attempts
        SET status = v_event_type,
            completed_at = COALESCE(completed_at, v_timestamp),
            error_code = NULL,
            error_message = NULL
        WHERE id = v_attempt_id;

        UPDATE public.notification_jobs
        SET status = CASE v_event_type
                WHEN 'read' THEN 'read'
                WHEN 'delivered' THEN 'delivered'
                ELSE CASE WHEN status IN ('read','delivered') THEN status ELSE 'sent' END
            END,
            updated_at = pg_catalog.clock_timestamp()
        WHERE id = v_job_id
          AND status NOT IN ('cancelled', 'expired');
    ELSIF v_incoming_rank >= 0
       AND v_latest_failure IS NOT NULL
       AND v_timestamp < v_latest_failure
    THEN
        RETURN pg_catalog.jsonb_build_object('processed', true, 'ignored_stale', true);
    ELSIF v_event_type IN ('failed', 'undelivered', 'expired')
       AND v_attempt_status NOT IN ('sent', 'delivered', 'read')
    THEN
        UPDATE public.notification_attempts
        SET status = CASE WHEN v_event_type = 'expired' THEN 'undelivered' ELSE v_event_type END,
            completed_at = COALESCE(completed_at, v_timestamp),
            error_code = 'PROVIDER_DELIVERY_' || pg_catalog.upper(v_event_type),
            error_message = 'Provider reported recipient notification delivery failure.'
        WHERE id = v_attempt_id;

        UPDATE public.notification_jobs
        SET status = 'failed',
            last_error_code = 'PROVIDER_DELIVERY_' || pg_catalog.upper(v_event_type),
            last_error_message = 'Provider reported recipient notification delivery failure.',
            updated_at = pg_catalog.clock_timestamp()
        WHERE id = v_job_id
          AND status NOT IN ('cancelled', 'expired', 'delivered', 'read');
    END IF;

    RETURN pg_catalog.jsonb_build_object('processed', true, 'duplicate', false);
END;
$function$;

REVOKE ALL ON FUNCTION public.record_recipient_notification_delivery_event(TEXT, TEXT, TEXT, TEXT, TIMESTAMPTZ, JSONB)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_recipient_notification_delivery_event(TEXT, TEXT, TEXT, TEXT, TIMESTAMPTZ, JSONB)
TO service_role;

DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.record_recipient_notification_delivery_event(text,text,text,text,timestamp with time zone,jsonb)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.record_recipient_notification_delivery_event(text,text,text,text,timestamp with time zone,jsonb)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'authenticated',
        'public.record_recipient_notification_delivery_event(text,text,text,text,timestamp with time zone,jsonb)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 042 verification failed: callback RPC permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.record_recipient_notification_delivery_event(TEXT, TEXT, TEXT, TEXT, TIMESTAMPTZ, JSONB) IS
'Records authenticated, sanitized provider callbacks for recipient gift notifications only. Deduplicates provider event IDs and prevents delivery status regression.';

COMMIT;

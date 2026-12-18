-- ============================================================
-- REWARIO
-- STAGE 9.5.36
-- MIGRATION 040 — PRIMARY PROVIDER ROUTING AND FINAL CLAIM CHECK
--
-- Jobs are claimable only when their exact channel has one enabled
-- production primary provider. No implicit provider failover exists.
-- ============================================================

BEGIN;

CREATE OR REPLACE FUNCTION public.claim_gift_recipient_notification_jobs(
    p_limit INTEGER DEFAULT 5
)
RETURNS SETOF public.notification_jobs
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_limit INTEGER := GREATEST(1, LEAST(COALESCE(p_limit, 5), 10));
BEGIN
    -- If provider acceptance was recorded but job completion was interrupted,
    -- reconcile to sent. Never resend a message already known to be accepted.
    UPDATE public.notification_jobs j
    SET status = 'sent',
        claim_token = NULL,
        claimed_at = NULL,
        lease_expires_at = NULL,
        last_error_code = NULL,
        last_error_message = NULL,
        updated_at = pg_catalog.clock_timestamp()
    WHERE j.category = 'gift_received'
      AND j.status = 'processing'
      AND j.lease_expires_at <= pg_catalog.clock_timestamp()
      AND EXISTS (
          SELECT 1 FROM public.notification_attempts a
          WHERE a.notification_job_id = j.id
            AND a.attempt_number = j.attempt_count
            AND a.status IN ('accepted', 'sent')
            AND a.provider_message_id IS NOT NULL
      );

    -- A recorded retryable rejection may safely be retried. The worker writes
    -- these flags only when the provider outcome is known not to be ambiguous.
    UPDATE public.notification_jobs j
    SET status = 'queued',
        claim_token = NULL,
        claimed_at = NULL,
        lease_expires_at = NULL,
        next_attempt_at = pg_catalog.clock_timestamp() + INTERVAL '30 seconds',
        updated_at = pg_catalog.clock_timestamp()
    WHERE j.category = 'gift_received'
      AND j.status = 'processing'
      AND j.lease_expires_at <= pg_catalog.clock_timestamp()
      AND j.attempt_count < j.max_attempts
      AND j.expires_at > pg_catalog.clock_timestamp()
      AND EXISTS (
          SELECT 1 FROM public.notification_attempts a
          WHERE a.notification_job_id = j.id
            AND a.attempt_number = j.attempt_count
            AND a.status = 'failed'
            AND a.response_metadata->>'retryable' = 'true'
            AND a.response_metadata->>'outcome_unknown' = 'false'
      );

    -- A started/unknown attempt may have reached the provider. Treat it as
    -- terminal uncertainty instead of risking a duplicate external message.
    UPDATE public.notification_attempts a
    SET status = 'unknown',
        error_code = 'WORKER_LEASE_EXPIRED',
        error_message = 'Worker lease expired before delivery could be reconciled.',
        completed_at = pg_catalog.clock_timestamp()
    WHERE a.status = 'started'
      AND EXISTS (
          SELECT 1 FROM public.notification_jobs j
          WHERE j.id = a.notification_job_id
            AND j.category = 'gift_received'
            AND j.status = 'processing'
            AND j.lease_expires_at <= pg_catalog.clock_timestamp()
            AND a.attempt_number = j.attempt_count
      );

    UPDATE public.notification_jobs j
    SET status = 'failed',
        claim_token = NULL,
        claimed_at = NULL,
        lease_expires_at = NULL,
        last_error_code = 'NOTIFICATION_OUTCOME_UNKNOWN',
        last_error_message = 'Provider delivery outcome could not be safely reconciled; automatic resend was blocked.',
        updated_at = pg_catalog.clock_timestamp()
    WHERE j.category = 'gift_received'
      AND j.status = 'processing'
      AND j.lease_expires_at <= pg_catalog.clock_timestamp()
      AND EXISTS (
          SELECT 1 FROM public.notification_attempts a
          WHERE a.notification_job_id = j.id
            AND a.attempt_number = j.attempt_count
            AND a.status IN ('started', 'unknown', 'failed')
      );

    -- If no attempt row exists, the worker had not reached the provider call;
    -- this is the only expired lease that can safely return to the queue.
    UPDATE public.notification_jobs j
    SET status = CASE WHEN j.attempt_count < j.max_attempts THEN 'queued' ELSE 'failed' END,
        claim_token = NULL,
        claimed_at = NULL,
        lease_expires_at = NULL,
        next_attempt_at = pg_catalog.clock_timestamp(),
        last_error_code = CASE WHEN j.attempt_count < j.max_attempts THEN NULL ELSE 'NOTIFICATION_ATTEMPTS_EXHAUSTED' END,
        updated_at = pg_catalog.clock_timestamp()
    WHERE j.category = 'gift_received'
      AND j.status = 'processing'
      AND j.lease_expires_at <= pg_catalog.clock_timestamp()
      AND j.expires_at > pg_catalog.clock_timestamp()
      AND NOT EXISTS (
          SELECT 1 FROM public.notification_attempts a
          WHERE a.notification_job_id = j.id
            AND a.attempt_number = j.attempt_count
      );

    -- Cancel work that has expired, exhausted attempts, lost its consent,
    -- no longer matches the gift contact, or is explicitly suppressed.
    UPDATE public.notification_jobs j
    SET status = CASE
            WHEN j.expires_at IS NOT NULL AND j.expires_at <= pg_catalog.clock_timestamp()
                THEN 'expired'
            ELSE 'cancelled'
        END,
        claim_token = NULL,
        claimed_at = NULL,
        lease_expires_at = NULL,
        last_error_code = CASE
            WHEN j.expires_at IS NOT NULL AND j.expires_at <= pg_catalog.clock_timestamp()
                THEN 'NOTIFICATION_EXPIRED'
            ELSE 'NOTIFICATION_NOT_ELIGIBLE'
        END,
        updated_at = pg_catalog.clock_timestamp()
    WHERE j.category = 'gift_received'
      AND j.digital_gift_id IS NOT NULL
      AND j.status IN ('queued', 'scheduled', 'processing')
      AND (
          (j.expires_at IS NOT NULL AND j.expires_at <= pg_catalog.clock_timestamp())
          OR j.attempt_count >= j.max_attempts
          OR NOT EXISTS (
              SELECT 1
              FROM public.digital_gifts g
              JOIN public.notification_consents c
                ON c.related_gift_id = g.id
               AND c.channel = j.channel
               AND c.purpose = j.purpose
               AND c.consent_status = 'granted'
               AND c.withdrawn_at IS NULL
               AND (c.expires_at IS NULL OR c.expires_at > pg_catalog.clock_timestamp())
               AND c.contact_value = j.recipient_contact
              WHERE g.id = j.digital_gift_id
                AND g.status IN ('activated', 'delivered', 'scheduled', 'opened', 'partially_redeemed')
                AND (
                    (j.channel = 'email' AND j.contact_type = 'email' AND g.recipient_email = j.recipient_contact)
                    OR (j.channel = 'whatsapp' AND j.contact_type = 'whatsapp' AND g.recipient_whatsapp_phone = j.recipient_contact)
                    OR (j.channel = 'sms' AND j.contact_type = 'phone' AND g.recipient_sms_phone = j.recipient_contact)
                )
          )
          OR EXISTS (
              SELECT 1
              FROM public.notification_contact_suppressions s
              WHERE s.contact_hash = private.notification_contact_hash(j.recipient_contact)
                AND s.channel = j.channel
                AND s.purpose = j.purpose
          )
      );

    RETURN QUERY
    WITH candidates AS (
        SELECT j.id
        FROM public.notification_jobs j
        JOIN public.digital_gifts g ON g.id = j.digital_gift_id
        JOIN public.notification_consents c
          ON c.related_gift_id = g.id
         AND c.channel = j.channel
         AND c.purpose = j.purpose
         AND c.consent_status = 'granted'
         AND c.withdrawn_at IS NULL
         AND (c.expires_at IS NULL OR c.expires_at > pg_catalog.clock_timestamp())
         AND c.contact_value = j.recipient_contact
        WHERE j.category = 'gift_received'
          AND j.digital_gift_id IS NOT NULL
          AND j.status IN ('queued', 'scheduled')
          AND COALESCE(j.next_attempt_at, j.scheduled_at, pg_catalog.clock_timestamp()) <= pg_catalog.clock_timestamp()
          AND (j.expires_at IS NULL OR j.expires_at > pg_catalog.clock_timestamp())
          AND j.attempt_count < j.max_attempts
          AND EXISTS (
              SELECT 1
              FROM public.notification_provider_configs pc
              JOIN public.notification_providers p ON p.id = pc.provider_id
              WHERE pc.country_code = COALESCE(j.country_code, 'NG')
                AND pc.channel = j.channel
                AND pc.environment = 'production'
                AND pc.is_active = TRUE
                AND pc.is_primary = TRUE
                AND p.is_active = TRUE
                AND p.is_test_mode = FALSE
                AND (
                    (p.provider_code = 'termii'
                        AND j.channel = 'sms'
                        AND pc.secret_reference = 'TERMII_API_KEY'
                        AND pc.sender_identifier = 'TERMII_SENDER_ID'
                        AND pc.configuration->>'from_secret_name' = 'TERMII_FROM'
                        AND pc.configuration->>'api_base_url' = 'https://api.ng.termii.com')
                    OR (p.provider_code = 'resend'
                        AND j.channel = 'email'
                        AND pc.secret_reference = 'RESEND_API_KEY'
                        AND pc.sender_identifier = 'RESEND_FROM_EMAIL')
                    OR (p.provider_code = 'meta_whatsapp'
                        AND j.channel = 'whatsapp'
                        AND pc.secret_reference = 'META_WHATSAPP_ACCESS_TOKEN'
                        AND pc.sender_identifier = 'META_WHATSAPP_PHONE_NUMBER_ID'
                        AND pc.configuration->>'graph_api_version_secret_name' = 'META_GRAPH_API_VERSION'
                        AND pc.configuration->>'template_approved' = 'true'
                        AND pc.configuration->>'approved_template_name' ~ '^[a-z0-9_]{2,128}$'
                        AND pc.configuration->>'template_language_code' ~ '^[a-z]{2,3}(_[A-Z]{2})?$'
                        AND j.channel IN ('email', 'sms', 'whatsapp')
          )
          AND g.status IN ('activated', 'delivered', 'scheduled', 'opened', 'partially_redeemed')
          AND (
              (j.channel = 'email' AND j.contact_type = 'email' AND g.recipient_email = j.recipient_contact)
              OR (j.channel = 'whatsapp' AND j.contact_type = 'whatsapp' AND g.recipient_whatsapp_phone = j.recipient_contact)
              OR (j.channel = 'sms' AND j.contact_type = 'phone' AND g.recipient_sms_phone = j.recipient_contact)
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.notification_contact_suppressions s
              WHERE s.contact_hash = private.notification_contact_hash(j.recipient_contact)
                AND s.channel = j.channel
                AND s.purpose = j.purpose
          )
        ORDER BY j.priority ASC, COALESCE(j.next_attempt_at, j.scheduled_at, j.created_at), j.created_at
        FOR UPDATE OF j SKIP LOCKED
        LIMIT v_limit
    )
    UPDATE public.notification_jobs j
    SET status = 'processing',
        attempt_count = j.attempt_count + 1,
        claim_token = gen_random_uuid(),
        claimed_at = pg_catalog.clock_timestamp(),
        lease_expires_at = pg_catalog.clock_timestamp() + INTERVAL '2 minutes',
        updated_at = pg_catalog.clock_timestamp()
    FROM candidates c
    WHERE j.id = c.id
    RETURNING j.*;
END;
$function$;

CREATE OR REPLACE FUNCTION public.validate_gift_recipient_notification_claim(
    p_job_id UUID,
    p_claim_token UUID
)
RETURNS BOOLEAN
LANGUAGE SQL
SECURITY DEFINER
SET search_path = ''
AS $function$
    SELECT EXISTS (
        SELECT 1
        FROM public.notification_jobs j
        JOIN public.digital_gifts g ON g.id = j.digital_gift_id
        JOIN public.notification_consents c
          ON c.related_gift_id = g.id
         AND c.channel = j.channel
         AND c.purpose = j.purpose
         AND c.consent_status = 'granted'
         AND c.withdrawn_at IS NULL
         AND (c.expires_at IS NULL OR c.expires_at > pg_catalog.clock_timestamp())
         AND c.contact_value = j.recipient_contact
        WHERE j.id = p_job_id
          AND j.claim_token = p_claim_token
          AND j.status = 'processing'
          AND j.category = 'gift_received'
          AND j.purpose = 'transactional'
          AND j.expires_at > pg_catalog.clock_timestamp()
          AND g.status IN ('activated', 'delivered', 'scheduled', 'opened', 'partially_redeemed')
          AND (
              (j.channel = 'email' AND j.contact_type = 'email' AND g.recipient_email = j.recipient_contact)
              OR (j.channel = 'whatsapp' AND j.contact_type = 'whatsapp' AND g.recipient_whatsapp_phone = j.recipient_contact)
              OR (j.channel = 'sms' AND j.contact_type = 'phone' AND g.recipient_sms_phone = j.recipient_contact)
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.notification_contact_suppressions s
              WHERE s.contact_hash = private.notification_contact_hash(j.recipient_contact)
                AND s.channel = j.channel
                AND s.purpose = j.purpose
          )
          AND EXISTS (
              SELECT 1
              FROM public.notification_provider_configs pc
              JOIN public.notification_providers p ON p.id = pc.provider_id
              WHERE pc.country_code = COALESCE(j.country_code, 'NG')
                AND pc.channel = j.channel
                AND pc.environment = 'production'
                AND pc.is_active = TRUE
                AND pc.is_primary = TRUE
                AND p.is_active = TRUE
                AND p.is_test_mode = FALSE
                AND (
                    (p.provider_code = 'termii'
                        AND j.channel = 'sms'
                        AND pc.secret_reference = 'TERMII_API_KEY'
                        AND pc.sender_identifier = 'TERMII_SENDER_ID'
                        AND pc.configuration->>'from_secret_name' = 'TERMII_FROM'
                        AND pc.configuration->>'api_base_url' = 'https://api.ng.termii.com')
                    OR (p.provider_code = 'resend'
                        AND j.channel = 'email'
                        AND pc.secret_reference = 'RESEND_API_KEY'
                        AND pc.sender_identifier = 'RESEND_FROM_EMAIL')
                    OR (p.provider_code = 'meta_whatsapp'
                        AND j.channel = 'whatsapp'
                        AND pc.secret_reference = 'META_WHATSAPP_ACCESS_TOKEN'
                        AND pc.sender_identifier = 'META_WHATSAPP_PHONE_NUMBER_ID'
                        AND pc.configuration->>'graph_api_version_secret_name' = 'META_GRAPH_API_VERSION'
                        AND pc.configuration->>'template_approved' = 'true'
                        AND pc.configuration->>'approved_template_name' ~ '^[a-z0-9_]{2,128}
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;

                        AND pc.configuration->>'template_language_code' ~ '^[a-z]{2,3}(_[A-Z]{2})?
                AND j.channel IN ('email', 'sms', 'whatsapp')
          )
          AND g.status IN ('activated', 'delivered', 'scheduled', 'opened', 'partially_redeemed')
          AND (
              (j.channel = 'email' AND j.contact_type = 'email' AND g.recipient_email = j.recipient_contact)
              OR (j.channel = 'whatsapp' AND j.contact_type = 'whatsapp' AND g.recipient_whatsapp_phone = j.recipient_contact)
              OR (j.channel = 'sms' AND j.contact_type = 'phone' AND g.recipient_sms_phone = j.recipient_contact)
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.notification_contact_suppressions s
              WHERE s.contact_hash = private.notification_contact_hash(j.recipient_contact)
                AND s.channel = j.channel
                AND s.purpose = j.purpose
          )
        ORDER BY j.priority ASC, COALESCE(j.next_attempt_at, j.scheduled_at, j.created_at), j.created_at
        FOR UPDATE OF j SKIP LOCKED
        LIMIT v_limit
    )
    UPDATE public.notification_jobs j
    SET status = 'processing',
        attempt_count = j.attempt_count + 1,
        claim_token = gen_random_uuid(),
        claimed_at = pg_catalog.clock_timestamp(),
        lease_expires_at = pg_catalog.clock_timestamp() + INTERVAL '2 minutes',
        updated_at = pg_catalog.clock_timestamp()
    FROM candidates c
    WHERE j.id = c.id
    RETURNING j.*;
END;
$function$;

CREATE OR REPLACE FUNCTION public.validate_gift_recipient_notification_claim(
    p_job_id UUID,
    p_claim_token UUID
)
RETURNS BOOLEAN
LANGUAGE SQL
SECURITY DEFINER
SET search_path = ''
AS $function$
    SELECT EXISTS (
        SELECT 1
        FROM public.notification_jobs j
        JOIN public.digital_gifts g ON g.id = j.digital_gift_id
        JOIN public.notification_consents c
          ON c.related_gift_id = g.id
         AND c.channel = j.channel
         AND c.purpose = j.purpose
         AND c.consent_status = 'granted'
         AND c.withdrawn_at IS NULL
         AND (c.expires_at IS NULL OR c.expires_at > pg_catalog.clock_timestamp())
         AND c.contact_value = j.recipient_contact
        WHERE j.id = p_job_id
          AND j.claim_token = p_claim_token
          AND j.status = 'processing'
          AND j.category = 'gift_received'
          AND j.purpose = 'transactional'
          AND j.expires_at > pg_catalog.clock_timestamp()
          AND g.status IN ('activated', 'delivered', 'scheduled', 'opened', 'partially_redeemed')
          AND (
              (j.channel = 'email' AND j.contact_type = 'email' AND g.recipient_email = j.recipient_contact)
              OR (j.channel = 'whatsapp' AND j.contact_type = 'whatsapp' AND g.recipient_whatsapp_phone = j.recipient_contact)
              OR (j.channel = 'sms' AND j.contact_type = 'phone' AND g.recipient_sms_phone = j.recipient_contact)
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.notification_contact_suppressions s
              WHERE s.contact_hash = private.notification_contact_hash(j.recipient_contact)
                AND s.channel = j.channel
                AND s.purpose = j.purpose
          )
          AND EXISTS (
              SELECT 1
              FROM public.notification_provider_configs pc
              JOIN public.notification_providers p ON p.id = pc.provider_id
              WHERE pc.country_code = COALESCE(j.country_code, 'NG')
                AND pc.channel = j.channel
                AND pc.environment = 'production'
                AND pc.is_active = TRUE
                AND pc.is_primary = TRUE
                AND p.is_active = TRUE
                AND p.is_test_mode = FALSE
          )
    );
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;
)
                )
                AND j.channel IN ('email', 'sms', 'whatsapp')
          )
          AND g.status IN ('activated', 'delivered', 'scheduled', 'opened', 'partially_redeemed')
          AND (
              (j.channel = 'email' AND j.contact_type = 'email' AND g.recipient_email = j.recipient_contact)
              OR (j.channel = 'whatsapp' AND j.contact_type = 'whatsapp' AND g.recipient_whatsapp_phone = j.recipient_contact)
              OR (j.channel = 'sms' AND j.contact_type = 'phone' AND g.recipient_sms_phone = j.recipient_contact)
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.notification_contact_suppressions s
              WHERE s.contact_hash = private.notification_contact_hash(j.recipient_contact)
                AND s.channel = j.channel
                AND s.purpose = j.purpose
          )
        ORDER BY j.priority ASC, COALESCE(j.next_attempt_at, j.scheduled_at, j.created_at), j.created_at
        FOR UPDATE OF j SKIP LOCKED
        LIMIT v_limit
    )
    UPDATE public.notification_jobs j
    SET status = 'processing',
        attempt_count = j.attempt_count + 1,
        claim_token = gen_random_uuid(),
        claimed_at = pg_catalog.clock_timestamp(),
        lease_expires_at = pg_catalog.clock_timestamp() + INTERVAL '2 minutes',
        updated_at = pg_catalog.clock_timestamp()
    FROM candidates c
    WHERE j.id = c.id
    RETURNING j.*;
END;
$function$;

CREATE OR REPLACE FUNCTION public.validate_gift_recipient_notification_claim(
    p_job_id UUID,
    p_claim_token UUID
)
RETURNS BOOLEAN
LANGUAGE SQL
SECURITY DEFINER
SET search_path = ''
AS $function$
    SELECT EXISTS (
        SELECT 1
        FROM public.notification_jobs j
        JOIN public.digital_gifts g ON g.id = j.digital_gift_id
        JOIN public.notification_consents c
          ON c.related_gift_id = g.id
         AND c.channel = j.channel
         AND c.purpose = j.purpose
         AND c.consent_status = 'granted'
         AND c.withdrawn_at IS NULL
         AND (c.expires_at IS NULL OR c.expires_at > pg_catalog.clock_timestamp())
         AND c.contact_value = j.recipient_contact
        WHERE j.id = p_job_id
          AND j.claim_token = p_claim_token
          AND j.status = 'processing'
          AND j.category = 'gift_received'
          AND j.purpose = 'transactional'
          AND j.expires_at > pg_catalog.clock_timestamp()
          AND g.status IN ('activated', 'delivered', 'scheduled', 'opened', 'partially_redeemed')
          AND (
              (j.channel = 'email' AND j.contact_type = 'email' AND g.recipient_email = j.recipient_contact)
              OR (j.channel = 'whatsapp' AND j.contact_type = 'whatsapp' AND g.recipient_whatsapp_phone = j.recipient_contact)
              OR (j.channel = 'sms' AND j.contact_type = 'phone' AND g.recipient_sms_phone = j.recipient_contact)
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.notification_contact_suppressions s
              WHERE s.contact_hash = private.notification_contact_hash(j.recipient_contact)
                AND s.channel = j.channel
                AND s.purpose = j.purpose
          )
          AND EXISTS (
              SELECT 1
              FROM public.notification_provider_configs pc
              JOIN public.notification_providers p ON p.id = pc.provider_id
              WHERE pc.country_code = COALESCE(j.country_code, 'NG')
                AND pc.channel = j.channel
                AND pc.environment = 'production'
                AND pc.is_active = TRUE
                AND pc.is_primary = TRUE
                AND p.is_active = TRUE
                AND p.is_test_mode = FALSE
                AND (
                    (p.provider_code = 'termii'
                        AND j.channel = 'sms'
                        AND pc.secret_reference = 'TERMII_API_KEY'
                        AND pc.sender_identifier = 'TERMII_SENDER_ID'
                        AND pc.configuration->>'from_secret_name' = 'TERMII_FROM'
                        AND pc.configuration->>'api_base_url' = 'https://api.ng.termii.com')
                    OR (p.provider_code = 'resend'
                        AND j.channel = 'email'
                        AND pc.secret_reference = 'RESEND_API_KEY'
                        AND pc.sender_identifier = 'RESEND_FROM_EMAIL')
                    OR (p.provider_code = 'meta_whatsapp'
                        AND j.channel = 'whatsapp'
                        AND pc.secret_reference = 'META_WHATSAPP_ACCESS_TOKEN'
                        AND pc.sender_identifier = 'META_WHATSAPP_PHONE_NUMBER_ID'
                        AND pc.configuration->>'graph_api_version_secret_name' = 'META_GRAPH_API_VERSION'
                        AND pc.configuration->>'template_approved' = 'true'
                        AND pc.configuration->>'approved_template_name' ~ '^[a-z0-9_]{2,128}
          )
    );
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;

                        AND pc.configuration->>'template_language_code' ~ '^[a-z]{2,3}(_[A-Z]{2})?
          )
    );
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;
)
                )
          )
    );
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;

                        AND pc.configuration->>'template_language_code' ~ '^[a-z]{2,3}(_[A-Z]{2})?
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;

                        AND pc.configuration->>'template_language_code' ~ '^[a-z]{2,3}(_[A-Z]{2})?
                AND j.channel IN ('email', 'sms', 'whatsapp')
          )
          AND g.status IN ('activated', 'delivered', 'scheduled', 'opened', 'partially_redeemed')
          AND (
              (j.channel = 'email' AND j.contact_type = 'email' AND g.recipient_email = j.recipient_contact)
              OR (j.channel = 'whatsapp' AND j.contact_type = 'whatsapp' AND g.recipient_whatsapp_phone = j.recipient_contact)
              OR (j.channel = 'sms' AND j.contact_type = 'phone' AND g.recipient_sms_phone = j.recipient_contact)
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.notification_contact_suppressions s
              WHERE s.contact_hash = private.notification_contact_hash(j.recipient_contact)
                AND s.channel = j.channel
                AND s.purpose = j.purpose
          )
        ORDER BY j.priority ASC, COALESCE(j.next_attempt_at, j.scheduled_at, j.created_at), j.created_at
        FOR UPDATE OF j SKIP LOCKED
        LIMIT v_limit
    )
    UPDATE public.notification_jobs j
    SET status = 'processing',
        attempt_count = j.attempt_count + 1,
        claim_token = gen_random_uuid(),
        claimed_at = pg_catalog.clock_timestamp(),
        lease_expires_at = pg_catalog.clock_timestamp() + INTERVAL '2 minutes',
        updated_at = pg_catalog.clock_timestamp()
    FROM candidates c
    WHERE j.id = c.id
    RETURNING j.*;
END;
$function$;

CREATE OR REPLACE FUNCTION public.validate_gift_recipient_notification_claim(
    p_job_id UUID,
    p_claim_token UUID
)
RETURNS BOOLEAN
LANGUAGE SQL
SECURITY DEFINER
SET search_path = ''
AS $function$
    SELECT EXISTS (
        SELECT 1
        FROM public.notification_jobs j
        JOIN public.digital_gifts g ON g.id = j.digital_gift_id
        JOIN public.notification_consents c
          ON c.related_gift_id = g.id
         AND c.channel = j.channel
         AND c.purpose = j.purpose
         AND c.consent_status = 'granted'
         AND c.withdrawn_at IS NULL
         AND (c.expires_at IS NULL OR c.expires_at > pg_catalog.clock_timestamp())
         AND c.contact_value = j.recipient_contact
        WHERE j.id = p_job_id
          AND j.claim_token = p_claim_token
          AND j.status = 'processing'
          AND j.category = 'gift_received'
          AND j.purpose = 'transactional'
          AND j.expires_at > pg_catalog.clock_timestamp()
          AND g.status IN ('activated', 'delivered', 'scheduled', 'opened', 'partially_redeemed')
          AND (
              (j.channel = 'email' AND j.contact_type = 'email' AND g.recipient_email = j.recipient_contact)
              OR (j.channel = 'whatsapp' AND j.contact_type = 'whatsapp' AND g.recipient_whatsapp_phone = j.recipient_contact)
              OR (j.channel = 'sms' AND j.contact_type = 'phone' AND g.recipient_sms_phone = j.recipient_contact)
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.notification_contact_suppressions s
              WHERE s.contact_hash = private.notification_contact_hash(j.recipient_contact)
                AND s.channel = j.channel
                AND s.purpose = j.purpose
          )
          AND EXISTS (
              SELECT 1
              FROM public.notification_provider_configs pc
              JOIN public.notification_providers p ON p.id = pc.provider_id
              WHERE pc.country_code = COALESCE(j.country_code, 'NG')
                AND pc.channel = j.channel
                AND pc.environment = 'production'
                AND pc.is_active = TRUE
                AND pc.is_primary = TRUE
                AND p.is_active = TRUE
                AND p.is_test_mode = FALSE
          )
    );
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;
)
                )
                AND j.channel IN ('email', 'sms', 'whatsapp')
          )
          AND g.status IN ('activated', 'delivered', 'scheduled', 'opened', 'partially_redeemed')
          AND (
              (j.channel = 'email' AND j.contact_type = 'email' AND g.recipient_email = j.recipient_contact)
              OR (j.channel = 'whatsapp' AND j.contact_type = 'whatsapp' AND g.recipient_whatsapp_phone = j.recipient_contact)
              OR (j.channel = 'sms' AND j.contact_type = 'phone' AND g.recipient_sms_phone = j.recipient_contact)
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.notification_contact_suppressions s
              WHERE s.contact_hash = private.notification_contact_hash(j.recipient_contact)
                AND s.channel = j.channel
                AND s.purpose = j.purpose
          )
        ORDER BY j.priority ASC, COALESCE(j.next_attempt_at, j.scheduled_at, j.created_at), j.created_at
        FOR UPDATE OF j SKIP LOCKED
        LIMIT v_limit
    )
    UPDATE public.notification_jobs j
    SET status = 'processing',
        attempt_count = j.attempt_count + 1,
        claim_token = gen_random_uuid(),
        claimed_at = pg_catalog.clock_timestamp(),
        lease_expires_at = pg_catalog.clock_timestamp() + INTERVAL '2 minutes',
        updated_at = pg_catalog.clock_timestamp()
    FROM candidates c
    WHERE j.id = c.id
    RETURNING j.*;
END;
$function$;

CREATE OR REPLACE FUNCTION public.validate_gift_recipient_notification_claim(
    p_job_id UUID,
    p_claim_token UUID
)
RETURNS BOOLEAN
LANGUAGE SQL
SECURITY DEFINER
SET search_path = ''
AS $function$
    SELECT EXISTS (
        SELECT 1
        FROM public.notification_jobs j
        JOIN public.digital_gifts g ON g.id = j.digital_gift_id
        JOIN public.notification_consents c
          ON c.related_gift_id = g.id
         AND c.channel = j.channel
         AND c.purpose = j.purpose
         AND c.consent_status = 'granted'
         AND c.withdrawn_at IS NULL
         AND (c.expires_at IS NULL OR c.expires_at > pg_catalog.clock_timestamp())
         AND c.contact_value = j.recipient_contact
        WHERE j.id = p_job_id
          AND j.claim_token = p_claim_token
          AND j.status = 'processing'
          AND j.category = 'gift_received'
          AND j.purpose = 'transactional'
          AND j.expires_at > pg_catalog.clock_timestamp()
          AND g.status IN ('activated', 'delivered', 'scheduled', 'opened', 'partially_redeemed')
          AND (
              (j.channel = 'email' AND j.contact_type = 'email' AND g.recipient_email = j.recipient_contact)
              OR (j.channel = 'whatsapp' AND j.contact_type = 'whatsapp' AND g.recipient_whatsapp_phone = j.recipient_contact)
              OR (j.channel = 'sms' AND j.contact_type = 'phone' AND g.recipient_sms_phone = j.recipient_contact)
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.notification_contact_suppressions s
              WHERE s.contact_hash = private.notification_contact_hash(j.recipient_contact)
                AND s.channel = j.channel
                AND s.purpose = j.purpose
          )
          AND EXISTS (
              SELECT 1
              FROM public.notification_provider_configs pc
              JOIN public.notification_providers p ON p.id = pc.provider_id
              WHERE pc.country_code = COALESCE(j.country_code, 'NG')
                AND pc.channel = j.channel
                AND pc.environment = 'production'
                AND pc.is_active = TRUE
                AND pc.is_primary = TRUE
                AND p.is_active = TRUE
                AND p.is_test_mode = FALSE
                AND (
                    (p.provider_code = 'termii'
                        AND j.channel = 'sms'
                        AND pc.secret_reference = 'TERMII_API_KEY'
                        AND pc.sender_identifier = 'TERMII_SENDER_ID'
                        AND pc.configuration->>'from_secret_name' = 'TERMII_FROM'
                        AND pc.configuration->>'api_base_url' = 'https://api.ng.termii.com')
                    OR (p.provider_code = 'resend'
                        AND j.channel = 'email'
                        AND pc.secret_reference = 'RESEND_API_KEY'
                        AND pc.sender_identifier = 'RESEND_FROM_EMAIL')
                    OR (p.provider_code = 'meta_whatsapp'
                        AND j.channel = 'whatsapp'
                        AND pc.secret_reference = 'META_WHATSAPP_ACCESS_TOKEN'
                        AND pc.sender_identifier = 'META_WHATSAPP_PHONE_NUMBER_ID'
                        AND pc.configuration->>'graph_api_version_secret_name' = 'META_GRAPH_API_VERSION'
                        AND pc.configuration->>'template_approved' = 'true'
                        AND pc.configuration->>'approved_template_name' ~ '^[a-z0-9_]{2,128}
          )
    );
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;

                        AND pc.configuration->>'template_language_code' ~ '^[a-z]{2,3}(_[A-Z]{2})?
          )
    );
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;
)
                )
          )
    );
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;
)
                )
          )
    );
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;

                        AND pc.configuration->>'template_language_code' ~ '^[a-z]{2,3}(_[A-Z]{2})?
                AND j.channel IN ('email', 'sms', 'whatsapp')
          )
          AND g.status IN ('activated', 'delivered', 'scheduled', 'opened', 'partially_redeemed')
          AND (
              (j.channel = 'email' AND j.contact_type = 'email' AND g.recipient_email = j.recipient_contact)
              OR (j.channel = 'whatsapp' AND j.contact_type = 'whatsapp' AND g.recipient_whatsapp_phone = j.recipient_contact)
              OR (j.channel = 'sms' AND j.contact_type = 'phone' AND g.recipient_sms_phone = j.recipient_contact)
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.notification_contact_suppressions s
              WHERE s.contact_hash = private.notification_contact_hash(j.recipient_contact)
                AND s.channel = j.channel
                AND s.purpose = j.purpose
          )
        ORDER BY j.priority ASC, COALESCE(j.next_attempt_at, j.scheduled_at, j.created_at), j.created_at
        FOR UPDATE OF j SKIP LOCKED
        LIMIT v_limit
    )
    UPDATE public.notification_jobs j
    SET status = 'processing',
        attempt_count = j.attempt_count + 1,
        claim_token = gen_random_uuid(),
        claimed_at = pg_catalog.clock_timestamp(),
        lease_expires_at = pg_catalog.clock_timestamp() + INTERVAL '2 minutes',
        updated_at = pg_catalog.clock_timestamp()
    FROM candidates c
    WHERE j.id = c.id
    RETURNING j.*;
END;
$function$;

CREATE OR REPLACE FUNCTION public.validate_gift_recipient_notification_claim(
    p_job_id UUID,
    p_claim_token UUID
)
RETURNS BOOLEAN
LANGUAGE SQL
SECURITY DEFINER
SET search_path = ''
AS $function$
    SELECT EXISTS (
        SELECT 1
        FROM public.notification_jobs j
        JOIN public.digital_gifts g ON g.id = j.digital_gift_id
        JOIN public.notification_consents c
          ON c.related_gift_id = g.id
         AND c.channel = j.channel
         AND c.purpose = j.purpose
         AND c.consent_status = 'granted'
         AND c.withdrawn_at IS NULL
         AND (c.expires_at IS NULL OR c.expires_at > pg_catalog.clock_timestamp())
         AND c.contact_value = j.recipient_contact
        WHERE j.id = p_job_id
          AND j.claim_token = p_claim_token
          AND j.status = 'processing'
          AND j.category = 'gift_received'
          AND j.purpose = 'transactional'
          AND j.expires_at > pg_catalog.clock_timestamp()
          AND g.status IN ('activated', 'delivered', 'scheduled', 'opened', 'partially_redeemed')
          AND (
              (j.channel = 'email' AND j.contact_type = 'email' AND g.recipient_email = j.recipient_contact)
              OR (j.channel = 'whatsapp' AND j.contact_type = 'whatsapp' AND g.recipient_whatsapp_phone = j.recipient_contact)
              OR (j.channel = 'sms' AND j.contact_type = 'phone' AND g.recipient_sms_phone = j.recipient_contact)
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.notification_contact_suppressions s
              WHERE s.contact_hash = private.notification_contact_hash(j.recipient_contact)
                AND s.channel = j.channel
                AND s.purpose = j.purpose
          )
          AND EXISTS (
              SELECT 1
              FROM public.notification_provider_configs pc
              JOIN public.notification_providers p ON p.id = pc.provider_id
              WHERE pc.country_code = COALESCE(j.country_code, 'NG')
                AND pc.channel = j.channel
                AND pc.environment = 'production'
                AND pc.is_active = TRUE
                AND pc.is_primary = TRUE
                AND p.is_active = TRUE
                AND p.is_test_mode = FALSE
          )
    );
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;
)
                )
                AND j.channel IN ('email', 'sms', 'whatsapp')
          )
          AND g.status IN ('activated', 'delivered', 'scheduled', 'opened', 'partially_redeemed')
          AND (
              (j.channel = 'email' AND j.contact_type = 'email' AND g.recipient_email = j.recipient_contact)
              OR (j.channel = 'whatsapp' AND j.contact_type = 'whatsapp' AND g.recipient_whatsapp_phone = j.recipient_contact)
              OR (j.channel = 'sms' AND j.contact_type = 'phone' AND g.recipient_sms_phone = j.recipient_contact)
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.notification_contact_suppressions s
              WHERE s.contact_hash = private.notification_contact_hash(j.recipient_contact)
                AND s.channel = j.channel
                AND s.purpose = j.purpose
          )
        ORDER BY j.priority ASC, COALESCE(j.next_attempt_at, j.scheduled_at, j.created_at), j.created_at
        FOR UPDATE OF j SKIP LOCKED
        LIMIT v_limit
    )
    UPDATE public.notification_jobs j
    SET status = 'processing',
        attempt_count = j.attempt_count + 1,
        claim_token = gen_random_uuid(),
        claimed_at = pg_catalog.clock_timestamp(),
        lease_expires_at = pg_catalog.clock_timestamp() + INTERVAL '2 minutes',
        updated_at = pg_catalog.clock_timestamp()
    FROM candidates c
    WHERE j.id = c.id
    RETURNING j.*;
END;
$function$;

CREATE OR REPLACE FUNCTION public.validate_gift_recipient_notification_claim(
    p_job_id UUID,
    p_claim_token UUID
)
RETURNS BOOLEAN
LANGUAGE SQL
SECURITY DEFINER
SET search_path = ''
AS $function$
    SELECT EXISTS (
        SELECT 1
        FROM public.notification_jobs j
        JOIN public.digital_gifts g ON g.id = j.digital_gift_id
        JOIN public.notification_consents c
          ON c.related_gift_id = g.id
         AND c.channel = j.channel
         AND c.purpose = j.purpose
         AND c.consent_status = 'granted'
         AND c.withdrawn_at IS NULL
         AND (c.expires_at IS NULL OR c.expires_at > pg_catalog.clock_timestamp())
         AND c.contact_value = j.recipient_contact
        WHERE j.id = p_job_id
          AND j.claim_token = p_claim_token
          AND j.status = 'processing'
          AND j.category = 'gift_received'
          AND j.purpose = 'transactional'
          AND j.expires_at > pg_catalog.clock_timestamp()
          AND g.status IN ('activated', 'delivered', 'scheduled', 'opened', 'partially_redeemed')
          AND (
              (j.channel = 'email' AND j.contact_type = 'email' AND g.recipient_email = j.recipient_contact)
              OR (j.channel = 'whatsapp' AND j.contact_type = 'whatsapp' AND g.recipient_whatsapp_phone = j.recipient_contact)
              OR (j.channel = 'sms' AND j.contact_type = 'phone' AND g.recipient_sms_phone = j.recipient_contact)
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.notification_contact_suppressions s
              WHERE s.contact_hash = private.notification_contact_hash(j.recipient_contact)
                AND s.channel = j.channel
                AND s.purpose = j.purpose
          )
          AND EXISTS (
              SELECT 1
              FROM public.notification_provider_configs pc
              JOIN public.notification_providers p ON p.id = pc.provider_id
              WHERE pc.country_code = COALESCE(j.country_code, 'NG')
                AND pc.channel = j.channel
                AND pc.environment = 'production'
                AND pc.is_active = TRUE
                AND pc.is_primary = TRUE
                AND p.is_active = TRUE
                AND p.is_test_mode = FALSE
                AND (
                    (p.provider_code = 'termii'
                        AND j.channel = 'sms'
                        AND pc.secret_reference = 'TERMII_API_KEY'
                        AND pc.sender_identifier = 'TERMII_SENDER_ID'
                        AND pc.configuration->>'from_secret_name' = 'TERMII_FROM'
                        AND pc.configuration->>'api_base_url' = 'https://api.ng.termii.com')
                    OR (p.provider_code = 'resend'
                        AND j.channel = 'email'
                        AND pc.secret_reference = 'RESEND_API_KEY'
                        AND pc.sender_identifier = 'RESEND_FROM_EMAIL')
                    OR (p.provider_code = 'meta_whatsapp'
                        AND j.channel = 'whatsapp'
                        AND pc.secret_reference = 'META_WHATSAPP_ACCESS_TOKEN'
                        AND pc.sender_identifier = 'META_WHATSAPP_PHONE_NUMBER_ID'
                        AND pc.configuration->>'graph_api_version_secret_name' = 'META_GRAPH_API_VERSION'
                        AND pc.configuration->>'template_approved' = 'true'
                        AND pc.configuration->>'approved_template_name' ~ '^[a-z0-9_]{2,128}
          )
    );
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;

                        AND pc.configuration->>'template_language_code' ~ '^[a-z]{2,3}(_[A-Z]{2})?
          )
    );
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;
)
                )
          )
    );
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;

                AND j.channel IN ('email', 'sms', 'whatsapp')
          )
          AND g.status IN ('activated', 'delivered', 'scheduled', 'opened', 'partially_redeemed')
          AND (
              (j.channel = 'email' AND j.contact_type = 'email' AND g.recipient_email = j.recipient_contact)
              OR (j.channel = 'whatsapp' AND j.contact_type = 'whatsapp' AND g.recipient_whatsapp_phone = j.recipient_contact)
              OR (j.channel = 'sms' AND j.contact_type = 'phone' AND g.recipient_sms_phone = j.recipient_contact)
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.notification_contact_suppressions s
              WHERE s.contact_hash = private.notification_contact_hash(j.recipient_contact)
                AND s.channel = j.channel
                AND s.purpose = j.purpose
          )
        ORDER BY j.priority ASC, COALESCE(j.next_attempt_at, j.scheduled_at, j.created_at), j.created_at
        FOR UPDATE OF j SKIP LOCKED
        LIMIT v_limit
    )
    UPDATE public.notification_jobs j
    SET status = 'processing',
        attempt_count = j.attempt_count + 1,
        claim_token = gen_random_uuid(),
        claimed_at = pg_catalog.clock_timestamp(),
        lease_expires_at = pg_catalog.clock_timestamp() + INTERVAL '2 minutes',
        updated_at = pg_catalog.clock_timestamp()
    FROM candidates c
    WHERE j.id = c.id
    RETURNING j.*;
END;
$function$;

CREATE OR REPLACE FUNCTION public.validate_gift_recipient_notification_claim(
    p_job_id UUID,
    p_claim_token UUID
)
RETURNS BOOLEAN
LANGUAGE SQL
SECURITY DEFINER
SET search_path = ''
AS $function$
    SELECT EXISTS (
        SELECT 1
        FROM public.notification_jobs j
        JOIN public.digital_gifts g ON g.id = j.digital_gift_id
        JOIN public.notification_consents c
          ON c.related_gift_id = g.id
         AND c.channel = j.channel
         AND c.purpose = j.purpose
         AND c.consent_status = 'granted'
         AND c.withdrawn_at IS NULL
         AND (c.expires_at IS NULL OR c.expires_at > pg_catalog.clock_timestamp())
         AND c.contact_value = j.recipient_contact
        WHERE j.id = p_job_id
          AND j.claim_token = p_claim_token
          AND j.status = 'processing'
          AND j.category = 'gift_received'
          AND j.purpose = 'transactional'
          AND j.expires_at > pg_catalog.clock_timestamp()
          AND g.status IN ('activated', 'delivered', 'scheduled', 'opened', 'partially_redeemed')
          AND (
              (j.channel = 'email' AND j.contact_type = 'email' AND g.recipient_email = j.recipient_contact)
              OR (j.channel = 'whatsapp' AND j.contact_type = 'whatsapp' AND g.recipient_whatsapp_phone = j.recipient_contact)
              OR (j.channel = 'sms' AND j.contact_type = 'phone' AND g.recipient_sms_phone = j.recipient_contact)
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.notification_contact_suppressions s
              WHERE s.contact_hash = private.notification_contact_hash(j.recipient_contact)
                AND s.channel = j.channel
                AND s.purpose = j.purpose
          )
          AND EXISTS (
              SELECT 1
              FROM public.notification_provider_configs pc
              JOIN public.notification_providers p ON p.id = pc.provider_id
              WHERE pc.country_code = COALESCE(j.country_code, 'NG')
                AND pc.channel = j.channel
                AND pc.environment = 'production'
                AND pc.is_active = TRUE
                AND pc.is_primary = TRUE
                AND p.is_active = TRUE
                AND p.is_test_mode = FALSE
                AND (
                    (p.provider_code = 'termii'
                        AND j.channel = 'sms'
                        AND pc.secret_reference = 'TERMII_API_KEY'
                        AND pc.sender_identifier = 'TERMII_SENDER_ID'
                        AND pc.configuration->>'from_secret_name' = 'TERMII_FROM'
                        AND pc.configuration->>'api_base_url' = 'https://api.ng.termii.com')
                    OR (p.provider_code = 'resend'
                        AND j.channel = 'email'
                        AND pc.secret_reference = 'RESEND_API_KEY'
                        AND pc.sender_identifier = 'RESEND_FROM_EMAIL')
                    OR (p.provider_code = 'meta_whatsapp'
                        AND j.channel = 'whatsapp'
                        AND pc.secret_reference = 'META_WHATSAPP_ACCESS_TOKEN'
                        AND pc.sender_identifier = 'META_WHATSAPP_PHONE_NUMBER_ID'
                        AND pc.configuration->>'graph_api_version_secret_name' = 'META_GRAPH_API_VERSION'
                        AND pc.configuration->>'template_approved' = 'true'
                        AND pc.configuration->>'approved_template_name' ~ '^[a-z0-9_]{2,128}
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;

                        AND pc.configuration->>'template_language_code' ~ '^[a-z]{2,3}(_[A-Z]{2})?
                AND j.channel IN ('email', 'sms', 'whatsapp')
          )
          AND g.status IN ('activated', 'delivered', 'scheduled', 'opened', 'partially_redeemed')
          AND (
              (j.channel = 'email' AND j.contact_type = 'email' AND g.recipient_email = j.recipient_contact)
              OR (j.channel = 'whatsapp' AND j.contact_type = 'whatsapp' AND g.recipient_whatsapp_phone = j.recipient_contact)
              OR (j.channel = 'sms' AND j.contact_type = 'phone' AND g.recipient_sms_phone = j.recipient_contact)
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.notification_contact_suppressions s
              WHERE s.contact_hash = private.notification_contact_hash(j.recipient_contact)
                AND s.channel = j.channel
                AND s.purpose = j.purpose
          )
        ORDER BY j.priority ASC, COALESCE(j.next_attempt_at, j.scheduled_at, j.created_at), j.created_at
        FOR UPDATE OF j SKIP LOCKED
        LIMIT v_limit
    )
    UPDATE public.notification_jobs j
    SET status = 'processing',
        attempt_count = j.attempt_count + 1,
        claim_token = gen_random_uuid(),
        claimed_at = pg_catalog.clock_timestamp(),
        lease_expires_at = pg_catalog.clock_timestamp() + INTERVAL '2 minutes',
        updated_at = pg_catalog.clock_timestamp()
    FROM candidates c
    WHERE j.id = c.id
    RETURNING j.*;
END;
$function$;

CREATE OR REPLACE FUNCTION public.validate_gift_recipient_notification_claim(
    p_job_id UUID,
    p_claim_token UUID
)
RETURNS BOOLEAN
LANGUAGE SQL
SECURITY DEFINER
SET search_path = ''
AS $function$
    SELECT EXISTS (
        SELECT 1
        FROM public.notification_jobs j
        JOIN public.digital_gifts g ON g.id = j.digital_gift_id
        JOIN public.notification_consents c
          ON c.related_gift_id = g.id
         AND c.channel = j.channel
         AND c.purpose = j.purpose
         AND c.consent_status = 'granted'
         AND c.withdrawn_at IS NULL
         AND (c.expires_at IS NULL OR c.expires_at > pg_catalog.clock_timestamp())
         AND c.contact_value = j.recipient_contact
        WHERE j.id = p_job_id
          AND j.claim_token = p_claim_token
          AND j.status = 'processing'
          AND j.category = 'gift_received'
          AND j.purpose = 'transactional'
          AND j.expires_at > pg_catalog.clock_timestamp()
          AND g.status IN ('activated', 'delivered', 'scheduled', 'opened', 'partially_redeemed')
          AND (
              (j.channel = 'email' AND j.contact_type = 'email' AND g.recipient_email = j.recipient_contact)
              OR (j.channel = 'whatsapp' AND j.contact_type = 'whatsapp' AND g.recipient_whatsapp_phone = j.recipient_contact)
              OR (j.channel = 'sms' AND j.contact_type = 'phone' AND g.recipient_sms_phone = j.recipient_contact)
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.notification_contact_suppressions s
              WHERE s.contact_hash = private.notification_contact_hash(j.recipient_contact)
                AND s.channel = j.channel
                AND s.purpose = j.purpose
          )
          AND EXISTS (
              SELECT 1
              FROM public.notification_provider_configs pc
              JOIN public.notification_providers p ON p.id = pc.provider_id
              WHERE pc.country_code = COALESCE(j.country_code, 'NG')
                AND pc.channel = j.channel
                AND pc.environment = 'production'
                AND pc.is_active = TRUE
                AND pc.is_primary = TRUE
                AND p.is_active = TRUE
                AND p.is_test_mode = FALSE
          )
    );
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;
)
                )
                AND j.channel IN ('email', 'sms', 'whatsapp')
          )
          AND g.status IN ('activated', 'delivered', 'scheduled', 'opened', 'partially_redeemed')
          AND (
              (j.channel = 'email' AND j.contact_type = 'email' AND g.recipient_email = j.recipient_contact)
              OR (j.channel = 'whatsapp' AND j.contact_type = 'whatsapp' AND g.recipient_whatsapp_phone = j.recipient_contact)
              OR (j.channel = 'sms' AND j.contact_type = 'phone' AND g.recipient_sms_phone = j.recipient_contact)
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.notification_contact_suppressions s
              WHERE s.contact_hash = private.notification_contact_hash(j.recipient_contact)
                AND s.channel = j.channel
                AND s.purpose = j.purpose
          )
        ORDER BY j.priority ASC, COALESCE(j.next_attempt_at, j.scheduled_at, j.created_at), j.created_at
        FOR UPDATE OF j SKIP LOCKED
        LIMIT v_limit
    )
    UPDATE public.notification_jobs j
    SET status = 'processing',
        attempt_count = j.attempt_count + 1,
        claim_token = gen_random_uuid(),
        claimed_at = pg_catalog.clock_timestamp(),
        lease_expires_at = pg_catalog.clock_timestamp() + INTERVAL '2 minutes',
        updated_at = pg_catalog.clock_timestamp()
    FROM candidates c
    WHERE j.id = c.id
    RETURNING j.*;
END;
$function$;

CREATE OR REPLACE FUNCTION public.validate_gift_recipient_notification_claim(
    p_job_id UUID,
    p_claim_token UUID
)
RETURNS BOOLEAN
LANGUAGE SQL
SECURITY DEFINER
SET search_path = ''
AS $function$
    SELECT EXISTS (
        SELECT 1
        FROM public.notification_jobs j
        JOIN public.digital_gifts g ON g.id = j.digital_gift_id
        JOIN public.notification_consents c
          ON c.related_gift_id = g.id
         AND c.channel = j.channel
         AND c.purpose = j.purpose
         AND c.consent_status = 'granted'
         AND c.withdrawn_at IS NULL
         AND (c.expires_at IS NULL OR c.expires_at > pg_catalog.clock_timestamp())
         AND c.contact_value = j.recipient_contact
        WHERE j.id = p_job_id
          AND j.claim_token = p_claim_token
          AND j.status = 'processing'
          AND j.category = 'gift_received'
          AND j.purpose = 'transactional'
          AND j.expires_at > pg_catalog.clock_timestamp()
          AND g.status IN ('activated', 'delivered', 'scheduled', 'opened', 'partially_redeemed')
          AND (
              (j.channel = 'email' AND j.contact_type = 'email' AND g.recipient_email = j.recipient_contact)
              OR (j.channel = 'whatsapp' AND j.contact_type = 'whatsapp' AND g.recipient_whatsapp_phone = j.recipient_contact)
              OR (j.channel = 'sms' AND j.contact_type = 'phone' AND g.recipient_sms_phone = j.recipient_contact)
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.notification_contact_suppressions s
              WHERE s.contact_hash = private.notification_contact_hash(j.recipient_contact)
                AND s.channel = j.channel
                AND s.purpose = j.purpose
          )
          AND EXISTS (
              SELECT 1
              FROM public.notification_provider_configs pc
              JOIN public.notification_providers p ON p.id = pc.provider_id
              WHERE pc.country_code = COALESCE(j.country_code, 'NG')
                AND pc.channel = j.channel
                AND pc.environment = 'production'
                AND pc.is_active = TRUE
                AND pc.is_primary = TRUE
                AND p.is_active = TRUE
                AND p.is_test_mode = FALSE
                AND (
                    (p.provider_code = 'termii'
                        AND j.channel = 'sms'
                        AND pc.secret_reference = 'TERMII_API_KEY'
                        AND pc.sender_identifier = 'TERMII_SENDER_ID'
                        AND pc.configuration->>'from_secret_name' = 'TERMII_FROM'
                        AND pc.configuration->>'api_base_url' = 'https://api.ng.termii.com')
                    OR (p.provider_code = 'resend'
                        AND j.channel = 'email'
                        AND pc.secret_reference = 'RESEND_API_KEY'
                        AND pc.sender_identifier = 'RESEND_FROM_EMAIL')
                    OR (p.provider_code = 'meta_whatsapp'
                        AND j.channel = 'whatsapp'
                        AND pc.secret_reference = 'META_WHATSAPP_ACCESS_TOKEN'
                        AND pc.sender_identifier = 'META_WHATSAPP_PHONE_NUMBER_ID'
                        AND pc.configuration->>'graph_api_version_secret_name' = 'META_GRAPH_API_VERSION'
                        AND pc.configuration->>'template_approved' = 'true'
                        AND pc.configuration->>'approved_template_name' ~ '^[a-z0-9_]{2,128}
          )
    );
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;

                        AND pc.configuration->>'template_language_code' ~ '^[a-z]{2,3}(_[A-Z]{2})?
          )
    );
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;
)
                )
          )
    );
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;

                        AND pc.configuration->>'template_language_code' ~ '^[a-z]{2,3}(_[A-Z]{2})?
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;

                        AND pc.configuration->>'template_language_code' ~ '^[a-z]{2,3}(_[A-Z]{2})?
                AND j.channel IN ('email', 'sms', 'whatsapp')
          )
          AND g.status IN ('activated', 'delivered', 'scheduled', 'opened', 'partially_redeemed')
          AND (
              (j.channel = 'email' AND j.contact_type = 'email' AND g.recipient_email = j.recipient_contact)
              OR (j.channel = 'whatsapp' AND j.contact_type = 'whatsapp' AND g.recipient_whatsapp_phone = j.recipient_contact)
              OR (j.channel = 'sms' AND j.contact_type = 'phone' AND g.recipient_sms_phone = j.recipient_contact)
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.notification_contact_suppressions s
              WHERE s.contact_hash = private.notification_contact_hash(j.recipient_contact)
                AND s.channel = j.channel
                AND s.purpose = j.purpose
          )
        ORDER BY j.priority ASC, COALESCE(j.next_attempt_at, j.scheduled_at, j.created_at), j.created_at
        FOR UPDATE OF j SKIP LOCKED
        LIMIT v_limit
    )
    UPDATE public.notification_jobs j
    SET status = 'processing',
        attempt_count = j.attempt_count + 1,
        claim_token = gen_random_uuid(),
        claimed_at = pg_catalog.clock_timestamp(),
        lease_expires_at = pg_catalog.clock_timestamp() + INTERVAL '2 minutes',
        updated_at = pg_catalog.clock_timestamp()
    FROM candidates c
    WHERE j.id = c.id
    RETURNING j.*;
END;
$function$;

CREATE OR REPLACE FUNCTION public.validate_gift_recipient_notification_claim(
    p_job_id UUID,
    p_claim_token UUID
)
RETURNS BOOLEAN
LANGUAGE SQL
SECURITY DEFINER
SET search_path = ''
AS $function$
    SELECT EXISTS (
        SELECT 1
        FROM public.notification_jobs j
        JOIN public.digital_gifts g ON g.id = j.digital_gift_id
        JOIN public.notification_consents c
          ON c.related_gift_id = g.id
         AND c.channel = j.channel
         AND c.purpose = j.purpose
         AND c.consent_status = 'granted'
         AND c.withdrawn_at IS NULL
         AND (c.expires_at IS NULL OR c.expires_at > pg_catalog.clock_timestamp())
         AND c.contact_value = j.recipient_contact
        WHERE j.id = p_job_id
          AND j.claim_token = p_claim_token
          AND j.status = 'processing'
          AND j.category = 'gift_received'
          AND j.purpose = 'transactional'
          AND j.expires_at > pg_catalog.clock_timestamp()
          AND g.status IN ('activated', 'delivered', 'scheduled', 'opened', 'partially_redeemed')
          AND (
              (j.channel = 'email' AND j.contact_type = 'email' AND g.recipient_email = j.recipient_contact)
              OR (j.channel = 'whatsapp' AND j.contact_type = 'whatsapp' AND g.recipient_whatsapp_phone = j.recipient_contact)
              OR (j.channel = 'sms' AND j.contact_type = 'phone' AND g.recipient_sms_phone = j.recipient_contact)
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.notification_contact_suppressions s
              WHERE s.contact_hash = private.notification_contact_hash(j.recipient_contact)
                AND s.channel = j.channel
                AND s.purpose = j.purpose
          )
          AND EXISTS (
              SELECT 1
              FROM public.notification_provider_configs pc
              JOIN public.notification_providers p ON p.id = pc.provider_id
              WHERE pc.country_code = COALESCE(j.country_code, 'NG')
                AND pc.channel = j.channel
                AND pc.environment = 'production'
                AND pc.is_active = TRUE
                AND pc.is_primary = TRUE
                AND p.is_active = TRUE
                AND p.is_test_mode = FALSE
          )
    );
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;
)
                )
                AND j.channel IN ('email', 'sms', 'whatsapp')
          )
          AND g.status IN ('activated', 'delivered', 'scheduled', 'opened', 'partially_redeemed')
          AND (
              (j.channel = 'email' AND j.contact_type = 'email' AND g.recipient_email = j.recipient_contact)
              OR (j.channel = 'whatsapp' AND j.contact_type = 'whatsapp' AND g.recipient_whatsapp_phone = j.recipient_contact)
              OR (j.channel = 'sms' AND j.contact_type = 'phone' AND g.recipient_sms_phone = j.recipient_contact)
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.notification_contact_suppressions s
              WHERE s.contact_hash = private.notification_contact_hash(j.recipient_contact)
                AND s.channel = j.channel
                AND s.purpose = j.purpose
          )
        ORDER BY j.priority ASC, COALESCE(j.next_attempt_at, j.scheduled_at, j.created_at), j.created_at
        FOR UPDATE OF j SKIP LOCKED
        LIMIT v_limit
    )
    UPDATE public.notification_jobs j
    SET status = 'processing',
        attempt_count = j.attempt_count + 1,
        claim_token = gen_random_uuid(),
        claimed_at = pg_catalog.clock_timestamp(),
        lease_expires_at = pg_catalog.clock_timestamp() + INTERVAL '2 minutes',
        updated_at = pg_catalog.clock_timestamp()
    FROM candidates c
    WHERE j.id = c.id
    RETURNING j.*;
END;
$function$;

CREATE OR REPLACE FUNCTION public.validate_gift_recipient_notification_claim(
    p_job_id UUID,
    p_claim_token UUID
)
RETURNS BOOLEAN
LANGUAGE SQL
SECURITY DEFINER
SET search_path = ''
AS $function$
    SELECT EXISTS (
        SELECT 1
        FROM public.notification_jobs j
        JOIN public.digital_gifts g ON g.id = j.digital_gift_id
        JOIN public.notification_consents c
          ON c.related_gift_id = g.id
         AND c.channel = j.channel
         AND c.purpose = j.purpose
         AND c.consent_status = 'granted'
         AND c.withdrawn_at IS NULL
         AND (c.expires_at IS NULL OR c.expires_at > pg_catalog.clock_timestamp())
         AND c.contact_value = j.recipient_contact
        WHERE j.id = p_job_id
          AND j.claim_token = p_claim_token
          AND j.status = 'processing'
          AND j.category = 'gift_received'
          AND j.purpose = 'transactional'
          AND j.expires_at > pg_catalog.clock_timestamp()
          AND g.status IN ('activated', 'delivered', 'scheduled', 'opened', 'partially_redeemed')
          AND (
              (j.channel = 'email' AND j.contact_type = 'email' AND g.recipient_email = j.recipient_contact)
              OR (j.channel = 'whatsapp' AND j.contact_type = 'whatsapp' AND g.recipient_whatsapp_phone = j.recipient_contact)
              OR (j.channel = 'sms' AND j.contact_type = 'phone' AND g.recipient_sms_phone = j.recipient_contact)
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.notification_contact_suppressions s
              WHERE s.contact_hash = private.notification_contact_hash(j.recipient_contact)
                AND s.channel = j.channel
                AND s.purpose = j.purpose
          )
          AND EXISTS (
              SELECT 1
              FROM public.notification_provider_configs pc
              JOIN public.notification_providers p ON p.id = pc.provider_id
              WHERE pc.country_code = COALESCE(j.country_code, 'NG')
                AND pc.channel = j.channel
                AND pc.environment = 'production'
                AND pc.is_active = TRUE
                AND pc.is_primary = TRUE
                AND p.is_active = TRUE
                AND p.is_test_mode = FALSE
                AND (
                    (p.provider_code = 'termii'
                        AND j.channel = 'sms'
                        AND pc.secret_reference = 'TERMII_API_KEY'
                        AND pc.sender_identifier = 'TERMII_SENDER_ID'
                        AND pc.configuration->>'from_secret_name' = 'TERMII_FROM'
                        AND pc.configuration->>'api_base_url' = 'https://api.ng.termii.com')
                    OR (p.provider_code = 'resend'
                        AND j.channel = 'email'
                        AND pc.secret_reference = 'RESEND_API_KEY'
                        AND pc.sender_identifier = 'RESEND_FROM_EMAIL')
                    OR (p.provider_code = 'meta_whatsapp'
                        AND j.channel = 'whatsapp'
                        AND pc.secret_reference = 'META_WHATSAPP_ACCESS_TOKEN'
                        AND pc.sender_identifier = 'META_WHATSAPP_PHONE_NUMBER_ID'
                        AND pc.configuration->>'graph_api_version_secret_name' = 'META_GRAPH_API_VERSION'
                        AND pc.configuration->>'template_approved' = 'true'
                        AND pc.configuration->>'approved_template_name' ~ '^[a-z0-9_]{2,128}
          )
    );
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;

                        AND pc.configuration->>'template_language_code' ~ '^[a-z]{2,3}(_[A-Z]{2})?
          )
    );
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;
)
                )
          )
    );
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;
)
                )
          )
    );
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;

                        AND pc.configuration->>'template_language_code' ~ '^[a-z]{2,3}(_[A-Z]{2})?
                AND j.channel IN ('email', 'sms', 'whatsapp')
          )
          AND g.status IN ('activated', 'delivered', 'scheduled', 'opened', 'partially_redeemed')
          AND (
              (j.channel = 'email' AND j.contact_type = 'email' AND g.recipient_email = j.recipient_contact)
              OR (j.channel = 'whatsapp' AND j.contact_type = 'whatsapp' AND g.recipient_whatsapp_phone = j.recipient_contact)
              OR (j.channel = 'sms' AND j.contact_type = 'phone' AND g.recipient_sms_phone = j.recipient_contact)
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.notification_contact_suppressions s
              WHERE s.contact_hash = private.notification_contact_hash(j.recipient_contact)
                AND s.channel = j.channel
                AND s.purpose = j.purpose
          )
        ORDER BY j.priority ASC, COALESCE(j.next_attempt_at, j.scheduled_at, j.created_at), j.created_at
        FOR UPDATE OF j SKIP LOCKED
        LIMIT v_limit
    )
    UPDATE public.notification_jobs j
    SET status = 'processing',
        attempt_count = j.attempt_count + 1,
        claim_token = gen_random_uuid(),
        claimed_at = pg_catalog.clock_timestamp(),
        lease_expires_at = pg_catalog.clock_timestamp() + INTERVAL '2 minutes',
        updated_at = pg_catalog.clock_timestamp()
    FROM candidates c
    WHERE j.id = c.id
    RETURNING j.*;
END;
$function$;

CREATE OR REPLACE FUNCTION public.validate_gift_recipient_notification_claim(
    p_job_id UUID,
    p_claim_token UUID
)
RETURNS BOOLEAN
LANGUAGE SQL
SECURITY DEFINER
SET search_path = ''
AS $function$
    SELECT EXISTS (
        SELECT 1
        FROM public.notification_jobs j
        JOIN public.digital_gifts g ON g.id = j.digital_gift_id
        JOIN public.notification_consents c
          ON c.related_gift_id = g.id
         AND c.channel = j.channel
         AND c.purpose = j.purpose
         AND c.consent_status = 'granted'
         AND c.withdrawn_at IS NULL
         AND (c.expires_at IS NULL OR c.expires_at > pg_catalog.clock_timestamp())
         AND c.contact_value = j.recipient_contact
        WHERE j.id = p_job_id
          AND j.claim_token = p_claim_token
          AND j.status = 'processing'
          AND j.category = 'gift_received'
          AND j.purpose = 'transactional'
          AND j.expires_at > pg_catalog.clock_timestamp()
          AND g.status IN ('activated', 'delivered', 'scheduled', 'opened', 'partially_redeemed')
          AND (
              (j.channel = 'email' AND j.contact_type = 'email' AND g.recipient_email = j.recipient_contact)
              OR (j.channel = 'whatsapp' AND j.contact_type = 'whatsapp' AND g.recipient_whatsapp_phone = j.recipient_contact)
              OR (j.channel = 'sms' AND j.contact_type = 'phone' AND g.recipient_sms_phone = j.recipient_contact)
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.notification_contact_suppressions s
              WHERE s.contact_hash = private.notification_contact_hash(j.recipient_contact)
                AND s.channel = j.channel
                AND s.purpose = j.purpose
          )
          AND EXISTS (
              SELECT 1
              FROM public.notification_provider_configs pc
              JOIN public.notification_providers p ON p.id = pc.provider_id
              WHERE pc.country_code = COALESCE(j.country_code, 'NG')
                AND pc.channel = j.channel
                AND pc.environment = 'production'
                AND pc.is_active = TRUE
                AND pc.is_primary = TRUE
                AND p.is_active = TRUE
                AND p.is_test_mode = FALSE
          )
    );
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;
)
                )
                AND j.channel IN ('email', 'sms', 'whatsapp')
          )
          AND g.status IN ('activated', 'delivered', 'scheduled', 'opened', 'partially_redeemed')
          AND (
              (j.channel = 'email' AND j.contact_type = 'email' AND g.recipient_email = j.recipient_contact)
              OR (j.channel = 'whatsapp' AND j.contact_type = 'whatsapp' AND g.recipient_whatsapp_phone = j.recipient_contact)
              OR (j.channel = 'sms' AND j.contact_type = 'phone' AND g.recipient_sms_phone = j.recipient_contact)
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.notification_contact_suppressions s
              WHERE s.contact_hash = private.notification_contact_hash(j.recipient_contact)
                AND s.channel = j.channel
                AND s.purpose = j.purpose
          )
        ORDER BY j.priority ASC, COALESCE(j.next_attempt_at, j.scheduled_at, j.created_at), j.created_at
        FOR UPDATE OF j SKIP LOCKED
        LIMIT v_limit
    )
    UPDATE public.notification_jobs j
    SET status = 'processing',
        attempt_count = j.attempt_count + 1,
        claim_token = gen_random_uuid(),
        claimed_at = pg_catalog.clock_timestamp(),
        lease_expires_at = pg_catalog.clock_timestamp() + INTERVAL '2 minutes',
        updated_at = pg_catalog.clock_timestamp()
    FROM candidates c
    WHERE j.id = c.id
    RETURNING j.*;
END;
$function$;

CREATE OR REPLACE FUNCTION public.validate_gift_recipient_notification_claim(
    p_job_id UUID,
    p_claim_token UUID
)
RETURNS BOOLEAN
LANGUAGE SQL
SECURITY DEFINER
SET search_path = ''
AS $function$
    SELECT EXISTS (
        SELECT 1
        FROM public.notification_jobs j
        JOIN public.digital_gifts g ON g.id = j.digital_gift_id
        JOIN public.notification_consents c
          ON c.related_gift_id = g.id
         AND c.channel = j.channel
         AND c.purpose = j.purpose
         AND c.consent_status = 'granted'
         AND c.withdrawn_at IS NULL
         AND (c.expires_at IS NULL OR c.expires_at > pg_catalog.clock_timestamp())
         AND c.contact_value = j.recipient_contact
        WHERE j.id = p_job_id
          AND j.claim_token = p_claim_token
          AND j.status = 'processing'
          AND j.category = 'gift_received'
          AND j.purpose = 'transactional'
          AND j.expires_at > pg_catalog.clock_timestamp()
          AND g.status IN ('activated', 'delivered', 'scheduled', 'opened', 'partially_redeemed')
          AND (
              (j.channel = 'email' AND j.contact_type = 'email' AND g.recipient_email = j.recipient_contact)
              OR (j.channel = 'whatsapp' AND j.contact_type = 'whatsapp' AND g.recipient_whatsapp_phone = j.recipient_contact)
              OR (j.channel = 'sms' AND j.contact_type = 'phone' AND g.recipient_sms_phone = j.recipient_contact)
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.notification_contact_suppressions s
              WHERE s.contact_hash = private.notification_contact_hash(j.recipient_contact)
                AND s.channel = j.channel
                AND s.purpose = j.purpose
          )
          AND EXISTS (
              SELECT 1
              FROM public.notification_provider_configs pc
              JOIN public.notification_providers p ON p.id = pc.provider_id
              WHERE pc.country_code = COALESCE(j.country_code, 'NG')
                AND pc.channel = j.channel
                AND pc.environment = 'production'
                AND pc.is_active = TRUE
                AND pc.is_primary = TRUE
                AND p.is_active = TRUE
                AND p.is_test_mode = FALSE
                AND (
                    (p.provider_code = 'termii'
                        AND j.channel = 'sms'
                        AND pc.secret_reference = 'TERMII_API_KEY'
                        AND pc.sender_identifier = 'TERMII_SENDER_ID'
                        AND pc.configuration->>'from_secret_name' = 'TERMII_FROM'
                        AND pc.configuration->>'api_base_url' = 'https://api.ng.termii.com')
                    OR (p.provider_code = 'resend'
                        AND j.channel = 'email'
                        AND pc.secret_reference = 'RESEND_API_KEY'
                        AND pc.sender_identifier = 'RESEND_FROM_EMAIL')
                    OR (p.provider_code = 'meta_whatsapp'
                        AND j.channel = 'whatsapp'
                        AND pc.secret_reference = 'META_WHATSAPP_ACCESS_TOKEN'
                        AND pc.sender_identifier = 'META_WHATSAPP_PHONE_NUMBER_ID'
                        AND pc.configuration->>'graph_api_version_secret_name' = 'META_GRAPH_API_VERSION'
                        AND pc.configuration->>'template_approved' = 'true'
                        AND pc.configuration->>'approved_template_name' ~ '^[a-z0-9_]{2,128}
          )
    );
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;

                        AND pc.configuration->>'template_language_code' ~ '^[a-z]{2,3}(_[A-Z]{2})?
          )
    );
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;
)
                )
          )
    );
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;

                        AND pc.configuration->>'template_language_code' ~ '^[a-z]{2,3}(_[A-Z]{2})?
          )
          AND g.status IN ('activated', 'delivered', 'scheduled', 'opened', 'partially_redeemed')
          AND (
              (j.channel = 'email' AND j.contact_type = 'email' AND g.recipient_email = j.recipient_contact)
              OR (j.channel = 'whatsapp' AND j.contact_type = 'whatsapp' AND g.recipient_whatsapp_phone = j.recipient_contact)
              OR (j.channel = 'sms' AND j.contact_type = 'phone' AND g.recipient_sms_phone = j.recipient_contact)
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.notification_contact_suppressions s
              WHERE s.contact_hash = private.notification_contact_hash(j.recipient_contact)
                AND s.channel = j.channel
                AND s.purpose = j.purpose
          )
        ORDER BY j.priority ASC, COALESCE(j.next_attempt_at, j.scheduled_at, j.created_at), j.created_at
        FOR UPDATE OF j SKIP LOCKED
        LIMIT v_limit
    )
    UPDATE public.notification_jobs j
    SET status = 'processing',
        attempt_count = j.attempt_count + 1,
        claim_token = gen_random_uuid(),
        claimed_at = pg_catalog.clock_timestamp(),
        lease_expires_at = pg_catalog.clock_timestamp() + INTERVAL '2 minutes',
        updated_at = pg_catalog.clock_timestamp()
    FROM candidates c
    WHERE j.id = c.id
    RETURNING j.*;
END;
$function$;

CREATE OR REPLACE FUNCTION public.validate_gift_recipient_notification_claim(
    p_job_id UUID,
    p_claim_token UUID
)
RETURNS BOOLEAN
LANGUAGE SQL
SECURITY DEFINER
SET search_path = ''
AS $function$
    SELECT EXISTS (
        SELECT 1
        FROM public.notification_jobs j
        JOIN public.digital_gifts g ON g.id = j.digital_gift_id
        JOIN public.notification_consents c
          ON c.related_gift_id = g.id
         AND c.channel = j.channel
         AND c.purpose = j.purpose
         AND c.consent_status = 'granted'
         AND c.withdrawn_at IS NULL
         AND (c.expires_at IS NULL OR c.expires_at > pg_catalog.clock_timestamp())
         AND c.contact_value = j.recipient_contact
        WHERE j.id = p_job_id
          AND j.claim_token = p_claim_token
          AND j.status = 'processing'
          AND j.category = 'gift_received'
          AND j.purpose = 'transactional'
          AND j.expires_at > pg_catalog.clock_timestamp()
          AND g.status IN ('activated', 'delivered', 'scheduled', 'opened', 'partially_redeemed')
          AND (
              (j.channel = 'email' AND j.contact_type = 'email' AND g.recipient_email = j.recipient_contact)
              OR (j.channel = 'whatsapp' AND j.contact_type = 'whatsapp' AND g.recipient_whatsapp_phone = j.recipient_contact)
              OR (j.channel = 'sms' AND j.contact_type = 'phone' AND g.recipient_sms_phone = j.recipient_contact)
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.notification_contact_suppressions s
              WHERE s.contact_hash = private.notification_contact_hash(j.recipient_contact)
                AND s.channel = j.channel
                AND s.purpose = j.purpose
          )
          AND EXISTS (
              SELECT 1
              FROM public.notification_provider_configs pc
              JOIN public.notification_providers p ON p.id = pc.provider_id
              WHERE pc.country_code = COALESCE(j.country_code, 'NG')
                AND pc.channel = j.channel
                AND pc.environment = 'production'
                AND pc.is_active = TRUE
                AND pc.is_primary = TRUE
                AND p.is_active = TRUE
                AND p.is_test_mode = FALSE
                AND (
                    (p.provider_code = 'termii'
                        AND j.channel = 'sms'
                        AND pc.secret_reference = 'TERMII_API_KEY'
                        AND pc.sender_identifier = 'TERMII_SENDER_ID'
                        AND pc.configuration->>'from_secret_name' = 'TERMII_FROM'
                        AND pc.configuration->>'api_base_url' = 'https://api.ng.termii.com')
                    OR (p.provider_code = 'resend'
                        AND j.channel = 'email'
                        AND pc.secret_reference = 'RESEND_API_KEY'
                        AND pc.sender_identifier = 'RESEND_FROM_EMAIL')
                    OR (p.provider_code = 'meta_whatsapp'
                        AND j.channel = 'whatsapp'
                        AND pc.secret_reference = 'META_WHATSAPP_ACCESS_TOKEN'
                        AND pc.sender_identifier = 'META_WHATSAPP_PHONE_NUMBER_ID'
                        AND pc.configuration->>'graph_api_version_secret_name' = 'META_GRAPH_API_VERSION'
                        AND pc.configuration->>'template_approved' = 'true'
                        AND pc.configuration->>'approved_template_name' ~ '^[a-z0-9_]{2,128}
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;

                        AND pc.configuration->>'template_language_code' ~ '^[a-z]{2,3}(_[A-Z]{2})?
                AND j.channel IN ('email', 'sms', 'whatsapp')
          )
          AND g.status IN ('activated', 'delivered', 'scheduled', 'opened', 'partially_redeemed')
          AND (
              (j.channel = 'email' AND j.contact_type = 'email' AND g.recipient_email = j.recipient_contact)
              OR (j.channel = 'whatsapp' AND j.contact_type = 'whatsapp' AND g.recipient_whatsapp_phone = j.recipient_contact)
              OR (j.channel = 'sms' AND j.contact_type = 'phone' AND g.recipient_sms_phone = j.recipient_contact)
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.notification_contact_suppressions s
              WHERE s.contact_hash = private.notification_contact_hash(j.recipient_contact)
                AND s.channel = j.channel
                AND s.purpose = j.purpose
          )
        ORDER BY j.priority ASC, COALESCE(j.next_attempt_at, j.scheduled_at, j.created_at), j.created_at
        FOR UPDATE OF j SKIP LOCKED
        LIMIT v_limit
    )
    UPDATE public.notification_jobs j
    SET status = 'processing',
        attempt_count = j.attempt_count + 1,
        claim_token = gen_random_uuid(),
        claimed_at = pg_catalog.clock_timestamp(),
        lease_expires_at = pg_catalog.clock_timestamp() + INTERVAL '2 minutes',
        updated_at = pg_catalog.clock_timestamp()
    FROM candidates c
    WHERE j.id = c.id
    RETURNING j.*;
END;
$function$;

CREATE OR REPLACE FUNCTION public.validate_gift_recipient_notification_claim(
    p_job_id UUID,
    p_claim_token UUID
)
RETURNS BOOLEAN
LANGUAGE SQL
SECURITY DEFINER
SET search_path = ''
AS $function$
    SELECT EXISTS (
        SELECT 1
        FROM public.notification_jobs j
        JOIN public.digital_gifts g ON g.id = j.digital_gift_id
        JOIN public.notification_consents c
          ON c.related_gift_id = g.id
         AND c.channel = j.channel
         AND c.purpose = j.purpose
         AND c.consent_status = 'granted'
         AND c.withdrawn_at IS NULL
         AND (c.expires_at IS NULL OR c.expires_at > pg_catalog.clock_timestamp())
         AND c.contact_value = j.recipient_contact
        WHERE j.id = p_job_id
          AND j.claim_token = p_claim_token
          AND j.status = 'processing'
          AND j.category = 'gift_received'
          AND j.purpose = 'transactional'
          AND j.expires_at > pg_catalog.clock_timestamp()
          AND g.status IN ('activated', 'delivered', 'scheduled', 'opened', 'partially_redeemed')
          AND (
              (j.channel = 'email' AND j.contact_type = 'email' AND g.recipient_email = j.recipient_contact)
              OR (j.channel = 'whatsapp' AND j.contact_type = 'whatsapp' AND g.recipient_whatsapp_phone = j.recipient_contact)
              OR (j.channel = 'sms' AND j.contact_type = 'phone' AND g.recipient_sms_phone = j.recipient_contact)
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.notification_contact_suppressions s
              WHERE s.contact_hash = private.notification_contact_hash(j.recipient_contact)
                AND s.channel = j.channel
                AND s.purpose = j.purpose
          )
          AND EXISTS (
              SELECT 1
              FROM public.notification_provider_configs pc
              JOIN public.notification_providers p ON p.id = pc.provider_id
              WHERE pc.country_code = COALESCE(j.country_code, 'NG')
                AND pc.channel = j.channel
                AND pc.environment = 'production'
                AND pc.is_active = TRUE
                AND pc.is_primary = TRUE
                AND p.is_active = TRUE
                AND p.is_test_mode = FALSE
          )
    );
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;
)
                )
                AND j.channel IN ('email', 'sms', 'whatsapp')
          )
          AND g.status IN ('activated', 'delivered', 'scheduled', 'opened', 'partially_redeemed')
          AND (
              (j.channel = 'email' AND j.contact_type = 'email' AND g.recipient_email = j.recipient_contact)
              OR (j.channel = 'whatsapp' AND j.contact_type = 'whatsapp' AND g.recipient_whatsapp_phone = j.recipient_contact)
              OR (j.channel = 'sms' AND j.contact_type = 'phone' AND g.recipient_sms_phone = j.recipient_contact)
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.notification_contact_suppressions s
              WHERE s.contact_hash = private.notification_contact_hash(j.recipient_contact)
                AND s.channel = j.channel
                AND s.purpose = j.purpose
          )
        ORDER BY j.priority ASC, COALESCE(j.next_attempt_at, j.scheduled_at, j.created_at), j.created_at
        FOR UPDATE OF j SKIP LOCKED
        LIMIT v_limit
    )
    UPDATE public.notification_jobs j
    SET status = 'processing',
        attempt_count = j.attempt_count + 1,
        claim_token = gen_random_uuid(),
        claimed_at = pg_catalog.clock_timestamp(),
        lease_expires_at = pg_catalog.clock_timestamp() + INTERVAL '2 minutes',
        updated_at = pg_catalog.clock_timestamp()
    FROM candidates c
    WHERE j.id = c.id
    RETURNING j.*;
END;
$function$;

CREATE OR REPLACE FUNCTION public.validate_gift_recipient_notification_claim(
    p_job_id UUID,
    p_claim_token UUID
)
RETURNS BOOLEAN
LANGUAGE SQL
SECURITY DEFINER
SET search_path = ''
AS $function$
    SELECT EXISTS (
        SELECT 1
        FROM public.notification_jobs j
        JOIN public.digital_gifts g ON g.id = j.digital_gift_id
        JOIN public.notification_consents c
          ON c.related_gift_id = g.id
         AND c.channel = j.channel
         AND c.purpose = j.purpose
         AND c.consent_status = 'granted'
         AND c.withdrawn_at IS NULL
         AND (c.expires_at IS NULL OR c.expires_at > pg_catalog.clock_timestamp())
         AND c.contact_value = j.recipient_contact
        WHERE j.id = p_job_id
          AND j.claim_token = p_claim_token
          AND j.status = 'processing'
          AND j.category = 'gift_received'
          AND j.purpose = 'transactional'
          AND j.expires_at > pg_catalog.clock_timestamp()
          AND g.status IN ('activated', 'delivered', 'scheduled', 'opened', 'partially_redeemed')
          AND (
              (j.channel = 'email' AND j.contact_type = 'email' AND g.recipient_email = j.recipient_contact)
              OR (j.channel = 'whatsapp' AND j.contact_type = 'whatsapp' AND g.recipient_whatsapp_phone = j.recipient_contact)
              OR (j.channel = 'sms' AND j.contact_type = 'phone' AND g.recipient_sms_phone = j.recipient_contact)
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.notification_contact_suppressions s
              WHERE s.contact_hash = private.notification_contact_hash(j.recipient_contact)
                AND s.channel = j.channel
                AND s.purpose = j.purpose
          )
          AND EXISTS (
              SELECT 1
              FROM public.notification_provider_configs pc
              JOIN public.notification_providers p ON p.id = pc.provider_id
              WHERE pc.country_code = COALESCE(j.country_code, 'NG')
                AND pc.channel = j.channel
                AND pc.environment = 'production'
                AND pc.is_active = TRUE
                AND pc.is_primary = TRUE
                AND p.is_active = TRUE
                AND p.is_test_mode = FALSE
                AND (
                    (p.provider_code = 'termii'
                        AND j.channel = 'sms'
                        AND pc.secret_reference = 'TERMII_API_KEY'
                        AND pc.sender_identifier = 'TERMII_SENDER_ID'
                        AND pc.configuration->>'from_secret_name' = 'TERMII_FROM'
                        AND pc.configuration->>'api_base_url' = 'https://api.ng.termii.com')
                    OR (p.provider_code = 'resend'
                        AND j.channel = 'email'
                        AND pc.secret_reference = 'RESEND_API_KEY'
                        AND pc.sender_identifier = 'RESEND_FROM_EMAIL')
                    OR (p.provider_code = 'meta_whatsapp'
                        AND j.channel = 'whatsapp'
                        AND pc.secret_reference = 'META_WHATSAPP_ACCESS_TOKEN'
                        AND pc.sender_identifier = 'META_WHATSAPP_PHONE_NUMBER_ID'
                        AND pc.configuration->>'graph_api_version_secret_name' = 'META_GRAPH_API_VERSION'
                        AND pc.configuration->>'template_approved' = 'true'
                        AND pc.configuration->>'approved_template_name' ~ '^[a-z0-9_]{2,128}
          )
    );
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;

                        AND pc.configuration->>'template_language_code' ~ '^[a-z]{2,3}(_[A-Z]{2})?
          )
    );
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;
)
                )
          )
    );
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;

                        AND pc.configuration->>'template_language_code' ~ '^[a-z]{2,3}(_[A-Z]{2})?
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;

                        AND pc.configuration->>'template_language_code' ~ '^[a-z]{2,3}(_[A-Z]{2})?
                AND j.channel IN ('email', 'sms', 'whatsapp')
          )
          AND g.status IN ('activated', 'delivered', 'scheduled', 'opened', 'partially_redeemed')
          AND (
              (j.channel = 'email' AND j.contact_type = 'email' AND g.recipient_email = j.recipient_contact)
              OR (j.channel = 'whatsapp' AND j.contact_type = 'whatsapp' AND g.recipient_whatsapp_phone = j.recipient_contact)
              OR (j.channel = 'sms' AND j.contact_type = 'phone' AND g.recipient_sms_phone = j.recipient_contact)
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.notification_contact_suppressions s
              WHERE s.contact_hash = private.notification_contact_hash(j.recipient_contact)
                AND s.channel = j.channel
                AND s.purpose = j.purpose
          )
        ORDER BY j.priority ASC, COALESCE(j.next_attempt_at, j.scheduled_at, j.created_at), j.created_at
        FOR UPDATE OF j SKIP LOCKED
        LIMIT v_limit
    )
    UPDATE public.notification_jobs j
    SET status = 'processing',
        attempt_count = j.attempt_count + 1,
        claim_token = gen_random_uuid(),
        claimed_at = pg_catalog.clock_timestamp(),
        lease_expires_at = pg_catalog.clock_timestamp() + INTERVAL '2 minutes',
        updated_at = pg_catalog.clock_timestamp()
    FROM candidates c
    WHERE j.id = c.id
    RETURNING j.*;
END;
$function$;

CREATE OR REPLACE FUNCTION public.validate_gift_recipient_notification_claim(
    p_job_id UUID,
    p_claim_token UUID
)
RETURNS BOOLEAN
LANGUAGE SQL
SECURITY DEFINER
SET search_path = ''
AS $function$
    SELECT EXISTS (
        SELECT 1
        FROM public.notification_jobs j
        JOIN public.digital_gifts g ON g.id = j.digital_gift_id
        JOIN public.notification_consents c
          ON c.related_gift_id = g.id
         AND c.channel = j.channel
         AND c.purpose = j.purpose
         AND c.consent_status = 'granted'
         AND c.withdrawn_at IS NULL
         AND (c.expires_at IS NULL OR c.expires_at > pg_catalog.clock_timestamp())
         AND c.contact_value = j.recipient_contact
        WHERE j.id = p_job_id
          AND j.claim_token = p_claim_token
          AND j.status = 'processing'
          AND j.category = 'gift_received'
          AND j.purpose = 'transactional'
          AND j.expires_at > pg_catalog.clock_timestamp()
          AND g.status IN ('activated', 'delivered', 'scheduled', 'opened', 'partially_redeemed')
          AND (
              (j.channel = 'email' AND j.contact_type = 'email' AND g.recipient_email = j.recipient_contact)
              OR (j.channel = 'whatsapp' AND j.contact_type = 'whatsapp' AND g.recipient_whatsapp_phone = j.recipient_contact)
              OR (j.channel = 'sms' AND j.contact_type = 'phone' AND g.recipient_sms_phone = j.recipient_contact)
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.notification_contact_suppressions s
              WHERE s.contact_hash = private.notification_contact_hash(j.recipient_contact)
                AND s.channel = j.channel
                AND s.purpose = j.purpose
          )
          AND EXISTS (
              SELECT 1
              FROM public.notification_provider_configs pc
              JOIN public.notification_providers p ON p.id = pc.provider_id
              WHERE pc.country_code = COALESCE(j.country_code, 'NG')
                AND pc.channel = j.channel
                AND pc.environment = 'production'
                AND pc.is_active = TRUE
                AND pc.is_primary = TRUE
                AND p.is_active = TRUE
                AND p.is_test_mode = FALSE
          )
    );
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;
)
                )
                AND j.channel IN ('email', 'sms', 'whatsapp')
          )
          AND g.status IN ('activated', 'delivered', 'scheduled', 'opened', 'partially_redeemed')
          AND (
              (j.channel = 'email' AND j.contact_type = 'email' AND g.recipient_email = j.recipient_contact)
              OR (j.channel = 'whatsapp' AND j.contact_type = 'whatsapp' AND g.recipient_whatsapp_phone = j.recipient_contact)
              OR (j.channel = 'sms' AND j.contact_type = 'phone' AND g.recipient_sms_phone = j.recipient_contact)
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.notification_contact_suppressions s
              WHERE s.contact_hash = private.notification_contact_hash(j.recipient_contact)
                AND s.channel = j.channel
                AND s.purpose = j.purpose
          )
        ORDER BY j.priority ASC, COALESCE(j.next_attempt_at, j.scheduled_at, j.created_at), j.created_at
        FOR UPDATE OF j SKIP LOCKED
        LIMIT v_limit
    )
    UPDATE public.notification_jobs j
    SET status = 'processing',
        attempt_count = j.attempt_count + 1,
        claim_token = gen_random_uuid(),
        claimed_at = pg_catalog.clock_timestamp(),
        lease_expires_at = pg_catalog.clock_timestamp() + INTERVAL '2 minutes',
        updated_at = pg_catalog.clock_timestamp()
    FROM candidates c
    WHERE j.id = c.id
    RETURNING j.*;
END;
$function$;

CREATE OR REPLACE FUNCTION public.validate_gift_recipient_notification_claim(
    p_job_id UUID,
    p_claim_token UUID
)
RETURNS BOOLEAN
LANGUAGE SQL
SECURITY DEFINER
SET search_path = ''
AS $function$
    SELECT EXISTS (
        SELECT 1
        FROM public.notification_jobs j
        JOIN public.digital_gifts g ON g.id = j.digital_gift_id
        JOIN public.notification_consents c
          ON c.related_gift_id = g.id
         AND c.channel = j.channel
         AND c.purpose = j.purpose
         AND c.consent_status = 'granted'
         AND c.withdrawn_at IS NULL
         AND (c.expires_at IS NULL OR c.expires_at > pg_catalog.clock_timestamp())
         AND c.contact_value = j.recipient_contact
        WHERE j.id = p_job_id
          AND j.claim_token = p_claim_token
          AND j.status = 'processing'
          AND j.category = 'gift_received'
          AND j.purpose = 'transactional'
          AND j.expires_at > pg_catalog.clock_timestamp()
          AND g.status IN ('activated', 'delivered', 'scheduled', 'opened', 'partially_redeemed')
          AND (
              (j.channel = 'email' AND j.contact_type = 'email' AND g.recipient_email = j.recipient_contact)
              OR (j.channel = 'whatsapp' AND j.contact_type = 'whatsapp' AND g.recipient_whatsapp_phone = j.recipient_contact)
              OR (j.channel = 'sms' AND j.contact_type = 'phone' AND g.recipient_sms_phone = j.recipient_contact)
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.notification_contact_suppressions s
              WHERE s.contact_hash = private.notification_contact_hash(j.recipient_contact)
                AND s.channel = j.channel
                AND s.purpose = j.purpose
          )
          AND EXISTS (
              SELECT 1
              FROM public.notification_provider_configs pc
              JOIN public.notification_providers p ON p.id = pc.provider_id
              WHERE pc.country_code = COALESCE(j.country_code, 'NG')
                AND pc.channel = j.channel
                AND pc.environment = 'production'
                AND pc.is_active = TRUE
                AND pc.is_primary = TRUE
                AND p.is_active = TRUE
                AND p.is_test_mode = FALSE
                AND (
                    (p.provider_code = 'termii'
                        AND j.channel = 'sms'
                        AND pc.secret_reference = 'TERMII_API_KEY'
                        AND pc.sender_identifier = 'TERMII_SENDER_ID'
                        AND pc.configuration->>'from_secret_name' = 'TERMII_FROM'
                        AND pc.configuration->>'api_base_url' = 'https://api.ng.termii.com')
                    OR (p.provider_code = 'resend'
                        AND j.channel = 'email'
                        AND pc.secret_reference = 'RESEND_API_KEY'
                        AND pc.sender_identifier = 'RESEND_FROM_EMAIL')
                    OR (p.provider_code = 'meta_whatsapp'
                        AND j.channel = 'whatsapp'
                        AND pc.secret_reference = 'META_WHATSAPP_ACCESS_TOKEN'
                        AND pc.sender_identifier = 'META_WHATSAPP_PHONE_NUMBER_ID'
                        AND pc.configuration->>'graph_api_version_secret_name' = 'META_GRAPH_API_VERSION'
                        AND pc.configuration->>'template_approved' = 'true'
                        AND pc.configuration->>'approved_template_name' ~ '^[a-z0-9_]{2,128}
          )
    );
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;

                        AND pc.configuration->>'template_language_code' ~ '^[a-z]{2,3}(_[A-Z]{2})?
          )
    );
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;
)
                )
          )
    );
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;
)
                )
          )
    );
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;

                        AND pc.configuration->>'template_language_code' ~ '^[a-z]{2,3}(_[A-Z]{2})?
                AND j.channel IN ('email', 'sms', 'whatsapp')
          )
          AND g.status IN ('activated', 'delivered', 'scheduled', 'opened', 'partially_redeemed')
          AND (
              (j.channel = 'email' AND j.contact_type = 'email' AND g.recipient_email = j.recipient_contact)
              OR (j.channel = 'whatsapp' AND j.contact_type = 'whatsapp' AND g.recipient_whatsapp_phone = j.recipient_contact)
              OR (j.channel = 'sms' AND j.contact_type = 'phone' AND g.recipient_sms_phone = j.recipient_contact)
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.notification_contact_suppressions s
              WHERE s.contact_hash = private.notification_contact_hash(j.recipient_contact)
                AND s.channel = j.channel
                AND s.purpose = j.purpose
          )
        ORDER BY j.priority ASC, COALESCE(j.next_attempt_at, j.scheduled_at, j.created_at), j.created_at
        FOR UPDATE OF j SKIP LOCKED
        LIMIT v_limit
    )
    UPDATE public.notification_jobs j
    SET status = 'processing',
        attempt_count = j.attempt_count + 1,
        claim_token = gen_random_uuid(),
        claimed_at = pg_catalog.clock_timestamp(),
        lease_expires_at = pg_catalog.clock_timestamp() + INTERVAL '2 minutes',
        updated_at = pg_catalog.clock_timestamp()
    FROM candidates c
    WHERE j.id = c.id
    RETURNING j.*;
END;
$function$;

CREATE OR REPLACE FUNCTION public.validate_gift_recipient_notification_claim(
    p_job_id UUID,
    p_claim_token UUID
)
RETURNS BOOLEAN
LANGUAGE SQL
SECURITY DEFINER
SET search_path = ''
AS $function$
    SELECT EXISTS (
        SELECT 1
        FROM public.notification_jobs j
        JOIN public.digital_gifts g ON g.id = j.digital_gift_id
        JOIN public.notification_consents c
          ON c.related_gift_id = g.id
         AND c.channel = j.channel
         AND c.purpose = j.purpose
         AND c.consent_status = 'granted'
         AND c.withdrawn_at IS NULL
         AND (c.expires_at IS NULL OR c.expires_at > pg_catalog.clock_timestamp())
         AND c.contact_value = j.recipient_contact
        WHERE j.id = p_job_id
          AND j.claim_token = p_claim_token
          AND j.status = 'processing'
          AND j.category = 'gift_received'
          AND j.purpose = 'transactional'
          AND j.expires_at > pg_catalog.clock_timestamp()
          AND g.status IN ('activated', 'delivered', 'scheduled', 'opened', 'partially_redeemed')
          AND (
              (j.channel = 'email' AND j.contact_type = 'email' AND g.recipient_email = j.recipient_contact)
              OR (j.channel = 'whatsapp' AND j.contact_type = 'whatsapp' AND g.recipient_whatsapp_phone = j.recipient_contact)
              OR (j.channel = 'sms' AND j.contact_type = 'phone' AND g.recipient_sms_phone = j.recipient_contact)
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.notification_contact_suppressions s
              WHERE s.contact_hash = private.notification_contact_hash(j.recipient_contact)
                AND s.channel = j.channel
                AND s.purpose = j.purpose
          )
          AND EXISTS (
              SELECT 1
              FROM public.notification_provider_configs pc
              JOIN public.notification_providers p ON p.id = pc.provider_id
              WHERE pc.country_code = COALESCE(j.country_code, 'NG')
                AND pc.channel = j.channel
                AND pc.environment = 'production'
                AND pc.is_active = TRUE
                AND pc.is_primary = TRUE
                AND p.is_active = TRUE
                AND p.is_test_mode = FALSE
          )
    );
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;
)
                )
                AND j.channel IN ('email', 'sms', 'whatsapp')
          )
          AND g.status IN ('activated', 'delivered', 'scheduled', 'opened', 'partially_redeemed')
          AND (
              (j.channel = 'email' AND j.contact_type = 'email' AND g.recipient_email = j.recipient_contact)
              OR (j.channel = 'whatsapp' AND j.contact_type = 'whatsapp' AND g.recipient_whatsapp_phone = j.recipient_contact)
              OR (j.channel = 'sms' AND j.contact_type = 'phone' AND g.recipient_sms_phone = j.recipient_contact)
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.notification_contact_suppressions s
              WHERE s.contact_hash = private.notification_contact_hash(j.recipient_contact)
                AND s.channel = j.channel
                AND s.purpose = j.purpose
          )
        ORDER BY j.priority ASC, COALESCE(j.next_attempt_at, j.scheduled_at, j.created_at), j.created_at
        FOR UPDATE OF j SKIP LOCKED
        LIMIT v_limit
    )
    UPDATE public.notification_jobs j
    SET status = 'processing',
        attempt_count = j.attempt_count + 1,
        claim_token = gen_random_uuid(),
        claimed_at = pg_catalog.clock_timestamp(),
        lease_expires_at = pg_catalog.clock_timestamp() + INTERVAL '2 minutes',
        updated_at = pg_catalog.clock_timestamp()
    FROM candidates c
    WHERE j.id = c.id
    RETURNING j.*;
END;
$function$;

CREATE OR REPLACE FUNCTION public.validate_gift_recipient_notification_claim(
    p_job_id UUID,
    p_claim_token UUID
)
RETURNS BOOLEAN
LANGUAGE SQL
SECURITY DEFINER
SET search_path = ''
AS $function$
    SELECT EXISTS (
        SELECT 1
        FROM public.notification_jobs j
        JOIN public.digital_gifts g ON g.id = j.digital_gift_id
        JOIN public.notification_consents c
          ON c.related_gift_id = g.id
         AND c.channel = j.channel
         AND c.purpose = j.purpose
         AND c.consent_status = 'granted'
         AND c.withdrawn_at IS NULL
         AND (c.expires_at IS NULL OR c.expires_at > pg_catalog.clock_timestamp())
         AND c.contact_value = j.recipient_contact
        WHERE j.id = p_job_id
          AND j.claim_token = p_claim_token
          AND j.status = 'processing'
          AND j.category = 'gift_received'
          AND j.purpose = 'transactional'
          AND j.expires_at > pg_catalog.clock_timestamp()
          AND g.status IN ('activated', 'delivered', 'scheduled', 'opened', 'partially_redeemed')
          AND (
              (j.channel = 'email' AND j.contact_type = 'email' AND g.recipient_email = j.recipient_contact)
              OR (j.channel = 'whatsapp' AND j.contact_type = 'whatsapp' AND g.recipient_whatsapp_phone = j.recipient_contact)
              OR (j.channel = 'sms' AND j.contact_type = 'phone' AND g.recipient_sms_phone = j.recipient_contact)
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.notification_contact_suppressions s
              WHERE s.contact_hash = private.notification_contact_hash(j.recipient_contact)
                AND s.channel = j.channel
                AND s.purpose = j.purpose
          )
          AND EXISTS (
              SELECT 1
              FROM public.notification_provider_configs pc
              JOIN public.notification_providers p ON p.id = pc.provider_id
              WHERE pc.country_code = COALESCE(j.country_code, 'NG')
                AND pc.channel = j.channel
                AND pc.environment = 'production'
                AND pc.is_active = TRUE
                AND pc.is_primary = TRUE
                AND p.is_active = TRUE
                AND p.is_test_mode = FALSE
                AND (
                    (p.provider_code = 'termii'
                        AND j.channel = 'sms'
                        AND pc.secret_reference = 'TERMII_API_KEY'
                        AND pc.sender_identifier = 'TERMII_SENDER_ID'
                        AND pc.configuration->>'from_secret_name' = 'TERMII_FROM'
                        AND pc.configuration->>'api_base_url' = 'https://api.ng.termii.com')
                    OR (p.provider_code = 'resend'
                        AND j.channel = 'email'
                        AND pc.secret_reference = 'RESEND_API_KEY'
                        AND pc.sender_identifier = 'RESEND_FROM_EMAIL')
                    OR (p.provider_code = 'meta_whatsapp'
                        AND j.channel = 'whatsapp'
                        AND pc.secret_reference = 'META_WHATSAPP_ACCESS_TOKEN'
                        AND pc.sender_identifier = 'META_WHATSAPP_PHONE_NUMBER_ID'
                        AND pc.configuration->>'graph_api_version_secret_name' = 'META_GRAPH_API_VERSION'
                        AND pc.configuration->>'template_approved' = 'true'
                        AND pc.configuration->>'approved_template_name' ~ '^[a-z0-9_]{2,128}
          )
    );
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;

                        AND pc.configuration->>'template_language_code' ~ '^[a-z]{2,3}(_[A-Z]{2})?
          )
    );
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;
)
                )
          )
    );
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;

                AND j.channel IN ('email', 'sms', 'whatsapp')
          )
          AND g.status IN ('activated', 'delivered', 'scheduled', 'opened', 'partially_redeemed')
          AND (
              (j.channel = 'email' AND j.contact_type = 'email' AND g.recipient_email = j.recipient_contact)
              OR (j.channel = 'whatsapp' AND j.contact_type = 'whatsapp' AND g.recipient_whatsapp_phone = j.recipient_contact)
              OR (j.channel = 'sms' AND j.contact_type = 'phone' AND g.recipient_sms_phone = j.recipient_contact)
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.notification_contact_suppressions s
              WHERE s.contact_hash = private.notification_contact_hash(j.recipient_contact)
                AND s.channel = j.channel
                AND s.purpose = j.purpose
          )
        ORDER BY j.priority ASC, COALESCE(j.next_attempt_at, j.scheduled_at, j.created_at), j.created_at
        FOR UPDATE OF j SKIP LOCKED
        LIMIT v_limit
    )
    UPDATE public.notification_jobs j
    SET status = 'processing',
        attempt_count = j.attempt_count + 1,
        claim_token = gen_random_uuid(),
        claimed_at = pg_catalog.clock_timestamp(),
        lease_expires_at = pg_catalog.clock_timestamp() + INTERVAL '2 minutes',
        updated_at = pg_catalog.clock_timestamp()
    FROM candidates c
    WHERE j.id = c.id
    RETURNING j.*;
END;
$function$;

CREATE OR REPLACE FUNCTION public.validate_gift_recipient_notification_claim(
    p_job_id UUID,
    p_claim_token UUID
)
RETURNS BOOLEAN
LANGUAGE SQL
SECURITY DEFINER
SET search_path = ''
AS $function$
    SELECT EXISTS (
        SELECT 1
        FROM public.notification_jobs j
        JOIN public.digital_gifts g ON g.id = j.digital_gift_id
        JOIN public.notification_consents c
          ON c.related_gift_id = g.id
         AND c.channel = j.channel
         AND c.purpose = j.purpose
         AND c.consent_status = 'granted'
         AND c.withdrawn_at IS NULL
         AND (c.expires_at IS NULL OR c.expires_at > pg_catalog.clock_timestamp())
         AND c.contact_value = j.recipient_contact
        WHERE j.id = p_job_id
          AND j.claim_token = p_claim_token
          AND j.status = 'processing'
          AND j.category = 'gift_received'
          AND j.purpose = 'transactional'
          AND j.expires_at > pg_catalog.clock_timestamp()
          AND g.status IN ('activated', 'delivered', 'scheduled', 'opened', 'partially_redeemed')
          AND (
              (j.channel = 'email' AND j.contact_type = 'email' AND g.recipient_email = j.recipient_contact)
              OR (j.channel = 'whatsapp' AND j.contact_type = 'whatsapp' AND g.recipient_whatsapp_phone = j.recipient_contact)
              OR (j.channel = 'sms' AND j.contact_type = 'phone' AND g.recipient_sms_phone = j.recipient_contact)
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.notification_contact_suppressions s
              WHERE s.contact_hash = private.notification_contact_hash(j.recipient_contact)
                AND s.channel = j.channel
                AND s.purpose = j.purpose
          )
          AND EXISTS (
              SELECT 1
              FROM public.notification_provider_configs pc
              JOIN public.notification_providers p ON p.id = pc.provider_id
              WHERE pc.country_code = COALESCE(j.country_code, 'NG')
                AND pc.channel = j.channel
                AND pc.environment = 'production'
                AND pc.is_active = TRUE
                AND pc.is_primary = TRUE
                AND p.is_active = TRUE
                AND p.is_test_mode = FALSE
                AND (
                    (p.provider_code = 'termii'
                        AND j.channel = 'sms'
                        AND pc.secret_reference = 'TERMII_API_KEY'
                        AND pc.sender_identifier = 'TERMII_SENDER_ID'
                        AND pc.configuration->>'from_secret_name' = 'TERMII_FROM'
                        AND pc.configuration->>'api_base_url' = 'https://api.ng.termii.com')
                    OR (p.provider_code = 'resend'
                        AND j.channel = 'email'
                        AND pc.secret_reference = 'RESEND_API_KEY'
                        AND pc.sender_identifier = 'RESEND_FROM_EMAIL')
                    OR (p.provider_code = 'meta_whatsapp'
                        AND j.channel = 'whatsapp'
                        AND pc.secret_reference = 'META_WHATSAPP_ACCESS_TOKEN'
                        AND pc.sender_identifier = 'META_WHATSAPP_PHONE_NUMBER_ID'
                        AND pc.configuration->>'graph_api_version_secret_name' = 'META_GRAPH_API_VERSION'
                        AND pc.configuration->>'template_approved' = 'true'
                        AND pc.configuration->>'approved_template_name' ~ '^[a-z0-9_]{2,128}
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;

                        AND pc.configuration->>'template_language_code' ~ '^[a-z]{2,3}(_[A-Z]{2})?
                AND j.channel IN ('email', 'sms', 'whatsapp')
          )
          AND g.status IN ('activated', 'delivered', 'scheduled', 'opened', 'partially_redeemed')
          AND (
              (j.channel = 'email' AND j.contact_type = 'email' AND g.recipient_email = j.recipient_contact)
              OR (j.channel = 'whatsapp' AND j.contact_type = 'whatsapp' AND g.recipient_whatsapp_phone = j.recipient_contact)
              OR (j.channel = 'sms' AND j.contact_type = 'phone' AND g.recipient_sms_phone = j.recipient_contact)
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.notification_contact_suppressions s
              WHERE s.contact_hash = private.notification_contact_hash(j.recipient_contact)
                AND s.channel = j.channel
                AND s.purpose = j.purpose
          )
        ORDER BY j.priority ASC, COALESCE(j.next_attempt_at, j.scheduled_at, j.created_at), j.created_at
        FOR UPDATE OF j SKIP LOCKED
        LIMIT v_limit
    )
    UPDATE public.notification_jobs j
    SET status = 'processing',
        attempt_count = j.attempt_count + 1,
        claim_token = gen_random_uuid(),
        claimed_at = pg_catalog.clock_timestamp(),
        lease_expires_at = pg_catalog.clock_timestamp() + INTERVAL '2 minutes',
        updated_at = pg_catalog.clock_timestamp()
    FROM candidates c
    WHERE j.id = c.id
    RETURNING j.*;
END;
$function$;

CREATE OR REPLACE FUNCTION public.validate_gift_recipient_notification_claim(
    p_job_id UUID,
    p_claim_token UUID
)
RETURNS BOOLEAN
LANGUAGE SQL
SECURITY DEFINER
SET search_path = ''
AS $function$
    SELECT EXISTS (
        SELECT 1
        FROM public.notification_jobs j
        JOIN public.digital_gifts g ON g.id = j.digital_gift_id
        JOIN public.notification_consents c
          ON c.related_gift_id = g.id
         AND c.channel = j.channel
         AND c.purpose = j.purpose
         AND c.consent_status = 'granted'
         AND c.withdrawn_at IS NULL
         AND (c.expires_at IS NULL OR c.expires_at > pg_catalog.clock_timestamp())
         AND c.contact_value = j.recipient_contact
        WHERE j.id = p_job_id
          AND j.claim_token = p_claim_token
          AND j.status = 'processing'
          AND j.category = 'gift_received'
          AND j.purpose = 'transactional'
          AND j.expires_at > pg_catalog.clock_timestamp()
          AND g.status IN ('activated', 'delivered', 'scheduled', 'opened', 'partially_redeemed')
          AND (
              (j.channel = 'email' AND j.contact_type = 'email' AND g.recipient_email = j.recipient_contact)
              OR (j.channel = 'whatsapp' AND j.contact_type = 'whatsapp' AND g.recipient_whatsapp_phone = j.recipient_contact)
              OR (j.channel = 'sms' AND j.contact_type = 'phone' AND g.recipient_sms_phone = j.recipient_contact)
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.notification_contact_suppressions s
              WHERE s.contact_hash = private.notification_contact_hash(j.recipient_contact)
                AND s.channel = j.channel
                AND s.purpose = j.purpose
          )
          AND EXISTS (
              SELECT 1
              FROM public.notification_provider_configs pc
              JOIN public.notification_providers p ON p.id = pc.provider_id
              WHERE pc.country_code = COALESCE(j.country_code, 'NG')
                AND pc.channel = j.channel
                AND pc.environment = 'production'
                AND pc.is_active = TRUE
                AND pc.is_primary = TRUE
                AND p.is_active = TRUE
                AND p.is_test_mode = FALSE
          )
    );
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;
)
                )
                AND j.channel IN ('email', 'sms', 'whatsapp')
          )
          AND g.status IN ('activated', 'delivered', 'scheduled', 'opened', 'partially_redeemed')
          AND (
              (j.channel = 'email' AND j.contact_type = 'email' AND g.recipient_email = j.recipient_contact)
              OR (j.channel = 'whatsapp' AND j.contact_type = 'whatsapp' AND g.recipient_whatsapp_phone = j.recipient_contact)
              OR (j.channel = 'sms' AND j.contact_type = 'phone' AND g.recipient_sms_phone = j.recipient_contact)
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.notification_contact_suppressions s
              WHERE s.contact_hash = private.notification_contact_hash(j.recipient_contact)
                AND s.channel = j.channel
                AND s.purpose = j.purpose
          )
        ORDER BY j.priority ASC, COALESCE(j.next_attempt_at, j.scheduled_at, j.created_at), j.created_at
        FOR UPDATE OF j SKIP LOCKED
        LIMIT v_limit
    )
    UPDATE public.notification_jobs j
    SET status = 'processing',
        attempt_count = j.attempt_count + 1,
        claim_token = gen_random_uuid(),
        claimed_at = pg_catalog.clock_timestamp(),
        lease_expires_at = pg_catalog.clock_timestamp() + INTERVAL '2 minutes',
        updated_at = pg_catalog.clock_timestamp()
    FROM candidates c
    WHERE j.id = c.id
    RETURNING j.*;
END;
$function$;

CREATE OR REPLACE FUNCTION public.validate_gift_recipient_notification_claim(
    p_job_id UUID,
    p_claim_token UUID
)
RETURNS BOOLEAN
LANGUAGE SQL
SECURITY DEFINER
SET search_path = ''
AS $function$
    SELECT EXISTS (
        SELECT 1
        FROM public.notification_jobs j
        JOIN public.digital_gifts g ON g.id = j.digital_gift_id
        JOIN public.notification_consents c
          ON c.related_gift_id = g.id
         AND c.channel = j.channel
         AND c.purpose = j.purpose
         AND c.consent_status = 'granted'
         AND c.withdrawn_at IS NULL
         AND (c.expires_at IS NULL OR c.expires_at > pg_catalog.clock_timestamp())
         AND c.contact_value = j.recipient_contact
        WHERE j.id = p_job_id
          AND j.claim_token = p_claim_token
          AND j.status = 'processing'
          AND j.category = 'gift_received'
          AND j.purpose = 'transactional'
          AND j.expires_at > pg_catalog.clock_timestamp()
          AND g.status IN ('activated', 'delivered', 'scheduled', 'opened', 'partially_redeemed')
          AND (
              (j.channel = 'email' AND j.contact_type = 'email' AND g.recipient_email = j.recipient_contact)
              OR (j.channel = 'whatsapp' AND j.contact_type = 'whatsapp' AND g.recipient_whatsapp_phone = j.recipient_contact)
              OR (j.channel = 'sms' AND j.contact_type = 'phone' AND g.recipient_sms_phone = j.recipient_contact)
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.notification_contact_suppressions s
              WHERE s.contact_hash = private.notification_contact_hash(j.recipient_contact)
                AND s.channel = j.channel
                AND s.purpose = j.purpose
          )
          AND EXISTS (
              SELECT 1
              FROM public.notification_provider_configs pc
              JOIN public.notification_providers p ON p.id = pc.provider_id
              WHERE pc.country_code = COALESCE(j.country_code, 'NG')
                AND pc.channel = j.channel
                AND pc.environment = 'production'
                AND pc.is_active = TRUE
                AND pc.is_primary = TRUE
                AND p.is_active = TRUE
                AND p.is_test_mode = FALSE
                AND (
                    (p.provider_code = 'termii'
                        AND j.channel = 'sms'
                        AND pc.secret_reference = 'TERMII_API_KEY'
                        AND pc.sender_identifier = 'TERMII_SENDER_ID'
                        AND pc.configuration->>'from_secret_name' = 'TERMII_FROM'
                        AND pc.configuration->>'api_base_url' = 'https://api.ng.termii.com')
                    OR (p.provider_code = 'resend'
                        AND j.channel = 'email'
                        AND pc.secret_reference = 'RESEND_API_KEY'
                        AND pc.sender_identifier = 'RESEND_FROM_EMAIL')
                    OR (p.provider_code = 'meta_whatsapp'
                        AND j.channel = 'whatsapp'
                        AND pc.secret_reference = 'META_WHATSAPP_ACCESS_TOKEN'
                        AND pc.sender_identifier = 'META_WHATSAPP_PHONE_NUMBER_ID'
                        AND pc.configuration->>'graph_api_version_secret_name' = 'META_GRAPH_API_VERSION'
                        AND pc.configuration->>'template_approved' = 'true'
                        AND pc.configuration->>'approved_template_name' ~ '^[a-z0-9_]{2,128}
          )
    );
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;

                        AND pc.configuration->>'template_language_code' ~ '^[a-z]{2,3}(_[A-Z]{2})?
          )
    );
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;
)
                )
          )
    );
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;

                        AND pc.configuration->>'template_language_code' ~ '^[a-z]{2,3}(_[A-Z]{2})?
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;

                        AND pc.configuration->>'template_language_code' ~ '^[a-z]{2,3}(_[A-Z]{2})?
                AND j.channel IN ('email', 'sms', 'whatsapp')
          )
          AND g.status IN ('activated', 'delivered', 'scheduled', 'opened', 'partially_redeemed')
          AND (
              (j.channel = 'email' AND j.contact_type = 'email' AND g.recipient_email = j.recipient_contact)
              OR (j.channel = 'whatsapp' AND j.contact_type = 'whatsapp' AND g.recipient_whatsapp_phone = j.recipient_contact)
              OR (j.channel = 'sms' AND j.contact_type = 'phone' AND g.recipient_sms_phone = j.recipient_contact)
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.notification_contact_suppressions s
              WHERE s.contact_hash = private.notification_contact_hash(j.recipient_contact)
                AND s.channel = j.channel
                AND s.purpose = j.purpose
          )
        ORDER BY j.priority ASC, COALESCE(j.next_attempt_at, j.scheduled_at, j.created_at), j.created_at
        FOR UPDATE OF j SKIP LOCKED
        LIMIT v_limit
    )
    UPDATE public.notification_jobs j
    SET status = 'processing',
        attempt_count = j.attempt_count + 1,
        claim_token = gen_random_uuid(),
        claimed_at = pg_catalog.clock_timestamp(),
        lease_expires_at = pg_catalog.clock_timestamp() + INTERVAL '2 minutes',
        updated_at = pg_catalog.clock_timestamp()
    FROM candidates c
    WHERE j.id = c.id
    RETURNING j.*;
END;
$function$;

CREATE OR REPLACE FUNCTION public.validate_gift_recipient_notification_claim(
    p_job_id UUID,
    p_claim_token UUID
)
RETURNS BOOLEAN
LANGUAGE SQL
SECURITY DEFINER
SET search_path = ''
AS $function$
    SELECT EXISTS (
        SELECT 1
        FROM public.notification_jobs j
        JOIN public.digital_gifts g ON g.id = j.digital_gift_id
        JOIN public.notification_consents c
          ON c.related_gift_id = g.id
         AND c.channel = j.channel
         AND c.purpose = j.purpose
         AND c.consent_status = 'granted'
         AND c.withdrawn_at IS NULL
         AND (c.expires_at IS NULL OR c.expires_at > pg_catalog.clock_timestamp())
         AND c.contact_value = j.recipient_contact
        WHERE j.id = p_job_id
          AND j.claim_token = p_claim_token
          AND j.status = 'processing'
          AND j.category = 'gift_received'
          AND j.purpose = 'transactional'
          AND j.expires_at > pg_catalog.clock_timestamp()
          AND g.status IN ('activated', 'delivered', 'scheduled', 'opened', 'partially_redeemed')
          AND (
              (j.channel = 'email' AND j.contact_type = 'email' AND g.recipient_email = j.recipient_contact)
              OR (j.channel = 'whatsapp' AND j.contact_type = 'whatsapp' AND g.recipient_whatsapp_phone = j.recipient_contact)
              OR (j.channel = 'sms' AND j.contact_type = 'phone' AND g.recipient_sms_phone = j.recipient_contact)
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.notification_contact_suppressions s
              WHERE s.contact_hash = private.notification_contact_hash(j.recipient_contact)
                AND s.channel = j.channel
                AND s.purpose = j.purpose
          )
          AND EXISTS (
              SELECT 1
              FROM public.notification_provider_configs pc
              JOIN public.notification_providers p ON p.id = pc.provider_id
              WHERE pc.country_code = COALESCE(j.country_code, 'NG')
                AND pc.channel = j.channel
                AND pc.environment = 'production'
                AND pc.is_active = TRUE
                AND pc.is_primary = TRUE
                AND p.is_active = TRUE
                AND p.is_test_mode = FALSE
          )
    );
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;
)
                )
                AND j.channel IN ('email', 'sms', 'whatsapp')
          )
          AND g.status IN ('activated', 'delivered', 'scheduled', 'opened', 'partially_redeemed')
          AND (
              (j.channel = 'email' AND j.contact_type = 'email' AND g.recipient_email = j.recipient_contact)
              OR (j.channel = 'whatsapp' AND j.contact_type = 'whatsapp' AND g.recipient_whatsapp_phone = j.recipient_contact)
              OR (j.channel = 'sms' AND j.contact_type = 'phone' AND g.recipient_sms_phone = j.recipient_contact)
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.notification_contact_suppressions s
              WHERE s.contact_hash = private.notification_contact_hash(j.recipient_contact)
                AND s.channel = j.channel
                AND s.purpose = j.purpose
          )
        ORDER BY j.priority ASC, COALESCE(j.next_attempt_at, j.scheduled_at, j.created_at), j.created_at
        FOR UPDATE OF j SKIP LOCKED
        LIMIT v_limit
    )
    UPDATE public.notification_jobs j
    SET status = 'processing',
        attempt_count = j.attempt_count + 1,
        claim_token = gen_random_uuid(),
        claimed_at = pg_catalog.clock_timestamp(),
        lease_expires_at = pg_catalog.clock_timestamp() + INTERVAL '2 minutes',
        updated_at = pg_catalog.clock_timestamp()
    FROM candidates c
    WHERE j.id = c.id
    RETURNING j.*;
END;
$function$;

CREATE OR REPLACE FUNCTION public.validate_gift_recipient_notification_claim(
    p_job_id UUID,
    p_claim_token UUID
)
RETURNS BOOLEAN
LANGUAGE SQL
SECURITY DEFINER
SET search_path = ''
AS $function$
    SELECT EXISTS (
        SELECT 1
        FROM public.notification_jobs j
        JOIN public.digital_gifts g ON g.id = j.digital_gift_id
        JOIN public.notification_consents c
          ON c.related_gift_id = g.id
         AND c.channel = j.channel
         AND c.purpose = j.purpose
         AND c.consent_status = 'granted'
         AND c.withdrawn_at IS NULL
         AND (c.expires_at IS NULL OR c.expires_at > pg_catalog.clock_timestamp())
         AND c.contact_value = j.recipient_contact
        WHERE j.id = p_job_id
          AND j.claim_token = p_claim_token
          AND j.status = 'processing'
          AND j.category = 'gift_received'
          AND j.purpose = 'transactional'
          AND j.expires_at > pg_catalog.clock_timestamp()
          AND g.status IN ('activated', 'delivered', 'scheduled', 'opened', 'partially_redeemed')
          AND (
              (j.channel = 'email' AND j.contact_type = 'email' AND g.recipient_email = j.recipient_contact)
              OR (j.channel = 'whatsapp' AND j.contact_type = 'whatsapp' AND g.recipient_whatsapp_phone = j.recipient_contact)
              OR (j.channel = 'sms' AND j.contact_type = 'phone' AND g.recipient_sms_phone = j.recipient_contact)
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.notification_contact_suppressions s
              WHERE s.contact_hash = private.notification_contact_hash(j.recipient_contact)
                AND s.channel = j.channel
                AND s.purpose = j.purpose
          )
          AND EXISTS (
              SELECT 1
              FROM public.notification_provider_configs pc
              JOIN public.notification_providers p ON p.id = pc.provider_id
              WHERE pc.country_code = COALESCE(j.country_code, 'NG')
                AND pc.channel = j.channel
                AND pc.environment = 'production'
                AND pc.is_active = TRUE
                AND pc.is_primary = TRUE
                AND p.is_active = TRUE
                AND p.is_test_mode = FALSE
                AND (
                    (p.provider_code = 'termii'
                        AND j.channel = 'sms'
                        AND pc.secret_reference = 'TERMII_API_KEY'
                        AND pc.sender_identifier = 'TERMII_SENDER_ID'
                        AND pc.configuration->>'from_secret_name' = 'TERMII_FROM'
                        AND pc.configuration->>'api_base_url' = 'https://api.ng.termii.com')
                    OR (p.provider_code = 'resend'
                        AND j.channel = 'email'
                        AND pc.secret_reference = 'RESEND_API_KEY'
                        AND pc.sender_identifier = 'RESEND_FROM_EMAIL')
                    OR (p.provider_code = 'meta_whatsapp'
                        AND j.channel = 'whatsapp'
                        AND pc.secret_reference = 'META_WHATSAPP_ACCESS_TOKEN'
                        AND pc.sender_identifier = 'META_WHATSAPP_PHONE_NUMBER_ID'
                        AND pc.configuration->>'graph_api_version_secret_name' = 'META_GRAPH_API_VERSION'
                        AND pc.configuration->>'template_approved' = 'true'
                        AND pc.configuration->>'approved_template_name' ~ '^[a-z0-9_]{2,128}
          )
    );
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;

                        AND pc.configuration->>'template_language_code' ~ '^[a-z]{2,3}(_[A-Z]{2})?
          )
    );
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;
)
                )
          )
    );
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;
)
                )
          )
    );
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;

                        AND pc.configuration->>'template_language_code' ~ '^[a-z]{2,3}(_[A-Z]{2})?
                AND j.channel IN ('email', 'sms', 'whatsapp')
          )
          AND g.status IN ('activated', 'delivered', 'scheduled', 'opened', 'partially_redeemed')
          AND (
              (j.channel = 'email' AND j.contact_type = 'email' AND g.recipient_email = j.recipient_contact)
              OR (j.channel = 'whatsapp' AND j.contact_type = 'whatsapp' AND g.recipient_whatsapp_phone = j.recipient_contact)
              OR (j.channel = 'sms' AND j.contact_type = 'phone' AND g.recipient_sms_phone = j.recipient_contact)
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.notification_contact_suppressions s
              WHERE s.contact_hash = private.notification_contact_hash(j.recipient_contact)
                AND s.channel = j.channel
                AND s.purpose = j.purpose
          )
        ORDER BY j.priority ASC, COALESCE(j.next_attempt_at, j.scheduled_at, j.created_at), j.created_at
        FOR UPDATE OF j SKIP LOCKED
        LIMIT v_limit
    )
    UPDATE public.notification_jobs j
    SET status = 'processing',
        attempt_count = j.attempt_count + 1,
        claim_token = gen_random_uuid(),
        claimed_at = pg_catalog.clock_timestamp(),
        lease_expires_at = pg_catalog.clock_timestamp() + INTERVAL '2 minutes',
        updated_at = pg_catalog.clock_timestamp()
    FROM candidates c
    WHERE j.id = c.id
    RETURNING j.*;
END;
$function$;

CREATE OR REPLACE FUNCTION public.validate_gift_recipient_notification_claim(
    p_job_id UUID,
    p_claim_token UUID
)
RETURNS BOOLEAN
LANGUAGE SQL
SECURITY DEFINER
SET search_path = ''
AS $function$
    SELECT EXISTS (
        SELECT 1
        FROM public.notification_jobs j
        JOIN public.digital_gifts g ON g.id = j.digital_gift_id
        JOIN public.notification_consents c
          ON c.related_gift_id = g.id
         AND c.channel = j.channel
         AND c.purpose = j.purpose
         AND c.consent_status = 'granted'
         AND c.withdrawn_at IS NULL
         AND (c.expires_at IS NULL OR c.expires_at > pg_catalog.clock_timestamp())
         AND c.contact_value = j.recipient_contact
        WHERE j.id = p_job_id
          AND j.claim_token = p_claim_token
          AND j.status = 'processing'
          AND j.category = 'gift_received'
          AND j.purpose = 'transactional'
          AND j.expires_at > pg_catalog.clock_timestamp()
          AND g.status IN ('activated', 'delivered', 'scheduled', 'opened', 'partially_redeemed')
          AND (
              (j.channel = 'email' AND j.contact_type = 'email' AND g.recipient_email = j.recipient_contact)
              OR (j.channel = 'whatsapp' AND j.contact_type = 'whatsapp' AND g.recipient_whatsapp_phone = j.recipient_contact)
              OR (j.channel = 'sms' AND j.contact_type = 'phone' AND g.recipient_sms_phone = j.recipient_contact)
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.notification_contact_suppressions s
              WHERE s.contact_hash = private.notification_contact_hash(j.recipient_contact)
                AND s.channel = j.channel
                AND s.purpose = j.purpose
          )
          AND EXISTS (
              SELECT 1
              FROM public.notification_provider_configs pc
              JOIN public.notification_providers p ON p.id = pc.provider_id
              WHERE pc.country_code = COALESCE(j.country_code, 'NG')
                AND pc.channel = j.channel
                AND pc.environment = 'production'
                AND pc.is_active = TRUE
                AND pc.is_primary = TRUE
                AND p.is_active = TRUE
                AND p.is_test_mode = FALSE
          )
    );
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;
)
                )
                AND j.channel IN ('email', 'sms', 'whatsapp')
          )
          AND g.status IN ('activated', 'delivered', 'scheduled', 'opened', 'partially_redeemed')
          AND (
              (j.channel = 'email' AND j.contact_type = 'email' AND g.recipient_email = j.recipient_contact)
              OR (j.channel = 'whatsapp' AND j.contact_type = 'whatsapp' AND g.recipient_whatsapp_phone = j.recipient_contact)
              OR (j.channel = 'sms' AND j.contact_type = 'phone' AND g.recipient_sms_phone = j.recipient_contact)
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.notification_contact_suppressions s
              WHERE s.contact_hash = private.notification_contact_hash(j.recipient_contact)
                AND s.channel = j.channel
                AND s.purpose = j.purpose
          )
        ORDER BY j.priority ASC, COALESCE(j.next_attempt_at, j.scheduled_at, j.created_at), j.created_at
        FOR UPDATE OF j SKIP LOCKED
        LIMIT v_limit
    )
    UPDATE public.notification_jobs j
    SET status = 'processing',
        attempt_count = j.attempt_count + 1,
        claim_token = gen_random_uuid(),
        claimed_at = pg_catalog.clock_timestamp(),
        lease_expires_at = pg_catalog.clock_timestamp() + INTERVAL '2 minutes',
        updated_at = pg_catalog.clock_timestamp()
    FROM candidates c
    WHERE j.id = c.id
    RETURNING j.*;
END;
$function$;

CREATE OR REPLACE FUNCTION public.validate_gift_recipient_notification_claim(
    p_job_id UUID,
    p_claim_token UUID
)
RETURNS BOOLEAN
LANGUAGE SQL
SECURITY DEFINER
SET search_path = ''
AS $function$
    SELECT EXISTS (
        SELECT 1
        FROM public.notification_jobs j
        JOIN public.digital_gifts g ON g.id = j.digital_gift_id
        JOIN public.notification_consents c
          ON c.related_gift_id = g.id
         AND c.channel = j.channel
         AND c.purpose = j.purpose
         AND c.consent_status = 'granted'
         AND c.withdrawn_at IS NULL
         AND (c.expires_at IS NULL OR c.expires_at > pg_catalog.clock_timestamp())
         AND c.contact_value = j.recipient_contact
        WHERE j.id = p_job_id
          AND j.claim_token = p_claim_token
          AND j.status = 'processing'
          AND j.category = 'gift_received'
          AND j.purpose = 'transactional'
          AND j.expires_at > pg_catalog.clock_timestamp()
          AND g.status IN ('activated', 'delivered', 'scheduled', 'opened', 'partially_redeemed')
          AND (
              (j.channel = 'email' AND j.contact_type = 'email' AND g.recipient_email = j.recipient_contact)
              OR (j.channel = 'whatsapp' AND j.contact_type = 'whatsapp' AND g.recipient_whatsapp_phone = j.recipient_contact)
              OR (j.channel = 'sms' AND j.contact_type = 'phone' AND g.recipient_sms_phone = j.recipient_contact)
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.notification_contact_suppressions s
              WHERE s.contact_hash = private.notification_contact_hash(j.recipient_contact)
                AND s.channel = j.channel
                AND s.purpose = j.purpose
          )
          AND EXISTS (
              SELECT 1
              FROM public.notification_provider_configs pc
              JOIN public.notification_providers p ON p.id = pc.provider_id
              WHERE pc.country_code = COALESCE(j.country_code, 'NG')
                AND pc.channel = j.channel
                AND pc.environment = 'production'
                AND pc.is_active = TRUE
                AND pc.is_primary = TRUE
                AND p.is_active = TRUE
                AND p.is_test_mode = FALSE
                AND (
                    (p.provider_code = 'termii'
                        AND j.channel = 'sms'
                        AND pc.secret_reference = 'TERMII_API_KEY'
                        AND pc.sender_identifier = 'TERMII_SENDER_ID'
                        AND pc.configuration->>'from_secret_name' = 'TERMII_FROM'
                        AND pc.configuration->>'api_base_url' = 'https://api.ng.termii.com')
                    OR (p.provider_code = 'resend'
                        AND j.channel = 'email'
                        AND pc.secret_reference = 'RESEND_API_KEY'
                        AND pc.sender_identifier = 'RESEND_FROM_EMAIL')
                    OR (p.provider_code = 'meta_whatsapp'
                        AND j.channel = 'whatsapp'
                        AND pc.secret_reference = 'META_WHATSAPP_ACCESS_TOKEN'
                        AND pc.sender_identifier = 'META_WHATSAPP_PHONE_NUMBER_ID'
                        AND pc.configuration->>'graph_api_version_secret_name' = 'META_GRAPH_API_VERSION'
                        AND pc.configuration->>'template_approved' = 'true'
                        AND pc.configuration->>'approved_template_name' ~ '^[a-z0-9_]{2,128}
          )
    );
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;

                        AND pc.configuration->>'template_language_code' ~ '^[a-z]{2,3}(_[A-Z]{2})?
          )
    );
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;
)
                )
          )
    );
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;

                 AND j.channel IN ('email', 'sms', 'whatsapp')
          )
          AND g.status IN ('activated', 'delivered', 'scheduled', 'opened', 'partially_redeemed')
          AND (
              (j.channel = 'email' AND j.contact_type = 'email' AND g.recipient_email = j.recipient_contact)
              OR (j.channel = 'whatsapp' AND j.contact_type = 'whatsapp' AND g.recipient_whatsapp_phone = j.recipient_contact)
              OR (j.channel = 'sms' AND j.contact_type = 'phone' AND g.recipient_sms_phone = j.recipient_contact)
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.notification_contact_suppressions s
              WHERE s.contact_hash = private.notification_contact_hash(j.recipient_contact)
                AND s.channel = j.channel
                AND s.purpose = j.purpose
          )
        ORDER BY j.priority ASC, COALESCE(j.next_attempt_at, j.scheduled_at, j.created_at), j.created_at
        FOR UPDATE OF j SKIP LOCKED
        LIMIT v_limit
    )
    UPDATE public.notification_jobs j
    SET status = 'processing',
        attempt_count = j.attempt_count + 1,
        claim_token = gen_random_uuid(),
        claimed_at = pg_catalog.clock_timestamp(),
        lease_expires_at = pg_catalog.clock_timestamp() + INTERVAL '2 minutes',
        updated_at = pg_catalog.clock_timestamp()
    FROM candidates c
    WHERE j.id = c.id
    RETURNING j.*;
END;
$function$;

CREATE OR REPLACE FUNCTION public.validate_gift_recipient_notification_claim(
    p_job_id UUID,
    p_claim_token UUID
)
RETURNS BOOLEAN
LANGUAGE SQL
SECURITY DEFINER
SET search_path = ''
AS $function$
    SELECT EXISTS (
        SELECT 1
        FROM public.notification_jobs j
        JOIN public.digital_gifts g ON g.id = j.digital_gift_id
        JOIN public.notification_consents c
          ON c.related_gift_id = g.id
         AND c.channel = j.channel
         AND c.purpose = j.purpose
         AND c.consent_status = 'granted'
         AND c.withdrawn_at IS NULL
         AND (c.expires_at IS NULL OR c.expires_at > pg_catalog.clock_timestamp())
         AND c.contact_value = j.recipient_contact
        WHERE j.id = p_job_id
          AND j.claim_token = p_claim_token
          AND j.status = 'processing'
          AND j.category = 'gift_received'
          AND j.purpose = 'transactional'
          AND j.expires_at > pg_catalog.clock_timestamp()
          AND g.status IN ('activated', 'delivered', 'scheduled', 'opened', 'partially_redeemed')
          AND (
              (j.channel = 'email' AND j.contact_type = 'email' AND g.recipient_email = j.recipient_contact)
              OR (j.channel = 'whatsapp' AND j.contact_type = 'whatsapp' AND g.recipient_whatsapp_phone = j.recipient_contact)
              OR (j.channel = 'sms' AND j.contact_type = 'phone' AND g.recipient_sms_phone = j.recipient_contact)
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.notification_contact_suppressions s
              WHERE s.contact_hash = private.notification_contact_hash(j.recipient_contact)
                AND s.channel = j.channel
                AND s.purpose = j.purpose
          )
          AND EXISTS (
              SELECT 1
              FROM public.notification_provider_configs pc
              JOIN public.notification_providers p ON p.id = pc.provider_id
              WHERE pc.country_code = COALESCE(j.country_code, 'NG')
                AND pc.channel = j.channel
                AND pc.environment = 'production'
                AND pc.is_active = TRUE
                AND pc.is_primary = TRUE
                AND p.is_active = TRUE
                AND p.is_test_mode = FALSE
                AND (
                    (p.provider_code = 'termii'
                        AND j.channel = 'sms'
                        AND pc.secret_reference = 'TERMII_API_KEY'
                        AND pc.sender_identifier = 'TERMII_SENDER_ID'
                        AND pc.configuration->>'from_secret_name' = 'TERMII_FROM'
                        AND pc.configuration->>'api_base_url' = 'https://api.ng.termii.com')
                    OR (p.provider_code = 'resend'
                        AND j.channel = 'email'
                        AND pc.secret_reference = 'RESEND_API_KEY'
                        AND pc.sender_identifier = 'RESEND_FROM_EMAIL')
                    OR (p.provider_code = 'meta_whatsapp'
                        AND j.channel = 'whatsapp'
                        AND pc.secret_reference = 'META_WHATSAPP_ACCESS_TOKEN'
                        AND pc.sender_identifier = 'META_WHATSAPP_PHONE_NUMBER_ID'
                        AND pc.configuration->>'graph_api_version_secret_name' = 'META_GRAPH_API_VERSION'
                        AND pc.configuration->>'template_approved' = 'true'
                        AND pc.configuration->>'approved_template_name' ~ '^[a-z0-9_]{2,128}
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;

                        AND pc.configuration->>'template_language_code' ~ '^[a-z]{2,3}(_[A-Z]{2})?
                AND j.channel IN ('email', 'sms', 'whatsapp')
          )
          AND g.status IN ('activated', 'delivered', 'scheduled', 'opened', 'partially_redeemed')
          AND (
              (j.channel = 'email' AND j.contact_type = 'email' AND g.recipient_email = j.recipient_contact)
              OR (j.channel = 'whatsapp' AND j.contact_type = 'whatsapp' AND g.recipient_whatsapp_phone = j.recipient_contact)
              OR (j.channel = 'sms' AND j.contact_type = 'phone' AND g.recipient_sms_phone = j.recipient_contact)
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.notification_contact_suppressions s
              WHERE s.contact_hash = private.notification_contact_hash(j.recipient_contact)
                AND s.channel = j.channel
                AND s.purpose = j.purpose
          )
        ORDER BY j.priority ASC, COALESCE(j.next_attempt_at, j.scheduled_at, j.created_at), j.created_at
        FOR UPDATE OF j SKIP LOCKED
        LIMIT v_limit
    )
    UPDATE public.notification_jobs j
    SET status = 'processing',
        attempt_count = j.attempt_count + 1,
        claim_token = gen_random_uuid(),
        claimed_at = pg_catalog.clock_timestamp(),
        lease_expires_at = pg_catalog.clock_timestamp() + INTERVAL '2 minutes',
        updated_at = pg_catalog.clock_timestamp()
    FROM candidates c
    WHERE j.id = c.id
    RETURNING j.*;
END;
$function$;

CREATE OR REPLACE FUNCTION public.validate_gift_recipient_notification_claim(
    p_job_id UUID,
    p_claim_token UUID
)
RETURNS BOOLEAN
LANGUAGE SQL
SECURITY DEFINER
SET search_path = ''
AS $function$
    SELECT EXISTS (
        SELECT 1
        FROM public.notification_jobs j
        JOIN public.digital_gifts g ON g.id = j.digital_gift_id
        JOIN public.notification_consents c
          ON c.related_gift_id = g.id
         AND c.channel = j.channel
         AND c.purpose = j.purpose
         AND c.consent_status = 'granted'
         AND c.withdrawn_at IS NULL
         AND (c.expires_at IS NULL OR c.expires_at > pg_catalog.clock_timestamp())
         AND c.contact_value = j.recipient_contact
        WHERE j.id = p_job_id
          AND j.claim_token = p_claim_token
          AND j.status = 'processing'
          AND j.category = 'gift_received'
          AND j.purpose = 'transactional'
          AND j.expires_at > pg_catalog.clock_timestamp()
          AND g.status IN ('activated', 'delivered', 'scheduled', 'opened', 'partially_redeemed')
          AND (
              (j.channel = 'email' AND j.contact_type = 'email' AND g.recipient_email = j.recipient_contact)
              OR (j.channel = 'whatsapp' AND j.contact_type = 'whatsapp' AND g.recipient_whatsapp_phone = j.recipient_contact)
              OR (j.channel = 'sms' AND j.contact_type = 'phone' AND g.recipient_sms_phone = j.recipient_contact)
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.notification_contact_suppressions s
              WHERE s.contact_hash = private.notification_contact_hash(j.recipient_contact)
                AND s.channel = j.channel
                AND s.purpose = j.purpose
          )
          AND EXISTS (
              SELECT 1
              FROM public.notification_provider_configs pc
              JOIN public.notification_providers p ON p.id = pc.provider_id
              WHERE pc.country_code = COALESCE(j.country_code, 'NG')
                AND pc.channel = j.channel
                AND pc.environment = 'production'
                AND pc.is_active = TRUE
                AND pc.is_primary = TRUE
                AND p.is_active = TRUE
                AND p.is_test_mode = FALSE
          )
    );
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;
)
                )
                AND j.channel IN ('email', 'sms', 'whatsapp')
          )
          AND g.status IN ('activated', 'delivered', 'scheduled', 'opened', 'partially_redeemed')
          AND (
              (j.channel = 'email' AND j.contact_type = 'email' AND g.recipient_email = j.recipient_contact)
              OR (j.channel = 'whatsapp' AND j.contact_type = 'whatsapp' AND g.recipient_whatsapp_phone = j.recipient_contact)
              OR (j.channel = 'sms' AND j.contact_type = 'phone' AND g.recipient_sms_phone = j.recipient_contact)
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.notification_contact_suppressions s
              WHERE s.contact_hash = private.notification_contact_hash(j.recipient_contact)
                AND s.channel = j.channel
                AND s.purpose = j.purpose
          )
        ORDER BY j.priority ASC, COALESCE(j.next_attempt_at, j.scheduled_at, j.created_at), j.created_at
        FOR UPDATE OF j SKIP LOCKED
        LIMIT v_limit
    )
    UPDATE public.notification_jobs j
    SET status = 'processing',
        attempt_count = j.attempt_count + 1,
        claim_token = gen_random_uuid(),
        claimed_at = pg_catalog.clock_timestamp(),
        lease_expires_at = pg_catalog.clock_timestamp() + INTERVAL '2 minutes',
        updated_at = pg_catalog.clock_timestamp()
    FROM candidates c
    WHERE j.id = c.id
    RETURNING j.*;
END;
$function$;

CREATE OR REPLACE FUNCTION public.validate_gift_recipient_notification_claim(
    p_job_id UUID,
    p_claim_token UUID
)
RETURNS BOOLEAN
LANGUAGE SQL
SECURITY DEFINER
SET search_path = ''
AS $function$
    SELECT EXISTS (
        SELECT 1
        FROM public.notification_jobs j
        JOIN public.digital_gifts g ON g.id = j.digital_gift_id
        JOIN public.notification_consents c
          ON c.related_gift_id = g.id
         AND c.channel = j.channel
         AND c.purpose = j.purpose
         AND c.consent_status = 'granted'
         AND c.withdrawn_at IS NULL
         AND (c.expires_at IS NULL OR c.expires_at > pg_catalog.clock_timestamp())
         AND c.contact_value = j.recipient_contact
        WHERE j.id = p_job_id
          AND j.claim_token = p_claim_token
          AND j.status = 'processing'
          AND j.category = 'gift_received'
          AND j.purpose = 'transactional'
          AND j.expires_at > pg_catalog.clock_timestamp()
          AND g.status IN ('activated', 'delivered', 'scheduled', 'opened', 'partially_redeemed')
          AND (
              (j.channel = 'email' AND j.contact_type = 'email' AND g.recipient_email = j.recipient_contact)
              OR (j.channel = 'whatsapp' AND j.contact_type = 'whatsapp' AND g.recipient_whatsapp_phone = j.recipient_contact)
              OR (j.channel = 'sms' AND j.contact_type = 'phone' AND g.recipient_sms_phone = j.recipient_contact)
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.notification_contact_suppressions s
              WHERE s.contact_hash = private.notification_contact_hash(j.recipient_contact)
                AND s.channel = j.channel
                AND s.purpose = j.purpose
          )
          AND EXISTS (
              SELECT 1
              FROM public.notification_provider_configs pc
              JOIN public.notification_providers p ON p.id = pc.provider_id
              WHERE pc.country_code = COALESCE(j.country_code, 'NG')
                AND pc.channel = j.channel
                AND pc.environment = 'production'
                AND pc.is_active = TRUE
                AND pc.is_primary = TRUE
                AND p.is_active = TRUE
                AND p.is_test_mode = FALSE
                AND (
                    (p.provider_code = 'termii'
                        AND j.channel = 'sms'
                        AND pc.secret_reference = 'TERMII_API_KEY'
                        AND pc.sender_identifier = 'TERMII_SENDER_ID'
                        AND pc.configuration->>'from_secret_name' = 'TERMII_FROM'
                        AND pc.configuration->>'api_base_url' = 'https://api.ng.termii.com')
                    OR (p.provider_code = 'resend'
                        AND j.channel = 'email'
                        AND pc.secret_reference = 'RESEND_API_KEY'
                        AND pc.sender_identifier = 'RESEND_FROM_EMAIL')
                    OR (p.provider_code = 'meta_whatsapp'
                        AND j.channel = 'whatsapp'
                        AND pc.secret_reference = 'META_WHATSAPP_ACCESS_TOKEN'
                        AND pc.sender_identifier = 'META_WHATSAPP_PHONE_NUMBER_ID'
                        AND pc.configuration->>'graph_api_version_secret_name' = 'META_GRAPH_API_VERSION'
                        AND pc.configuration->>'template_approved' = 'true'
                        AND pc.configuration->>'approved_template_name' ~ '^[a-z0-9_]{2,128}
          )
    );
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;

                        AND pc.configuration->>'template_language_code' ~ '^[a-z]{2,3}(_[A-Z]{2})?
          )
    );
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;
)
                )
          )
    );
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;

                        AND pc.configuration->>'template_language_code' ~ '^[a-z]{2,3}(_[A-Z]{2})?
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;

                        AND pc.configuration->>'template_language_code' ~ '^[a-z]{2,3}(_[A-Z]{2})?
                AND j.channel IN ('email', 'sms', 'whatsapp')
          )
          AND g.status IN ('activated', 'delivered', 'scheduled', 'opened', 'partially_redeemed')
          AND (
              (j.channel = 'email' AND j.contact_type = 'email' AND g.recipient_email = j.recipient_contact)
              OR (j.channel = 'whatsapp' AND j.contact_type = 'whatsapp' AND g.recipient_whatsapp_phone = j.recipient_contact)
              OR (j.channel = 'sms' AND j.contact_type = 'phone' AND g.recipient_sms_phone = j.recipient_contact)
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.notification_contact_suppressions s
              WHERE s.contact_hash = private.notification_contact_hash(j.recipient_contact)
                AND s.channel = j.channel
                AND s.purpose = j.purpose
          )
        ORDER BY j.priority ASC, COALESCE(j.next_attempt_at, j.scheduled_at, j.created_at), j.created_at
        FOR UPDATE OF j SKIP LOCKED
        LIMIT v_limit
    )
    UPDATE public.notification_jobs j
    SET status = 'processing',
        attempt_count = j.attempt_count + 1,
        claim_token = gen_random_uuid(),
        claimed_at = pg_catalog.clock_timestamp(),
        lease_expires_at = pg_catalog.clock_timestamp() + INTERVAL '2 minutes',
        updated_at = pg_catalog.clock_timestamp()
    FROM candidates c
    WHERE j.id = c.id
    RETURNING j.*;
END;
$function$;

CREATE OR REPLACE FUNCTION public.validate_gift_recipient_notification_claim(
    p_job_id UUID,
    p_claim_token UUID
)
RETURNS BOOLEAN
LANGUAGE SQL
SECURITY DEFINER
SET search_path = ''
AS $function$
    SELECT EXISTS (
        SELECT 1
        FROM public.notification_jobs j
        JOIN public.digital_gifts g ON g.id = j.digital_gift_id
        JOIN public.notification_consents c
          ON c.related_gift_id = g.id
         AND c.channel = j.channel
         AND c.purpose = j.purpose
         AND c.consent_status = 'granted'
         AND c.withdrawn_at IS NULL
         AND (c.expires_at IS NULL OR c.expires_at > pg_catalog.clock_timestamp())
         AND c.contact_value = j.recipient_contact
        WHERE j.id = p_job_id
          AND j.claim_token = p_claim_token
          AND j.status = 'processing'
          AND j.category = 'gift_received'
          AND j.purpose = 'transactional'
          AND j.expires_at > pg_catalog.clock_timestamp()
          AND g.status IN ('activated', 'delivered', 'scheduled', 'opened', 'partially_redeemed')
          AND (
              (j.channel = 'email' AND j.contact_type = 'email' AND g.recipient_email = j.recipient_contact)
              OR (j.channel = 'whatsapp' AND j.contact_type = 'whatsapp' AND g.recipient_whatsapp_phone = j.recipient_contact)
              OR (j.channel = 'sms' AND j.contact_type = 'phone' AND g.recipient_sms_phone = j.recipient_contact)
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.notification_contact_suppressions s
              WHERE s.contact_hash = private.notification_contact_hash(j.recipient_contact)
                AND s.channel = j.channel
                AND s.purpose = j.purpose
          )
          AND EXISTS (
              SELECT 1
              FROM public.notification_provider_configs pc
              JOIN public.notification_providers p ON p.id = pc.provider_id
              WHERE pc.country_code = COALESCE(j.country_code, 'NG')
                AND pc.channel = j.channel
                AND pc.environment = 'production'
                AND pc.is_active = TRUE
                AND pc.is_primary = TRUE
                AND p.is_active = TRUE
                AND p.is_test_mode = FALSE
          )
    );
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;
)
                )
                AND j.channel IN ('email', 'sms', 'whatsapp')
          )
          AND g.status IN ('activated', 'delivered', 'scheduled', 'opened', 'partially_redeemed')
          AND (
              (j.channel = 'email' AND j.contact_type = 'email' AND g.recipient_email = j.recipient_contact)
              OR (j.channel = 'whatsapp' AND j.contact_type = 'whatsapp' AND g.recipient_whatsapp_phone = j.recipient_contact)
              OR (j.channel = 'sms' AND j.contact_type = 'phone' AND g.recipient_sms_phone = j.recipient_contact)
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.notification_contact_suppressions s
              WHERE s.contact_hash = private.notification_contact_hash(j.recipient_contact)
                AND s.channel = j.channel
                AND s.purpose = j.purpose
          )
        ORDER BY j.priority ASC, COALESCE(j.next_attempt_at, j.scheduled_at, j.created_at), j.created_at
        FOR UPDATE OF j SKIP LOCKED
        LIMIT v_limit
    )
    UPDATE public.notification_jobs j
    SET status = 'processing',
        attempt_count = j.attempt_count + 1,
        claim_token = gen_random_uuid(),
        claimed_at = pg_catalog.clock_timestamp(),
        lease_expires_at = pg_catalog.clock_timestamp() + INTERVAL '2 minutes',
        updated_at = pg_catalog.clock_timestamp()
    FROM candidates c
    WHERE j.id = c.id
    RETURNING j.*;
END;
$function$;

CREATE OR REPLACE FUNCTION public.validate_gift_recipient_notification_claim(
    p_job_id UUID,
    p_claim_token UUID
)
RETURNS BOOLEAN
LANGUAGE SQL
SECURITY DEFINER
SET search_path = ''
AS $function$
    SELECT EXISTS (
        SELECT 1
        FROM public.notification_jobs j
        JOIN public.digital_gifts g ON g.id = j.digital_gift_id
        JOIN public.notification_consents c
          ON c.related_gift_id = g.id
         AND c.channel = j.channel
         AND c.purpose = j.purpose
         AND c.consent_status = 'granted'
         AND c.withdrawn_at IS NULL
         AND (c.expires_at IS NULL OR c.expires_at > pg_catalog.clock_timestamp())
         AND c.contact_value = j.recipient_contact
        WHERE j.id = p_job_id
          AND j.claim_token = p_claim_token
          AND j.status = 'processing'
          AND j.category = 'gift_received'
          AND j.purpose = 'transactional'
          AND j.expires_at > pg_catalog.clock_timestamp()
          AND g.status IN ('activated', 'delivered', 'scheduled', 'opened', 'partially_redeemed')
          AND (
              (j.channel = 'email' AND j.contact_type = 'email' AND g.recipient_email = j.recipient_contact)
              OR (j.channel = 'whatsapp' AND j.contact_type = 'whatsapp' AND g.recipient_whatsapp_phone = j.recipient_contact)
              OR (j.channel = 'sms' AND j.contact_type = 'phone' AND g.recipient_sms_phone = j.recipient_contact)
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.notification_contact_suppressions s
              WHERE s.contact_hash = private.notification_contact_hash(j.recipient_contact)
                AND s.channel = j.channel
                AND s.purpose = j.purpose
          )
          AND EXISTS (
              SELECT 1
              FROM public.notification_provider_configs pc
              JOIN public.notification_providers p ON p.id = pc.provider_id
              WHERE pc.country_code = COALESCE(j.country_code, 'NG')
                AND pc.channel = j.channel
                AND pc.environment = 'production'
                AND pc.is_active = TRUE
                AND pc.is_primary = TRUE
                AND p.is_active = TRUE
                AND p.is_test_mode = FALSE
                AND (
                    (p.provider_code = 'termii'
                        AND j.channel = 'sms'
                        AND pc.secret_reference = 'TERMII_API_KEY'
                        AND pc.sender_identifier = 'TERMII_SENDER_ID'
                        AND pc.configuration->>'from_secret_name' = 'TERMII_FROM'
                        AND pc.configuration->>'api_base_url' = 'https://api.ng.termii.com')
                    OR (p.provider_code = 'resend'
                        AND j.channel = 'email'
                        AND pc.secret_reference = 'RESEND_API_KEY'
                        AND pc.sender_identifier = 'RESEND_FROM_EMAIL')
                    OR (p.provider_code = 'meta_whatsapp'
                        AND j.channel = 'whatsapp'
                        AND pc.secret_reference = 'META_WHATSAPP_ACCESS_TOKEN'
                        AND pc.sender_identifier = 'META_WHATSAPP_PHONE_NUMBER_ID'
                        AND pc.configuration->>'graph_api_version_secret_name' = 'META_GRAPH_API_VERSION'
                        AND pc.configuration->>'template_approved' = 'true'
                        AND pc.configuration->>'approved_template_name' ~ '^[a-z0-9_]{2,128}
          )
    );
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;

                        AND pc.configuration->>'template_language_code' ~ '^[a-z]{2,3}(_[A-Z]{2})?
          )
    );
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;
)
                )
          )
    );
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;
)
                )
          )
    );
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;

                        AND pc.configuration->>'template_language_code' ~ '^[a-z]{2,3}(_[A-Z]{2})?
                AND j.channel IN ('email', 'sms', 'whatsapp')
          )
          AND g.status IN ('activated', 'delivered', 'scheduled', 'opened', 'partially_redeemed')
          AND (
              (j.channel = 'email' AND j.contact_type = 'email' AND g.recipient_email = j.recipient_contact)
              OR (j.channel = 'whatsapp' AND j.contact_type = 'whatsapp' AND g.recipient_whatsapp_phone = j.recipient_contact)
              OR (j.channel = 'sms' AND j.contact_type = 'phone' AND g.recipient_sms_phone = j.recipient_contact)
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.notification_contact_suppressions s
              WHERE s.contact_hash = private.notification_contact_hash(j.recipient_contact)
                AND s.channel = j.channel
                AND s.purpose = j.purpose
          )
        ORDER BY j.priority ASC, COALESCE(j.next_attempt_at, j.scheduled_at, j.created_at), j.created_at
        FOR UPDATE OF j SKIP LOCKED
        LIMIT v_limit
    )
    UPDATE public.notification_jobs j
    SET status = 'processing',
        attempt_count = j.attempt_count + 1,
        claim_token = gen_random_uuid(),
        claimed_at = pg_catalog.clock_timestamp(),
        lease_expires_at = pg_catalog.clock_timestamp() + INTERVAL '2 minutes',
        updated_at = pg_catalog.clock_timestamp()
    FROM candidates c
    WHERE j.id = c.id
    RETURNING j.*;
END;
$function$;

CREATE OR REPLACE FUNCTION public.validate_gift_recipient_notification_claim(
    p_job_id UUID,
    p_claim_token UUID
)
RETURNS BOOLEAN
LANGUAGE SQL
SECURITY DEFINER
SET search_path = ''
AS $function$
    SELECT EXISTS (
        SELECT 1
        FROM public.notification_jobs j
        JOIN public.digital_gifts g ON g.id = j.digital_gift_id
        JOIN public.notification_consents c
          ON c.related_gift_id = g.id
         AND c.channel = j.channel
         AND c.purpose = j.purpose
         AND c.consent_status = 'granted'
         AND c.withdrawn_at IS NULL
         AND (c.expires_at IS NULL OR c.expires_at > pg_catalog.clock_timestamp())
         AND c.contact_value = j.recipient_contact
        WHERE j.id = p_job_id
          AND j.claim_token = p_claim_token
          AND j.status = 'processing'
          AND j.category = 'gift_received'
          AND j.purpose = 'transactional'
          AND j.expires_at > pg_catalog.clock_timestamp()
          AND g.status IN ('activated', 'delivered', 'scheduled', 'opened', 'partially_redeemed')
          AND (
              (j.channel = 'email' AND j.contact_type = 'email' AND g.recipient_email = j.recipient_contact)
              OR (j.channel = 'whatsapp' AND j.contact_type = 'whatsapp' AND g.recipient_whatsapp_phone = j.recipient_contact)
              OR (j.channel = 'sms' AND j.contact_type = 'phone' AND g.recipient_sms_phone = j.recipient_contact)
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.notification_contact_suppressions s
              WHERE s.contact_hash = private.notification_contact_hash(j.recipient_contact)
                AND s.channel = j.channel
                AND s.purpose = j.purpose
          )
          AND EXISTS (
              SELECT 1
              FROM public.notification_provider_configs pc
              JOIN public.notification_providers p ON p.id = pc.provider_id
              WHERE pc.country_code = COALESCE(j.country_code, 'NG')
                AND pc.channel = j.channel
                AND pc.environment = 'production'
                AND pc.is_active = TRUE
                AND pc.is_primary = TRUE
                AND p.is_active = TRUE
                AND p.is_test_mode = FALSE
          )
    );
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;
)
                )
                AND j.channel IN ('email', 'sms', 'whatsapp')
          )
          AND g.status IN ('activated', 'delivered', 'scheduled', 'opened', 'partially_redeemed')
          AND (
              (j.channel = 'email' AND j.contact_type = 'email' AND g.recipient_email = j.recipient_contact)
              OR (j.channel = 'whatsapp' AND j.contact_type = 'whatsapp' AND g.recipient_whatsapp_phone = j.recipient_contact)
              OR (j.channel = 'sms' AND j.contact_type = 'phone' AND g.recipient_sms_phone = j.recipient_contact)
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.notification_contact_suppressions s
              WHERE s.contact_hash = private.notification_contact_hash(j.recipient_contact)
                AND s.channel = j.channel
                AND s.purpose = j.purpose
          )
        ORDER BY j.priority ASC, COALESCE(j.next_attempt_at, j.scheduled_at, j.created_at), j.created_at
        FOR UPDATE OF j SKIP LOCKED
        LIMIT v_limit
    )
    UPDATE public.notification_jobs j
    SET status = 'processing',
        attempt_count = j.attempt_count + 1,
        claim_token = gen_random_uuid(),
        claimed_at = pg_catalog.clock_timestamp(),
        lease_expires_at = pg_catalog.clock_timestamp() + INTERVAL '2 minutes',
        updated_at = pg_catalog.clock_timestamp()
    FROM candidates c
    WHERE j.id = c.id
    RETURNING j.*;
END;
$function$;

CREATE OR REPLACE FUNCTION public.validate_gift_recipient_notification_claim(
    p_job_id UUID,
    p_claim_token UUID
)
RETURNS BOOLEAN
LANGUAGE SQL
SECURITY DEFINER
SET search_path = ''
AS $function$
    SELECT EXISTS (
        SELECT 1
        FROM public.notification_jobs j
        JOIN public.digital_gifts g ON g.id = j.digital_gift_id
        JOIN public.notification_consents c
          ON c.related_gift_id = g.id
         AND c.channel = j.channel
         AND c.purpose = j.purpose
         AND c.consent_status = 'granted'
         AND c.withdrawn_at IS NULL
         AND (c.expires_at IS NULL OR c.expires_at > pg_catalog.clock_timestamp())
         AND c.contact_value = j.recipient_contact
        WHERE j.id = p_job_id
          AND j.claim_token = p_claim_token
          AND j.status = 'processing'
          AND j.category = 'gift_received'
          AND j.purpose = 'transactional'
          AND j.expires_at > pg_catalog.clock_timestamp()
          AND g.status IN ('activated', 'delivered', 'scheduled', 'opened', 'partially_redeemed')
          AND (
              (j.channel = 'email' AND j.contact_type = 'email' AND g.recipient_email = j.recipient_contact)
              OR (j.channel = 'whatsapp' AND j.contact_type = 'whatsapp' AND g.recipient_whatsapp_phone = j.recipient_contact)
              OR (j.channel = 'sms' AND j.contact_type = 'phone' AND g.recipient_sms_phone = j.recipient_contact)
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.notification_contact_suppressions s
              WHERE s.contact_hash = private.notification_contact_hash(j.recipient_contact)
                AND s.channel = j.channel
                AND s.purpose = j.purpose
          )
          AND EXISTS (
              SELECT 1
              FROM public.notification_provider_configs pc
              JOIN public.notification_providers p ON p.id = pc.provider_id
              WHERE pc.country_code = COALESCE(j.country_code, 'NG')
                AND pc.channel = j.channel
                AND pc.environment = 'production'
                AND pc.is_active = TRUE
                AND pc.is_primary = TRUE
                AND p.is_active = TRUE
                AND p.is_test_mode = FALSE
                AND (
                    (p.provider_code = 'termii'
                        AND j.channel = 'sms'
                        AND pc.secret_reference = 'TERMII_API_KEY'
                        AND pc.sender_identifier = 'TERMII_SENDER_ID'
                        AND pc.configuration->>'from_secret_name' = 'TERMII_FROM'
                        AND pc.configuration->>'api_base_url' = 'https://api.ng.termii.com')
                    OR (p.provider_code = 'resend'
                        AND j.channel = 'email'
                        AND pc.secret_reference = 'RESEND_API_KEY'
                        AND pc.sender_identifier = 'RESEND_FROM_EMAIL')
                    OR (p.provider_code = 'meta_whatsapp'
                        AND j.channel = 'whatsapp'
                        AND pc.secret_reference = 'META_WHATSAPP_ACCESS_TOKEN'
                        AND pc.sender_identifier = 'META_WHATSAPP_PHONE_NUMBER_ID'
                        AND pc.configuration->>'graph_api_version_secret_name' = 'META_GRAPH_API_VERSION'
                        AND pc.configuration->>'template_approved' = 'true'
                        AND pc.configuration->>'approved_template_name' ~ '^[a-z0-9_]{2,128}
          )
    );
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;

                        AND pc.configuration->>'template_language_code' ~ '^[a-z]{2,3}(_[A-Z]{2})?
          )
    );
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;
)
                )
          )
    );
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;

                AND j.channel IN ('email', 'sms', 'whatsapp')
          )
          AND g.status IN ('activated', 'delivered', 'scheduled', 'opened', 'partially_redeemed')
          AND (
              (j.channel = 'email' AND j.contact_type = 'email' AND g.recipient_email = j.recipient_contact)
              OR (j.channel = 'whatsapp' AND j.contact_type = 'whatsapp' AND g.recipient_whatsapp_phone = j.recipient_contact)
              OR (j.channel = 'sms' AND j.contact_type = 'phone' AND g.recipient_sms_phone = j.recipient_contact)
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.notification_contact_suppressions s
              WHERE s.contact_hash = private.notification_contact_hash(j.recipient_contact)
                AND s.channel = j.channel
                AND s.purpose = j.purpose
          )
        ORDER BY j.priority ASC, COALESCE(j.next_attempt_at, j.scheduled_at, j.created_at), j.created_at
        FOR UPDATE OF j SKIP LOCKED
        LIMIT v_limit
    )
    UPDATE public.notification_jobs j
    SET status = 'processing',
        attempt_count = j.attempt_count + 1,
        claim_token = gen_random_uuid(),
        claimed_at = pg_catalog.clock_timestamp(),
        lease_expires_at = pg_catalog.clock_timestamp() + INTERVAL '2 minutes',
        updated_at = pg_catalog.clock_timestamp()
    FROM candidates c
    WHERE j.id = c.id
    RETURNING j.*;
END;
$function$;

CREATE OR REPLACE FUNCTION public.validate_gift_recipient_notification_claim(
    p_job_id UUID,
    p_claim_token UUID
)
RETURNS BOOLEAN
LANGUAGE SQL
SECURITY DEFINER
SET search_path = ''
AS $function$
    SELECT EXISTS (
        SELECT 1
        FROM public.notification_jobs j
        JOIN public.digital_gifts g ON g.id = j.digital_gift_id
        JOIN public.notification_consents c
          ON c.related_gift_id = g.id
         AND c.channel = j.channel
         AND c.purpose = j.purpose
         AND c.consent_status = 'granted'
         AND c.withdrawn_at IS NULL
         AND (c.expires_at IS NULL OR c.expires_at > pg_catalog.clock_timestamp())
         AND c.contact_value = j.recipient_contact
        WHERE j.id = p_job_id
          AND j.claim_token = p_claim_token
          AND j.status = 'processing'
          AND j.category = 'gift_received'
          AND j.purpose = 'transactional'
          AND j.expires_at > pg_catalog.clock_timestamp()
          AND g.status IN ('activated', 'delivered', 'scheduled', 'opened', 'partially_redeemed')
          AND (
              (j.channel = 'email' AND j.contact_type = 'email' AND g.recipient_email = j.recipient_contact)
              OR (j.channel = 'whatsapp' AND j.contact_type = 'whatsapp' AND g.recipient_whatsapp_phone = j.recipient_contact)
              OR (j.channel = 'sms' AND j.contact_type = 'phone' AND g.recipient_sms_phone = j.recipient_contact)
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.notification_contact_suppressions s
              WHERE s.contact_hash = private.notification_contact_hash(j.recipient_contact)
                AND s.channel = j.channel
                AND s.purpose = j.purpose
          )
          AND EXISTS (
              SELECT 1
              FROM public.notification_provider_configs pc
              JOIN public.notification_providers p ON p.id = pc.provider_id
              WHERE pc.country_code = COALESCE(j.country_code, 'NG')
                AND pc.channel = j.channel
                AND pc.environment = 'production'
                AND pc.is_active = TRUE
                AND pc.is_primary = TRUE
                AND p.is_active = TRUE
                AND p.is_test_mode = FALSE
                AND (
                    (p.provider_code = 'termii'
                        AND j.channel = 'sms'
                        AND pc.secret_reference = 'TERMII_API_KEY'
                        AND pc.sender_identifier = 'TERMII_SENDER_ID'
                        AND pc.configuration->>'from_secret_name' = 'TERMII_FROM'
                        AND pc.configuration->>'api_base_url' = 'https://api.ng.termii.com')
                    OR (p.provider_code = 'resend'
                        AND j.channel = 'email'
                        AND pc.secret_reference = 'RESEND_API_KEY'
                        AND pc.sender_identifier = 'RESEND_FROM_EMAIL')
                    OR (p.provider_code = 'meta_whatsapp'
                        AND j.channel = 'whatsapp'
                        AND pc.secret_reference = 'META_WHATSAPP_ACCESS_TOKEN'
                        AND pc.sender_identifier = 'META_WHATSAPP_PHONE_NUMBER_ID'
                        AND pc.configuration->>'graph_api_version_secret_name' = 'META_GRAPH_API_VERSION'
                        AND pc.configuration->>'template_approved' = 'true'
                        AND pc.configuration->>'approved_template_name' ~ '^[a-z0-9_]{2,128}
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;

                        AND pc.configuration->>'template_language_code' ~ '^[a-z]{2,3}(_[A-Z]{2})?
                AND j.channel IN ('email', 'sms', 'whatsapp')
          )
          AND g.status IN ('activated', 'delivered', 'scheduled', 'opened', 'partially_redeemed')
          AND (
              (j.channel = 'email' AND j.contact_type = 'email' AND g.recipient_email = j.recipient_contact)
              OR (j.channel = 'whatsapp' AND j.contact_type = 'whatsapp' AND g.recipient_whatsapp_phone = j.recipient_contact)
              OR (j.channel = 'sms' AND j.contact_type = 'phone' AND g.recipient_sms_phone = j.recipient_contact)
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.notification_contact_suppressions s
              WHERE s.contact_hash = private.notification_contact_hash(j.recipient_contact)
                AND s.channel = j.channel
                AND s.purpose = j.purpose
          )
        ORDER BY j.priority ASC, COALESCE(j.next_attempt_at, j.scheduled_at, j.created_at), j.created_at
        FOR UPDATE OF j SKIP LOCKED
        LIMIT v_limit
    )
    UPDATE public.notification_jobs j
    SET status = 'processing',
        attempt_count = j.attempt_count + 1,
        claim_token = gen_random_uuid(),
        claimed_at = pg_catalog.clock_timestamp(),
        lease_expires_at = pg_catalog.clock_timestamp() + INTERVAL '2 minutes',
        updated_at = pg_catalog.clock_timestamp()
    FROM candidates c
    WHERE j.id = c.id
    RETURNING j.*;
END;
$function$;

CREATE OR REPLACE FUNCTION public.validate_gift_recipient_notification_claim(
    p_job_id UUID,
    p_claim_token UUID
)
RETURNS BOOLEAN
LANGUAGE SQL
SECURITY DEFINER
SET search_path = ''
AS $function$
    SELECT EXISTS (
        SELECT 1
        FROM public.notification_jobs j
        JOIN public.digital_gifts g ON g.id = j.digital_gift_id
        JOIN public.notification_consents c
          ON c.related_gift_id = g.id
         AND c.channel = j.channel
         AND c.purpose = j.purpose
         AND c.consent_status = 'granted'
         AND c.withdrawn_at IS NULL
         AND (c.expires_at IS NULL OR c.expires_at > pg_catalog.clock_timestamp())
         AND c.contact_value = j.recipient_contact
        WHERE j.id = p_job_id
          AND j.claim_token = p_claim_token
          AND j.status = 'processing'
          AND j.category = 'gift_received'
          AND j.purpose = 'transactional'
          AND j.expires_at > pg_catalog.clock_timestamp()
          AND g.status IN ('activated', 'delivered', 'scheduled', 'opened', 'partially_redeemed')
          AND (
              (j.channel = 'email' AND j.contact_type = 'email' AND g.recipient_email = j.recipient_contact)
              OR (j.channel = 'whatsapp' AND j.contact_type = 'whatsapp' AND g.recipient_whatsapp_phone = j.recipient_contact)
              OR (j.channel = 'sms' AND j.contact_type = 'phone' AND g.recipient_sms_phone = j.recipient_contact)
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.notification_contact_suppressions s
              WHERE s.contact_hash = private.notification_contact_hash(j.recipient_contact)
                AND s.channel = j.channel
                AND s.purpose = j.purpose
          )
          AND EXISTS (
              SELECT 1
              FROM public.notification_provider_configs pc
              JOIN public.notification_providers p ON p.id = pc.provider_id
              WHERE pc.country_code = COALESCE(j.country_code, 'NG')
                AND pc.channel = j.channel
                AND pc.environment = 'production'
                AND pc.is_active = TRUE
                AND pc.is_primary = TRUE
                AND p.is_active = TRUE
                AND p.is_test_mode = FALSE
          )
    );
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;
)
                )
                AND j.channel IN ('email', 'sms', 'whatsapp')
          )
          AND g.status IN ('activated', 'delivered', 'scheduled', 'opened', 'partially_redeemed')
          AND (
              (j.channel = 'email' AND j.contact_type = 'email' AND g.recipient_email = j.recipient_contact)
              OR (j.channel = 'whatsapp' AND j.contact_type = 'whatsapp' AND g.recipient_whatsapp_phone = j.recipient_contact)
              OR (j.channel = 'sms' AND j.contact_type = 'phone' AND g.recipient_sms_phone = j.recipient_contact)
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.notification_contact_suppressions s
              WHERE s.contact_hash = private.notification_contact_hash(j.recipient_contact)
                AND s.channel = j.channel
                AND s.purpose = j.purpose
          )
        ORDER BY j.priority ASC, COALESCE(j.next_attempt_at, j.scheduled_at, j.created_at), j.created_at
        FOR UPDATE OF j SKIP LOCKED
        LIMIT v_limit
    )
    UPDATE public.notification_jobs j
    SET status = 'processing',
        attempt_count = j.attempt_count + 1,
        claim_token = gen_random_uuid(),
        claimed_at = pg_catalog.clock_timestamp(),
        lease_expires_at = pg_catalog.clock_timestamp() + INTERVAL '2 minutes',
        updated_at = pg_catalog.clock_timestamp()
    FROM candidates c
    WHERE j.id = c.id
    RETURNING j.*;
END;
$function$;

CREATE OR REPLACE FUNCTION public.validate_gift_recipient_notification_claim(
    p_job_id UUID,
    p_claim_token UUID
)
RETURNS BOOLEAN
LANGUAGE SQL
SECURITY DEFINER
SET search_path = ''
AS $function$
    SELECT EXISTS (
        SELECT 1
        FROM public.notification_jobs j
        JOIN public.digital_gifts g ON g.id = j.digital_gift_id
        JOIN public.notification_consents c
          ON c.related_gift_id = g.id
         AND c.channel = j.channel
         AND c.purpose = j.purpose
         AND c.consent_status = 'granted'
         AND c.withdrawn_at IS NULL
         AND (c.expires_at IS NULL OR c.expires_at > pg_catalog.clock_timestamp())
         AND c.contact_value = j.recipient_contact
        WHERE j.id = p_job_id
          AND j.claim_token = p_claim_token
          AND j.status = 'processing'
          AND j.category = 'gift_received'
          AND j.purpose = 'transactional'
          AND j.expires_at > pg_catalog.clock_timestamp()
          AND g.status IN ('activated', 'delivered', 'scheduled', 'opened', 'partially_redeemed')
          AND (
              (j.channel = 'email' AND j.contact_type = 'email' AND g.recipient_email = j.recipient_contact)
              OR (j.channel = 'whatsapp' AND j.contact_type = 'whatsapp' AND g.recipient_whatsapp_phone = j.recipient_contact)
              OR (j.channel = 'sms' AND j.contact_type = 'phone' AND g.recipient_sms_phone = j.recipient_contact)
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.notification_contact_suppressions s
              WHERE s.contact_hash = private.notification_contact_hash(j.recipient_contact)
                AND s.channel = j.channel
                AND s.purpose = j.purpose
          )
          AND EXISTS (
              SELECT 1
              FROM public.notification_provider_configs pc
              JOIN public.notification_providers p ON p.id = pc.provider_id
              WHERE pc.country_code = COALESCE(j.country_code, 'NG')
                AND pc.channel = j.channel
                AND pc.environment = 'production'
                AND pc.is_active = TRUE
                AND pc.is_primary = TRUE
                AND p.is_active = TRUE
                AND p.is_test_mode = FALSE
                AND (
                    (p.provider_code = 'termii'
                        AND j.channel = 'sms'
                        AND pc.secret_reference = 'TERMII_API_KEY'
                        AND pc.sender_identifier = 'TERMII_SENDER_ID'
                        AND pc.configuration->>'from_secret_name' = 'TERMII_FROM'
                        AND pc.configuration->>'api_base_url' = 'https://api.ng.termii.com')
                    OR (p.provider_code = 'resend'
                        AND j.channel = 'email'
                        AND pc.secret_reference = 'RESEND_API_KEY'
                        AND pc.sender_identifier = 'RESEND_FROM_EMAIL')
                    OR (p.provider_code = 'meta_whatsapp'
                        AND j.channel = 'whatsapp'
                        AND pc.secret_reference = 'META_WHATSAPP_ACCESS_TOKEN'
                        AND pc.sender_identifier = 'META_WHATSAPP_PHONE_NUMBER_ID'
                        AND pc.configuration->>'graph_api_version_secret_name' = 'META_GRAPH_API_VERSION'
                        AND pc.configuration->>'template_approved' = 'true'
                        AND pc.configuration->>'approved_template_name' ~ '^[a-z0-9_]{2,128}
          )
    );
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;

                        AND pc.configuration->>'template_language_code' ~ '^[a-z]{2,3}(_[A-Z]{2})?
          )
    );
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;
)
                )
          )
    );
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;

                        AND pc.configuration->>'template_language_code' ~ '^[a-z]{2,3}(_[A-Z]{2})?
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;

                        AND pc.configuration->>'template_language_code' ~ '^[a-z]{2,3}(_[A-Z]{2})?
                AND j.channel IN ('email', 'sms', 'whatsapp')
          )
          AND g.status IN ('activated', 'delivered', 'scheduled', 'opened', 'partially_redeemed')
          AND (
              (j.channel = 'email' AND j.contact_type = 'email' AND g.recipient_email = j.recipient_contact)
              OR (j.channel = 'whatsapp' AND j.contact_type = 'whatsapp' AND g.recipient_whatsapp_phone = j.recipient_contact)
              OR (j.channel = 'sms' AND j.contact_type = 'phone' AND g.recipient_sms_phone = j.recipient_contact)
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.notification_contact_suppressions s
              WHERE s.contact_hash = private.notification_contact_hash(j.recipient_contact)
                AND s.channel = j.channel
                AND s.purpose = j.purpose
          )
        ORDER BY j.priority ASC, COALESCE(j.next_attempt_at, j.scheduled_at, j.created_at), j.created_at
        FOR UPDATE OF j SKIP LOCKED
        LIMIT v_limit
    )
    UPDATE public.notification_jobs j
    SET status = 'processing',
        attempt_count = j.attempt_count + 1,
        claim_token = gen_random_uuid(),
        claimed_at = pg_catalog.clock_timestamp(),
        lease_expires_at = pg_catalog.clock_timestamp() + INTERVAL '2 minutes',
        updated_at = pg_catalog.clock_timestamp()
    FROM candidates c
    WHERE j.id = c.id
    RETURNING j.*;
END;
$function$;

CREATE OR REPLACE FUNCTION public.validate_gift_recipient_notification_claim(
    p_job_id UUID,
    p_claim_token UUID
)
RETURNS BOOLEAN
LANGUAGE SQL
SECURITY DEFINER
SET search_path = ''
AS $function$
    SELECT EXISTS (
        SELECT 1
        FROM public.notification_jobs j
        JOIN public.digital_gifts g ON g.id = j.digital_gift_id
        JOIN public.notification_consents c
          ON c.related_gift_id = g.id
         AND c.channel = j.channel
         AND c.purpose = j.purpose
         AND c.consent_status = 'granted'
         AND c.withdrawn_at IS NULL
         AND (c.expires_at IS NULL OR c.expires_at > pg_catalog.clock_timestamp())
         AND c.contact_value = j.recipient_contact
        WHERE j.id = p_job_id
          AND j.claim_token = p_claim_token
          AND j.status = 'processing'
          AND j.category = 'gift_received'
          AND j.purpose = 'transactional'
          AND j.expires_at > pg_catalog.clock_timestamp()
          AND g.status IN ('activated', 'delivered', 'scheduled', 'opened', 'partially_redeemed')
          AND (
              (j.channel = 'email' AND j.contact_type = 'email' AND g.recipient_email = j.recipient_contact)
              OR (j.channel = 'whatsapp' AND j.contact_type = 'whatsapp' AND g.recipient_whatsapp_phone = j.recipient_contact)
              OR (j.channel = 'sms' AND j.contact_type = 'phone' AND g.recipient_sms_phone = j.recipient_contact)
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.notification_contact_suppressions s
              WHERE s.contact_hash = private.notification_contact_hash(j.recipient_contact)
                AND s.channel = j.channel
                AND s.purpose = j.purpose
          )
          AND EXISTS (
              SELECT 1
              FROM public.notification_provider_configs pc
              JOIN public.notification_providers p ON p.id = pc.provider_id
              WHERE pc.country_code = COALESCE(j.country_code, 'NG')
                AND pc.channel = j.channel
                AND pc.environment = 'production'
                AND pc.is_active = TRUE
                AND pc.is_primary = TRUE
                AND p.is_active = TRUE
                AND p.is_test_mode = FALSE
          )
    );
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;
)
                )
                AND j.channel IN ('email', 'sms', 'whatsapp')
          )
          AND g.status IN ('activated', 'delivered', 'scheduled', 'opened', 'partially_redeemed')
          AND (
              (j.channel = 'email' AND j.contact_type = 'email' AND g.recipient_email = j.recipient_contact)
              OR (j.channel = 'whatsapp' AND j.contact_type = 'whatsapp' AND g.recipient_whatsapp_phone = j.recipient_contact)
              OR (j.channel = 'sms' AND j.contact_type = 'phone' AND g.recipient_sms_phone = j.recipient_contact)
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.notification_contact_suppressions s
              WHERE s.contact_hash = private.notification_contact_hash(j.recipient_contact)
                AND s.channel = j.channel
                AND s.purpose = j.purpose
          )
        ORDER BY j.priority ASC, COALESCE(j.next_attempt_at, j.scheduled_at, j.created_at), j.created_at
        FOR UPDATE OF j SKIP LOCKED
        LIMIT v_limit
    )
    UPDATE public.notification_jobs j
    SET status = 'processing',
        attempt_count = j.attempt_count + 1,
        claim_token = gen_random_uuid(),
        claimed_at = pg_catalog.clock_timestamp(),
        lease_expires_at = pg_catalog.clock_timestamp() + INTERVAL '2 minutes',
        updated_at = pg_catalog.clock_timestamp()
    FROM candidates c
    WHERE j.id = c.id
    RETURNING j.*;
END;
$function$;

CREATE OR REPLACE FUNCTION public.validate_gift_recipient_notification_claim(
    p_job_id UUID,
    p_claim_token UUID
)
RETURNS BOOLEAN
LANGUAGE SQL
SECURITY DEFINER
SET search_path = ''
AS $function$
    SELECT EXISTS (
        SELECT 1
        FROM public.notification_jobs j
        JOIN public.digital_gifts g ON g.id = j.digital_gift_id
        JOIN public.notification_consents c
          ON c.related_gift_id = g.id
         AND c.channel = j.channel
         AND c.purpose = j.purpose
         AND c.consent_status = 'granted'
         AND c.withdrawn_at IS NULL
         AND (c.expires_at IS NULL OR c.expires_at > pg_catalog.clock_timestamp())
         AND c.contact_value = j.recipient_contact
        WHERE j.id = p_job_id
          AND j.claim_token = p_claim_token
          AND j.status = 'processing'
          AND j.category = 'gift_received'
          AND j.purpose = 'transactional'
          AND j.expires_at > pg_catalog.clock_timestamp()
          AND g.status IN ('activated', 'delivered', 'scheduled', 'opened', 'partially_redeemed')
          AND (
              (j.channel = 'email' AND j.contact_type = 'email' AND g.recipient_email = j.recipient_contact)
              OR (j.channel = 'whatsapp' AND j.contact_type = 'whatsapp' AND g.recipient_whatsapp_phone = j.recipient_contact)
              OR (j.channel = 'sms' AND j.contact_type = 'phone' AND g.recipient_sms_phone = j.recipient_contact)
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.notification_contact_suppressions s
              WHERE s.contact_hash = private.notification_contact_hash(j.recipient_contact)
                AND s.channel = j.channel
                AND s.purpose = j.purpose
          )
          AND EXISTS (
              SELECT 1
              FROM public.notification_provider_configs pc
              JOIN public.notification_providers p ON p.id = pc.provider_id
              WHERE pc.country_code = COALESCE(j.country_code, 'NG')
                AND pc.channel = j.channel
                AND pc.environment = 'production'
                AND pc.is_active = TRUE
                AND pc.is_primary = TRUE
                AND p.is_active = TRUE
                AND p.is_test_mode = FALSE
                AND (
                    (p.provider_code = 'termii'
                        AND j.channel = 'sms'
                        AND pc.secret_reference = 'TERMII_API_KEY'
                        AND pc.sender_identifier = 'TERMII_SENDER_ID'
                        AND pc.configuration->>'from_secret_name' = 'TERMII_FROM'
                        AND pc.configuration->>'api_base_url' = 'https://api.ng.termii.com')
                    OR (p.provider_code = 'resend'
                        AND j.channel = 'email'
                        AND pc.secret_reference = 'RESEND_API_KEY'
                        AND pc.sender_identifier = 'RESEND_FROM_EMAIL')
                    OR (p.provider_code = 'meta_whatsapp'
                        AND j.channel = 'whatsapp'
                        AND pc.secret_reference = 'META_WHATSAPP_ACCESS_TOKEN'
                        AND pc.sender_identifier = 'META_WHATSAPP_PHONE_NUMBER_ID'
                        AND pc.configuration->>'graph_api_version_secret_name' = 'META_GRAPH_API_VERSION'
                        AND pc.configuration->>'template_approved' = 'true'
                        AND pc.configuration->>'approved_template_name' ~ '^[a-z0-9_]{2,128}
          )
    );
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;

                        AND pc.configuration->>'template_language_code' ~ '^[a-z]{2,3}(_[A-Z]{2})?
          )
    );
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;
)
                )
          )
    );
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;
)
                )
          )
    );
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;

                        AND pc.configuration->>'template_language_code' ~ '^[a-z]{2,3}(_[A-Z]{2})?
                AND j.channel IN ('email', 'sms', 'whatsapp')
          )
          AND g.status IN ('activated', 'delivered', 'scheduled', 'opened', 'partially_redeemed')
          AND (
              (j.channel = 'email' AND j.contact_type = 'email' AND g.recipient_email = j.recipient_contact)
              OR (j.channel = 'whatsapp' AND j.contact_type = 'whatsapp' AND g.recipient_whatsapp_phone = j.recipient_contact)
              OR (j.channel = 'sms' AND j.contact_type = 'phone' AND g.recipient_sms_phone = j.recipient_contact)
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.notification_contact_suppressions s
              WHERE s.contact_hash = private.notification_contact_hash(j.recipient_contact)
                AND s.channel = j.channel
                AND s.purpose = j.purpose
          )
        ORDER BY j.priority ASC, COALESCE(j.next_attempt_at, j.scheduled_at, j.created_at), j.created_at
        FOR UPDATE OF j SKIP LOCKED
        LIMIT v_limit
    )
    UPDATE public.notification_jobs j
    SET status = 'processing',
        attempt_count = j.attempt_count + 1,
        claim_token = gen_random_uuid(),
        claimed_at = pg_catalog.clock_timestamp(),
        lease_expires_at = pg_catalog.clock_timestamp() + INTERVAL '2 minutes',
        updated_at = pg_catalog.clock_timestamp()
    FROM candidates c
    WHERE j.id = c.id
    RETURNING j.*;
END;
$function$;

CREATE OR REPLACE FUNCTION public.validate_gift_recipient_notification_claim(
    p_job_id UUID,
    p_claim_token UUID
)
RETURNS BOOLEAN
LANGUAGE SQL
SECURITY DEFINER
SET search_path = ''
AS $function$
    SELECT EXISTS (
        SELECT 1
        FROM public.notification_jobs j
        JOIN public.digital_gifts g ON g.id = j.digital_gift_id
        JOIN public.notification_consents c
          ON c.related_gift_id = g.id
         AND c.channel = j.channel
         AND c.purpose = j.purpose
         AND c.consent_status = 'granted'
         AND c.withdrawn_at IS NULL
         AND (c.expires_at IS NULL OR c.expires_at > pg_catalog.clock_timestamp())
         AND c.contact_value = j.recipient_contact
        WHERE j.id = p_job_id
          AND j.claim_token = p_claim_token
          AND j.status = 'processing'
          AND j.category = 'gift_received'
          AND j.purpose = 'transactional'
          AND j.expires_at > pg_catalog.clock_timestamp()
          AND g.status IN ('activated', 'delivered', 'scheduled', 'opened', 'partially_redeemed')
          AND (
              (j.channel = 'email' AND j.contact_type = 'email' AND g.recipient_email = j.recipient_contact)
              OR (j.channel = 'whatsapp' AND j.contact_type = 'whatsapp' AND g.recipient_whatsapp_phone = j.recipient_contact)
              OR (j.channel = 'sms' AND j.contact_type = 'phone' AND g.recipient_sms_phone = j.recipient_contact)
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.notification_contact_suppressions s
              WHERE s.contact_hash = private.notification_contact_hash(j.recipient_contact)
                AND s.channel = j.channel
                AND s.purpose = j.purpose
          )
          AND EXISTS (
              SELECT 1
              FROM public.notification_provider_configs pc
              JOIN public.notification_providers p ON p.id = pc.provider_id
              WHERE pc.country_code = COALESCE(j.country_code, 'NG')
                AND pc.channel = j.channel
                AND pc.environment = 'production'
                AND pc.is_active = TRUE
                AND pc.is_primary = TRUE
                AND p.is_active = TRUE
                AND p.is_test_mode = FALSE
          )
    );
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;
)
                )
                AND j.channel IN ('email', 'sms', 'whatsapp')
          )
          AND g.status IN ('activated', 'delivered', 'scheduled', 'opened', 'partially_redeemed')
          AND (
              (j.channel = 'email' AND j.contact_type = 'email' AND g.recipient_email = j.recipient_contact)
              OR (j.channel = 'whatsapp' AND j.contact_type = 'whatsapp' AND g.recipient_whatsapp_phone = j.recipient_contact)
              OR (j.channel = 'sms' AND j.contact_type = 'phone' AND g.recipient_sms_phone = j.recipient_contact)
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.notification_contact_suppressions s
              WHERE s.contact_hash = private.notification_contact_hash(j.recipient_contact)
                AND s.channel = j.channel
                AND s.purpose = j.purpose
          )
        ORDER BY j.priority ASC, COALESCE(j.next_attempt_at, j.scheduled_at, j.created_at), j.created_at
        FOR UPDATE OF j SKIP LOCKED
        LIMIT v_limit
    )
    UPDATE public.notification_jobs j
    SET status = 'processing',
        attempt_count = j.attempt_count + 1,
        claim_token = gen_random_uuid(),
        claimed_at = pg_catalog.clock_timestamp(),
        lease_expires_at = pg_catalog.clock_timestamp() + INTERVAL '2 minutes',
        updated_at = pg_catalog.clock_timestamp()
    FROM candidates c
    WHERE j.id = c.id
    RETURNING j.*;
END;
$function$;

CREATE OR REPLACE FUNCTION public.validate_gift_recipient_notification_claim(
    p_job_id UUID,
    p_claim_token UUID
)
RETURNS BOOLEAN
LANGUAGE SQL
SECURITY DEFINER
SET search_path = ''
AS $function$
    SELECT EXISTS (
        SELECT 1
        FROM public.notification_jobs j
        JOIN public.digital_gifts g ON g.id = j.digital_gift_id
        JOIN public.notification_consents c
          ON c.related_gift_id = g.id
         AND c.channel = j.channel
         AND c.purpose = j.purpose
         AND c.consent_status = 'granted'
         AND c.withdrawn_at IS NULL
         AND (c.expires_at IS NULL OR c.expires_at > pg_catalog.clock_timestamp())
         AND c.contact_value = j.recipient_contact
        WHERE j.id = p_job_id
          AND j.claim_token = p_claim_token
          AND j.status = 'processing'
          AND j.category = 'gift_received'
          AND j.purpose = 'transactional'
          AND j.expires_at > pg_catalog.clock_timestamp()
          AND g.status IN ('activated', 'delivered', 'scheduled', 'opened', 'partially_redeemed')
          AND (
              (j.channel = 'email' AND j.contact_type = 'email' AND g.recipient_email = j.recipient_contact)
              OR (j.channel = 'whatsapp' AND j.contact_type = 'whatsapp' AND g.recipient_whatsapp_phone = j.recipient_contact)
              OR (j.channel = 'sms' AND j.contact_type = 'phone' AND g.recipient_sms_phone = j.recipient_contact)
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.notification_contact_suppressions s
              WHERE s.contact_hash = private.notification_contact_hash(j.recipient_contact)
                AND s.channel = j.channel
                AND s.purpose = j.purpose
          )
          AND EXISTS (
              SELECT 1
              FROM public.notification_provider_configs pc
              JOIN public.notification_providers p ON p.id = pc.provider_id
              WHERE pc.country_code = COALESCE(j.country_code, 'NG')
                AND pc.channel = j.channel
                AND pc.environment = 'production'
                AND pc.is_active = TRUE
                AND pc.is_primary = TRUE
                AND p.is_active = TRUE
                AND p.is_test_mode = FALSE
                AND (
                    (p.provider_code = 'termii'
                        AND j.channel = 'sms'
                        AND pc.secret_reference = 'TERMII_API_KEY'
                        AND pc.sender_identifier = 'TERMII_SENDER_ID'
                        AND pc.configuration->>'from_secret_name' = 'TERMII_FROM'
                        AND pc.configuration->>'api_base_url' = 'https://api.ng.termii.com')
                    OR (p.provider_code = 'resend'
                        AND j.channel = 'email'
                        AND pc.secret_reference = 'RESEND_API_KEY'
                        AND pc.sender_identifier = 'RESEND_FROM_EMAIL')
                    OR (p.provider_code = 'meta_whatsapp'
                        AND j.channel = 'whatsapp'
                        AND pc.secret_reference = 'META_WHATSAPP_ACCESS_TOKEN'
                        AND pc.sender_identifier = 'META_WHATSAPP_PHONE_NUMBER_ID'
                        AND pc.configuration->>'graph_api_version_secret_name' = 'META_GRAPH_API_VERSION'
                        AND pc.configuration->>'template_approved' = 'true'
                        AND pc.configuration->>'approved_template_name' ~ '^[a-z0-9_]{2,128}
          )
    );
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;

                        AND pc.configuration->>'template_language_code' ~ '^[a-z]{2,3}(_[A-Z]{2})?
          )
    );
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;
)
                )
          )
    );
$function$;

REVOKE ALL ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID)
TO service_role;


DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_recipient_notification_jobs(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.validate_gift_recipient_notification_claim(uuid,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 040 verification failed: provider routing or claim validation permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Claims only eligible recipient gift notifications for which an active production primary provider exists for the exact country and channel. Does not perform provider failover.';
COMMENT ON FUNCTION public.validate_gift_recipient_notification_claim(UUID, UUID) IS
'Immediately revalidates claim token, gift status, current recipient contact, granted unexpired consent, suppression and active production primary provider before the worker sends.';

COMMIT;

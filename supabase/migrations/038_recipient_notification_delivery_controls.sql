-- ============================================================
-- REWARIO
-- STAGE 9.5.36
-- MIGRATION 038 — RECIPIENT NOTIFICATION DELIVERY CONTROLS
--
-- Adds atomic recipient-notification leasing and a contact/channel
-- suppression ledger. This migration does not enable providers or send
-- messages. The worker must revalidate eligibility immediately before send.
-- ============================================================

BEGIN;

CREATE SCHEMA IF NOT EXISTS private;
REVOKE ALL ON SCHEMA private FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA private TO service_role;

ALTER TABLE public.notification_jobs
    ADD COLUMN IF NOT EXISTS claim_token UUID,
    ADD COLUMN IF NOT EXISTS claimed_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS lease_expires_at TIMESTAMPTZ;

-- Migration 037 may have left a legacy recipient job in processing state.
-- Return only those jobs to the queue before enforcing the lease invariant;
-- the new worker has not yet been enabled at this migration stage.
UPDATE public.notification_jobs
SET status = 'queued',
    claim_token = NULL,
    claimed_at = NULL,
    lease_expires_at = NULL,
    next_attempt_at = pg_catalog.clock_timestamp(),
    updated_at = pg_catalog.clock_timestamp()
WHERE category = 'gift_received'
  AND status = 'processing'
  AND (claim_token IS NULL OR claimed_at IS NULL OR lease_expires_at IS NULL);

DO $constraints$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_catalog.pg_constraint
        WHERE conname = 'notification_jobs_lease_state_valid'
          AND conrelid = 'public.notification_jobs'::regclass
    ) THEN
        ALTER TABLE public.notification_jobs
        ADD CONSTRAINT notification_jobs_lease_state_valid
        CHECK (
            category <> 'gift_received'
            OR (
                (status = 'processing'
                    AND claim_token IS NOT NULL
                    AND claimed_at IS NOT NULL
                    AND lease_expires_at IS NOT NULL)
                OR
                (status <> 'processing'
                    AND claim_token IS NULL
                    AND claimed_at IS NULL
                    AND lease_expires_at IS NULL)
            )
        );
    END IF;
END;
$constraints$;

CREATE INDEX IF NOT EXISTS idx_notification_jobs_recipient_claim
ON public.notification_jobs (priority ASC, next_attempt_at ASC, created_at ASC)
WHERE status IN ('queued', 'scheduled', 'processing')
  AND digital_gift_id IS NOT NULL
  AND category = 'gift_received';

CREATE TABLE IF NOT EXISTS public.notification_contact_suppressions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    contact_hash BYTEA NOT NULL,
    contact_type TEXT NOT NULL CHECK (contact_type IN ('phone', 'email', 'whatsapp')),
    channel TEXT NOT NULL CHECK (channel IN ('sms', 'email', 'whatsapp')),
    purpose TEXT NOT NULL CHECK (purpose IN ('transactional', 'service', 'security', 'marketing', 'operational')),
    reason TEXT NOT NULL CHECK (reason IN ('recipient_opt_out', 'complaint', 'invalid_contact', 'administrator')),
    source TEXT NOT NULL CHECK (source IN ('recipient', 'provider', 'administrator', 'system')),
    related_gift_id UUID REFERENCES public.digital_gifts(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
    CONSTRAINT notification_contact_suppression_hash_length CHECK (pg_catalog.octet_length(contact_hash) = 32),
    CONSTRAINT notification_contact_suppression_unique UNIQUE (contact_hash, channel, purpose)
);

ALTER TABLE public.notification_contact_suppressions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.notification_contact_suppressions FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.notification_contact_suppressions TO service_role;

CREATE INDEX IF NOT EXISTS idx_notification_contact_suppressions_lookup
ON public.notification_contact_suppressions (contact_hash, channel, purpose);

CREATE OR REPLACE FUNCTION private.notification_contact_hash(p_contact TEXT)
RETURNS BYTEA
LANGUAGE SQL
IMMUTABLE
STRICT
SET search_path = ''
AS $function$
    SELECT extensions.digest(
        pg_catalog.convert_to(pg_catalog.lower(pg_catalog.btrim(p_contact)), 'UTF8'),
        'sha256'
    );
$function$;

CREATE OR REPLACE FUNCTION public.suppress_notification_contact(
    p_contact TEXT,
    p_contact_type TEXT,
    p_channel TEXT,
    p_purpose TEXT DEFAULT 'transactional',
    p_reason TEXT DEFAULT 'recipient_opt_out',
    p_source TEXT DEFAULT 'recipient',
    p_gift_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_hash BYTEA;
    v_count INTEGER := 0;
BEGIN
    IF p_contact IS NULL OR pg_catalog.length(pg_catalog.btrim(p_contact)) NOT BETWEEN 3 AND 320
       OR p_contact_type IS NULL OR p_contact_type NOT IN ('phone', 'email', 'whatsapp')
       OR p_channel IS NULL OR p_channel NOT IN ('sms', 'email', 'whatsapp')
       OR p_purpose IS NULL OR p_purpose NOT IN ('transactional', 'service', 'security', 'marketing', 'operational')
       OR p_reason IS NULL OR p_reason NOT IN ('recipient_opt_out', 'complaint', 'invalid_contact', 'administrator')
       OR p_source IS NULL OR p_source NOT IN ('recipient', 'provider', 'administrator', 'system')
    THEN
        RAISE EXCEPTION 'Notification suppression request is invalid.';
    END IF;

    IF (p_channel = 'email' AND p_contact_type <> 'email')
       OR (p_channel = 'whatsapp' AND p_contact_type <> 'whatsapp')
       OR (p_channel = 'sms' AND p_contact_type <> 'phone')
    THEN
        RAISE EXCEPTION 'Notification contact type does not match the channel.';
    END IF;

    v_hash := private.notification_contact_hash(p_contact);

    INSERT INTO public.notification_contact_suppressions (
        contact_hash, contact_type, channel, purpose, reason, source, related_gift_id
    )
    VALUES (v_hash, p_contact_type, p_channel, p_purpose, p_reason, p_source, p_gift_id)
    ON CONFLICT (contact_hash, channel, purpose)
    DO UPDATE SET
        reason = EXCLUDED.reason,
        source = EXCLUDED.source,
        related_gift_id = COALESCE(EXCLUDED.related_gift_id, public.notification_contact_suppressions.related_gift_id);

    UPDATE public.notification_consents c
    SET consent_status = 'withdrawn',
        withdrawn_at = COALESCE(c.withdrawn_at, pg_catalog.clock_timestamp()),
        updated_at = pg_catalog.clock_timestamp()
    WHERE c.contact_type = p_contact_type
      AND c.channel = p_channel
      AND c.purpose = p_purpose
      AND c.related_gift_id IS NOT NULL
      AND private.notification_contact_hash(c.contact_value) = v_hash
      AND c.consent_status = 'granted';

    GET DIAGNOSTICS v_count = ROW_COUNT;

    UPDATE public.notification_jobs j
    SET status = 'cancelled',
        claim_token = NULL,
        claimed_at = NULL,
        lease_expires_at = NULL,
        last_error_code = 'RECIPIENT_SUPPRESSED',
        last_error_message = 'Recipient contact is suppressed for this channel and purpose.',
        updated_at = pg_catalog.clock_timestamp()
    WHERE j.category = 'gift_received'
      AND j.recipient_contact IS NOT NULL
      AND private.notification_contact_hash(j.recipient_contact) = v_hash
      AND j.channel = p_channel
      AND j.purpose = p_purpose
      AND j.status IN ('queued', 'scheduled', 'processing');

    RETURN pg_catalog.jsonb_build_object(
        'suppressed', TRUE,
        'consents_withdrawn', v_count
    );
END;
$function$;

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
    -- Expired work is returned to the queue only if it remains eligible.
    UPDATE public.notification_jobs j
    SET status = 'queued',
        claim_token = NULL,
        claimed_at = NULL,
        lease_expires_at = NULL,
        next_attempt_at = pg_catalog.clock_timestamp(),
        updated_at = pg_catalog.clock_timestamp()
    WHERE j.category = 'gift_received'
      AND j.digital_gift_id IS NOT NULL
      AND j.status = 'processing'
      AND j.lease_expires_at <= pg_catalog.clock_timestamp()
      AND j.attempt_count < j.max_attempts
      AND j.expires_at > pg_catalog.clock_timestamp();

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

CREATE OR REPLACE FUNCTION public.complete_gift_recipient_notification_job(
    p_job_id UUID,
    p_claim_token UUID,
    p_outcome TEXT,
    p_provider_message_id TEXT DEFAULT NULL,
    p_error_code TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_job public.notification_jobs%ROWTYPE;
    v_status TEXT;
    v_retry_at TIMESTAMPTZ;
    v_code TEXT := NULLIF(pg_catalog.upper(pg_catalog.btrim(p_error_code)), '');
BEGIN
    IF p_job_id IS NULL OR p_claim_token IS NULL
       OR p_outcome NOT IN ('accepted', 'retryable_failure', 'permanent_failure', 'unknown', 'suppressed')
    THEN
        RAISE EXCEPTION 'Recipient notification completion request is invalid.';
    END IF;

    IF p_provider_message_id IS NOT NULL AND pg_catalog.length(p_provider_message_id) NOT BETWEEN 1 AND 255 THEN
        RAISE EXCEPTION 'Provider message identifier is invalid.';
    END IF;

    IF v_code IS NOT NULL AND v_code !~ '^[A-Z0-9_]{1,64}$' THEN
        RAISE EXCEPTION 'Recipient notification error code is invalid.';
    END IF;

    SELECT * INTO v_job
    FROM public.notification_jobs j
    WHERE j.id = p_job_id
    FOR UPDATE;

    IF NOT FOUND OR v_job.status <> 'processing'
       OR v_job.claim_token IS DISTINCT FROM p_claim_token
       OR v_job.category <> 'gift_received'
    THEN
        RAISE EXCEPTION 'Recipient notification claim is no longer valid.';
    END IF;

    IF p_outcome = 'accepted' THEN
        v_status := 'sent';
    ELSIF p_outcome = 'retryable_failure'
       AND v_job.attempt_count < v_job.max_attempts
       AND (v_job.expires_at IS NULL OR v_job.expires_at > pg_catalog.clock_timestamp())
    THEN
        v_status := 'queued';
        v_retry_at := pg_catalog.clock_timestamp()
            + LEAST(INTERVAL '6 hours', INTERVAL '30 seconds' * pg_catalog.power(2::NUMERIC, GREATEST(v_job.attempt_count - 1, 0))::DOUBLE PRECISION);
    ELSIF p_outcome = 'suppressed' THEN
        v_status := 'cancelled';
    ELSE
        v_status := CASE
            WHEN v_job.expires_at IS NOT NULL AND v_job.expires_at <= pg_catalog.clock_timestamp()
                THEN 'expired'
            ELSE 'failed'
        END;
    END IF;

    UPDATE public.notification_jobs
    SET status = v_status,
        next_attempt_at = CASE WHEN v_status = 'queued' THEN v_retry_at ELSE next_attempt_at END,
        claim_token = NULL,
        claimed_at = NULL,
        lease_expires_at = NULL,
        last_error_code = CASE WHEN v_status = 'sent' THEN NULL ELSE COALESCE(v_code, 'NOTIFICATION_' || pg_catalog.upper(p_outcome)) END,
        last_error_message = CASE WHEN v_status = 'sent' THEN NULL ELSE 'Recipient notification delivery did not complete.' END,
        updated_at = pg_catalog.clock_timestamp()
    WHERE id = v_job.id;

    RETURN pg_catalog.jsonb_build_object(
        'job_id', v_job.id,
        'status', v_status,
        'attempt_count', v_job.attempt_count,
        'outcome_unknown', p_outcome = 'unknown'
    );
END;
$function$;

REVOKE ALL ON FUNCTION public.suppress_notification_contact(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, UUID)
FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER)
FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.complete_gift_recipient_notification_job(UUID, UUID, TEXT, TEXT, TEXT)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.suppress_notification_contact(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, UUID)
TO service_role;
GRANT EXECUTE ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER)
TO service_role;
GRANT EXECUTE ON FUNCTION public.complete_gift_recipient_notification_job(UUID, UUID, TEXT, TEXT, TEXT)
TO service_role;

DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege('service_role',
        'public.claim_gift_recipient_notification_jobs(integer)', 'EXECUTE')
       OR NOT pg_catalog.has_function_privilege('service_role',
        'public.complete_gift_recipient_notification_job(uuid,uuid,text,text,text)', 'EXECUTE')
       OR pg_catalog.has_function_privilege('anon',
        'public.claim_gift_recipient_notification_jobs(integer)', 'EXECUTE')
       OR pg_catalog.has_function_privilege('authenticated',
        'public.claim_gift_recipient_notification_jobs(integer)', 'EXECUTE')
    THEN
        RAISE EXCEPTION 'Migration 038 verification failed: recipient notification worker permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON TABLE public.notification_contact_suppressions IS
'Hashed contact/channel/purpose suppression ledger. Raw contact values are not stored.';
COMMENT ON FUNCTION public.claim_gift_recipient_notification_jobs(INTEGER) IS
'Atomically claims eligible gift_received notification jobs with SKIP LOCKED, revalidating gift contact, sender-attested consent, expiry and suppression before leasing.';
COMMENT ON FUNCTION public.complete_gift_recipient_notification_job(UUID, UUID, TEXT, TEXT, TEXT) IS
'Completes a leased recipient notification job only when the caller presents its current claim token. Unknown provider outcomes are terminal and are never automatically retried.';

COMMIT;

-- ============================================================
-- END OF MIGRATION 038
-- ============================================================

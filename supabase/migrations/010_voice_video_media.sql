
-- ============================================================
-- REWARIO
-- STAGE 9.8.10
-- VOICE, VIDEO AND GIFT MEDIA STORAGE
-- Migration: 010_voice_video_media.sql
--
-- Actual media binaries are stored in Supabase Storage.
-- PostgreSQL stores metadata and secure references only.
-- ============================================================

-- ============================================================
-- 1. MEDIA ASSETS
-- ============================================================

CREATE TABLE IF NOT EXISTS public.media_assets (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    owner_user_id UUID NOT NULL
        REFERENCES auth.users(id) ON DELETE RESTRICT,

    media_type TEXT NOT NULL
        CHECK (media_type IN ('audio', 'video')),

    purpose TEXT NOT NULL
        CHECK (
            purpose IN (
                'sender_voice_greeting',
                'sender_video_greeting',
                'gift_message_audio',
                'gift_message_video',
                'corporate_greeting',
                'circle_greeting'
            )
        ),

    storage_bucket TEXT NOT NULL,
    storage_path TEXT NOT NULL,

    original_filename TEXT,
    mime_type TEXT NOT NULL,
    file_extension TEXT,

    file_size_bytes BIGINT NOT NULL
        CHECK (file_size_bytes > 0),

    duration_ms BIGINT
        CHECK (duration_ms IS NULL OR duration_ms > 0),

    width INTEGER
        CHECK (width IS NULL OR width > 0),

    height INTEGER
        CHECK (height IS NULL OR height > 0),

    bitrate_kbps INTEGER
        CHECK (bitrate_kbps IS NULL OR bitrate_kbps > 0),

    codec TEXT,

    checksum_sha256 TEXT
        CHECK (
            checksum_sha256 IS NULL
            OR checksum_sha256 ~ '^[a-fA-F0-9]{64}$'
        ),

    processing_status TEXT NOT NULL DEFAULT 'upload_pending'
        CHECK (
            processing_status IN (
                'upload_pending',
                'uploaded',
                'processing',
                'ready',
                'rejected',
                'failed',
                'deleted'
            )
        ),

    moderation_status TEXT NOT NULL DEFAULT 'pending'
        CHECK (
            moderation_status IN (
                'pending',
                'approved',
                'flagged',
                'rejected'
            )
        ),

    privacy_status TEXT NOT NULL DEFAULT 'private'
        CHECK (
            privacy_status IN (
                'private',
                'restricted',
                'deleted'
            )
        ),

    owner_consent_confirmed BOOLEAN NOT NULL DEFAULT FALSE,
    third_party_consent_confirmed BOOLEAN NOT NULL DEFAULT FALSE,
    consent_recorded_at TIMESTAMPTZ,

    expires_at TIMESTAMPTZ,
    deleted_at TIMESTAMPTZ,
    deletion_reason TEXT,

    metadata JSONB NOT NULL DEFAULT '{}'::JSONB,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT media_storage_path_not_url
        CHECK (
            storage_path !~* '^https?://'
            AND LENGTH(TRIM(storage_path)) > 0
        ),

    CONSTRAINT media_storage_bucket_not_empty
        CHECK (LENGTH(TRIM(storage_bucket)) > 0),

    CONSTRAINT media_consent_timestamp_check
        CHECK (
            (
                owner_consent_confirmed = TRUE
                AND consent_recorded_at IS NOT NULL
            )
            OR owner_consent_confirmed = FALSE
        )
);

CREATE INDEX IF NOT EXISTS idx_media_assets_owner
    ON public.media_assets(owner_user_id);

CREATE INDEX IF NOT EXISTS idx_media_assets_type
    ON public.media_assets(media_type);

CREATE INDEX IF NOT EXISTS idx_media_assets_status
    ON public.media_assets(processing_status);

CREATE INDEX IF NOT EXISTS idx_media_assets_expiry
    ON public.media_assets(expires_at)
    WHERE expires_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_media_assets_created
    ON public.media_assets(created_at DESC);


-- ============================================================
-- 2. MEDIA UPLOAD SESSIONS
-- ============================================================

CREATE TABLE IF NOT EXISTS public.media_upload_sessions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    media_id UUID NOT NULL
        REFERENCES public.media_assets(id) ON DELETE RESTRICT,

    owner_user_id UUID NOT NULL
        REFERENCES auth.users(id) ON DELETE RESTRICT,

    upload_token_hash TEXT NOT NULL UNIQUE
        CHECK (upload_token_hash ~ '^[a-fA-F0-9]{64}$'),

    expected_mime_type TEXT NOT NULL,

    expected_file_size_bytes BIGINT NOT NULL
        CHECK (expected_file_size_bytes > 0),

    actual_file_size_bytes BIGINT
        CHECK (
            actual_file_size_bytes IS NULL
            OR actual_file_size_bytes > 0
        ),

    status TEXT NOT NULL DEFAULT 'created'
        CHECK (
            status IN (
                'created',
                'uploading',
                'completed',
                'failed',
                'expired',
                'cancelled'
            )
        ),

    expires_at TIMESTAMPTZ NOT NULL,

    completed_at TIMESTAMPTZ,

    failure_reason TEXT,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT media_upload_completion_check
        CHECK (
            status <> 'completed'
            OR completed_at IS NOT NULL
        )
);

CREATE INDEX IF NOT EXISTS idx_media_upload_sessions_owner
    ON public.media_upload_sessions(owner_user_id);

CREATE INDEX IF NOT EXISTS idx_media_upload_sessions_media
    ON public.media_upload_sessions(media_id);

CREATE INDEX IF NOT EXISTS idx_media_upload_sessions_expiry
    ON public.media_upload_sessions(expires_at);


-- ============================================================
-- 3. MEDIA ATTACHMENTS
-- Connects media to Rewario services.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.media_attachments (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    media_id UUID NOT NULL
        REFERENCES public.media_assets(id) ON DELETE RESTRICT,

    context_type TEXT NOT NULL
        CHECK (
            context_type IN (
                'digital_gift',
                'physical_surprise',
                'gift_circle',
                'corporate_gift'
            )
        ),

    context_id UUID NOT NULL,

    attachment_role TEXT NOT NULL
        CHECK (
            attachment_role IN (
                'sender_voice_greeting',
                'sender_video_greeting',
                'card_audio',
                'card_video',
                'corporate_audio_greeting',
                'corporate_video_greeting',
                'circle_audio_greeting',
                'circle_video_greeting'
            )
        ),

    created_by UUID NOT NULL
        REFERENCES auth.users(id) ON DELETE RESTRICT,

    is_active BOOLEAN NOT NULL DEFAULT TRUE,

    attached_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    detached_at TIMESTAMPTZ,

    metadata JSONB NOT NULL DEFAULT '{}'::JSONB,

    CONSTRAINT media_attachment_detachment_check
        CHECK (
            (is_active = TRUE AND detached_at IS NULL)
            OR
            (is_active = FALSE)
        )
);

CREATE INDEX IF NOT EXISTS idx_media_attachments_media
    ON public.media_attachments(media_id);

CREATE INDEX IF NOT EXISTS idx_media_attachments_context
    ON public.media_attachments(context_type, context_id);

CREATE INDEX IF NOT EXISTS idx_media_attachments_active
    ON public.media_attachments(context_type, context_id)
    WHERE is_active = TRUE;

CREATE UNIQUE INDEX IF NOT EXISTS idx_media_attachment_unique_active_role
    ON public.media_attachments(
        context_type,
        context_id,
        attachment_role
    )
    WHERE is_active = TRUE;


-- ============================================================
-- 4. MEDIA ACCESS GRANTS
-- Supports recipient playback and physical-card QR access.
-- Stores token hashes, never raw tokens.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.media_access_grants (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    context_type TEXT NOT NULL
        CHECK (
            context_type IN (
                'digital_gift',
                'physical_surprise',
                'gift_circle',
                'corporate_gift'
            )
        ),

    context_id UUID NOT NULL,

    token_hash TEXT NOT NULL UNIQUE
        CHECK (token_hash ~ '^[a-fA-F0-9]{64}$'),

    access_purpose TEXT NOT NULL
        CHECK (
            access_purpose IN (
                'recipient_playback',
                'physical_card_qr',
                'download'
            )
        ),

    expires_at TIMESTAMPTZ NOT NULL,

    max_uses INTEGER
        CHECK (max_uses IS NULL OR max_uses > 0),

    use_count INTEGER NOT NULL DEFAULT 0
        CHECK (use_count >= 0),

    revoked_at TIMESTAMPTZ,

    created_by UUID
        REFERENCES auth.users(id) ON DELETE SET NULL,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    metadata JSONB NOT NULL DEFAULT '{}'::JSONB
);

CREATE INDEX IF NOT EXISTS idx_media_access_grants_context
    ON public.media_access_grants(context_type, context_id);

CREATE INDEX IF NOT EXISTS idx_media_access_grants_expiry
    ON public.media_access_grants(expires_at);

CREATE INDEX IF NOT EXISTS idx_media_access_grants_active
    ON public.media_access_grants(expires_at)
    WHERE revoked_at IS NULL;


-- ============================================================
-- 5. MEDIA ACCESS EVENTS
-- Records media access and security events.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.media_access_events (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    grant_id UUID
        REFERENCES public.media_access_grants(id) ON DELETE SET NULL,

    media_id UUID
        REFERENCES public.media_assets(id) ON DELETE SET NULL,

    action TEXT NOT NULL
        CHECK (
            action IN (
                'playback',
                'download',
                'qr_scan',
                'access_denied',
                'access_expired',
                'access_revoked'
            )
        ),

    result TEXT NOT NULL DEFAULT 'success'
        CHECK (
            result IN (
                'success',
                'failed',
                'blocked'
            )
        ),

    visitor_fingerprint_hash TEXT
        CHECK (
            visitor_fingerprint_hash IS NULL
            OR visitor_fingerprint_hash ~ '^[a-fA-F0-9]{64}$'
        ),

    user_agent_summary TEXT,

    event_metadata JSONB NOT NULL DEFAULT '{}'::JSONB,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_media_access_events_grant
    ON public.media_access_events(grant_id);

CREATE INDEX IF NOT EXISTS idx_media_access_events_media
    ON public.media_access_events(media_id);

CREATE INDEX IF NOT EXISTS idx_media_access_events_created
    ON public.media_access_events(created_at DESC);


-- ============================================================
-- 6. MEDIA PROCESSING JOBS
-- Supports compression, transcoding and validation.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.media_processing_jobs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    media_id UUID NOT NULL
        REFERENCES public.media_assets(id) ON DELETE RESTRICT,

    job_type TEXT NOT NULL
        CHECK (
            job_type IN (
                'validate',
                'compress_audio',
                'compress_video',
                'transcode_audio',
                'transcode_video',
                'generate_thumbnail',
                'generate_waveform',
                'moderation_scan'
            )
        ),

    status TEXT NOT NULL DEFAULT 'queued'
        CHECK (
            status IN (
                'queued',
                'processing',
                'completed',
                'failed',
                'cancelled'
            )
        ),

    attempts INTEGER NOT NULL DEFAULT 0
        CHECK (attempts >= 0),

    max_attempts INTEGER NOT NULL DEFAULT 3
        CHECK (max_attempts > 0),

    input_metadata JSONB NOT NULL DEFAULT '{}'::JSONB,
    output_metadata JSONB NOT NULL DEFAULT '{}'::JSONB,

    error_message TEXT,

    started_at TIMESTAMPTZ,
    completed_at TIMESTAMPTZ,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT media_job_attempts_check
        CHECK (attempts <= max_attempts)
);

CREATE INDEX IF NOT EXISTS idx_media_processing_jobs_media
    ON public.media_processing_jobs(media_id);

CREATE INDEX IF NOT EXISTS idx_media_processing_jobs_status
    ON public.media_processing_jobs(status, created_at);


-- ============================================================
-- 7. UPDATED_AT TRIGGERS
-- ============================================================

DROP TRIGGER IF EXISTS set_media_assets_updated_at
    ON public.media_assets;

CREATE TRIGGER set_media_assets_updated_at
BEFORE UPDATE ON public.media_assets
FOR EACH ROW
EXECUTE FUNCTION private.set_updated_at();


DROP TRIGGER IF EXISTS set_media_upload_sessions_updated_at
    ON public.media_upload_sessions;

CREATE TRIGGER set_media_upload_sessions_updated_at
BEFORE UPDATE ON public.media_upload_sessions
FOR EACH ROW
EXECUTE FUNCTION private.set_updated_at();


DROP TRIGGER IF EXISTS set_media_processing_jobs_updated_at
    ON public.media_processing_jobs;

CREATE TRIGGER set_media_processing_jobs_updated_at
BEFORE UPDATE ON public.media_processing_jobs
FOR EACH ROW
EXECUTE FUNCTION private.set_updated_at();


-- ============================================================
-- 8. ROW LEVEL SECURITY
-- All access is mediated by trusted backend functions.
-- ============================================================

ALTER TABLE public.media_assets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.media_upload_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.media_attachments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.media_access_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.media_access_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.media_processing_jobs ENABLE ROW LEVEL SECURITY;


-- Remove direct client privileges.

REVOKE ALL ON TABLE public.media_assets
    FROM PUBLIC, anon, authenticated;

REVOKE ALL ON TABLE public.media_upload_sessions
    FROM PUBLIC, anon, authenticated;

REVOKE ALL ON TABLE public.media_attachments
    FROM PUBLIC, anon, authenticated;

REVOKE ALL ON TABLE public.media_access_grants
    FROM PUBLIC, anon, authenticated;

REVOKE ALL ON TABLE public.media_access_events
    FROM PUBLIC, anon, authenticated;

REVOKE ALL ON TABLE public.media_processing_jobs
    FROM PUBLIC, anon, authenticated;


-- Backend service access.

GRANT SELECT, INSERT, UPDATE, DELETE
    ON TABLE public.media_assets
    TO service_role;

GRANT SELECT, INSERT, UPDATE, DELETE
    ON TABLE public.media_upload_sessions
    TO service_role;

GRANT SELECT, INSERT, UPDATE, DELETE
    ON TABLE public.media_attachments
    TO service_role;

GRANT SELECT, INSERT, UPDATE, DELETE
    ON TABLE public.media_access_grants
    TO service_role;

GRANT SELECT, INSERT
    ON TABLE public.media_access_events
    TO service_role;

GRANT SELECT, INSERT, UPDATE, DELETE
    ON TABLE public.media_processing_jobs
    TO service_role;


-- ============================================================
-- 9. TABLE DOCUMENTATION
-- ============================================================

COMMENT ON TABLE public.media_assets IS
'Rewario shared Media Studio metadata. Audio and video binaries remain in private object storage.';

COMMENT ON TABLE public.media_upload_sessions IS
'Tracks temporary, secure upload sessions. Raw upload tokens and signed upload URLs must never be stored.';

COMMENT ON TABLE public.media_attachments IS
'Associates sender-created audio and video greetings with Rewario service records.';

COMMENT ON TABLE public.media_access_grants IS
'Stores hashed, expiring access credentials for recipient playback and physical-card QR experiences.';

COMMENT ON TABLE public.media_access_events IS
'Auditable history of recipient media playback, downloads and denied access.';

COMMENT ON TABLE public.media_processing_jobs IS
'Tracks server-side media validation, compression, transcoding and moderation jobs.';


-- ============================================================
-- END OF MIGRATION 010
-- ============================================================



-- ============================================================
-- REWARIO
-- STAGE 9.8.11
-- GIFT CIRCLES AND COLLABORATIVE GIFTING
-- Migration: 011_gift_circles.sql
-- ============================================================

-- ============================================================
-- 1. GIFT CIRCLES
-- ============================================================

CREATE TABLE IF NOT EXISTS public.gift_circles (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    circle_reference TEXT NOT NULL UNIQUE,

    organiser_user_id UUID NOT NULL
        REFERENCES auth.users(id) ON DELETE RESTRICT,

    title TEXT NOT NULL
        CHECK (
            LENGTH(TRIM(title)) BETWEEN 3 AND 150
        ),

    description TEXT,

    circle_type TEXT NOT NULL DEFAULT 'digital_gift'
        CHECK (
            circle_type IN (
                'digital_gift',
                'physical_surprise',
                'corporate_gift',
                'custom'
            )
        ),

    currency_code CHAR(3) NOT NULL
        REFERENCES public.currencies(currency_code),

    target_amount_minor BIGINT NOT NULL
        CHECK (target_amount_minor > 0),

    minimum_contribution_minor BIGINT
        CHECK (
            minimum_contribution_minor IS NULL
            OR minimum_contribution_minor > 0
        ),

    maximum_contribution_minor BIGINT
        CHECK (
            maximum_contribution_minor IS NULL
            OR maximum_contribution_minor > 0
        ),

    allow_custom_contributions BOOLEAN NOT NULL DEFAULT TRUE,

    allow_anonymous_contributions BOOLEAN NOT NULL DEFAULT TRUE,

    allow_guest_contributions BOOLEAN NOT NULL DEFAULT TRUE,

    contributor_message_enabled BOOLEAN NOT NULL DEFAULT TRUE,

    show_contributor_names BOOLEAN NOT NULL DEFAULT TRUE,

    maximum_contributors INTEGER
        CHECK (
            maximum_contributors IS NULL
            OR maximum_contributors > 0
        ),

    recipient_name TEXT,

    recipient_email TEXT,

    recipient_phone TEXT,

    recipient_whatsapp TEXT,

    recipient_message TEXT,

    recipient_visibility TEXT NOT NULL DEFAULT 'hidden_until_reveal'
        CHECK (
            recipient_visibility IN (
                'hidden_until_reveal',
                'visible_to_organiser',
                'visible_to_contributors'
            )
        ),

    privacy_mode TEXT NOT NULL DEFAULT 'standard'
        CHECK (
            privacy_mode IN (
                'standard',
                'private',
                'anonymous'
            )
        ),

    status TEXT NOT NULL DEFAULT 'draft'
        CHECK (
            status IN (
                'draft',
                'open',
                'paused',
                'target_reached',
                'closing',
                'completed',
                'cancelled',
                'expired',
                'refunded'
            )
        ),

    invitation_code TEXT UNIQUE,

    invitation_enabled BOOLEAN NOT NULL DEFAULT TRUE,

    starts_at TIMESTAMPTZ,

    deadline_at TIMESTAMPTZ,

    target_reached_at TIMESTAMPTZ,

    completed_at TIMESTAMPTZ,

    cancelled_at TIMESTAMPTZ,

    final_digital_gift_id UUID
        REFERENCES public.digital_gifts(id) ON DELETE RESTRICT,

    final_gift_created_at TIMESTAMPTZ,

    settings JSONB NOT NULL DEFAULT '{}'::JSONB,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT gift_circle_contribution_limits_check
        CHECK (
            minimum_contribution_minor IS NULL
            OR maximum_contribution_minor IS NULL
            OR minimum_contribution_minor <= maximum_contribution_minor
        ),

    CONSTRAINT gift_circle_deadline_check
        CHECK (
            deadline_at IS NULL
            OR starts_at IS NULL
            OR deadline_at > starts_at
        ),

    CONSTRAINT gift_circle_completion_check
        CHECK (
            status <> 'completed'
            OR completed_at IS NOT NULL
        ),

    CONSTRAINT gift_circle_cancelled_check
        CHECK (
            status <> 'cancelled'
            OR cancelled_at IS NOT NULL
        )
);

CREATE INDEX IF NOT EXISTS idx_gift_circles_organiser
    ON public.gift_circles(organiser_user_id);

CREATE INDEX IF NOT EXISTS idx_gift_circles_status
    ON public.gift_circles(status);

CREATE INDEX IF NOT EXISTS idx_gift_circles_deadline
    ON public.gift_circles(deadline_at);

CREATE INDEX IF NOT EXISTS idx_gift_circles_created
    ON public.gift_circles(created_at DESC);

CREATE INDEX IF NOT EXISTS idx_gift_circles_final_gift
    ON public.gift_circles(final_digital_gift_id)
    WHERE final_digital_gift_id IS NOT NULL;


-- ============================================================
-- 2. GIFT CIRCLE MEMBERS
-- Organisers, invited participants and contributors.
-- Supports registered users and guests.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.gift_circle_members (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    circle_id UUID NOT NULL
        REFERENCES public.gift_circles(id) ON DELETE RESTRICT,

    user_id UUID
        REFERENCES auth.users(id) ON DELETE SET NULL,

    full_name TEXT,

    email TEXT,

    phone TEXT,

    whatsapp_number TEXT,

    member_role TEXT NOT NULL DEFAULT 'contributor'
        CHECK (
            member_role IN (
                'organiser',
                'co_organiser',
                'contributor'
            )
        ),

    membership_status TEXT NOT NULL DEFAULT 'invited'
        CHECK (
            membership_status IN (
                'invited',
                'accepted',
                'declined',
                'contributing',
                'completed',
                'removed'
            )
        ),

    invitation_sent_at TIMESTAMPTZ,

    invitation_accepted_at TIMESTAMPTZ,

    last_activity_at TIMESTAMPTZ,

    is_anonymous BOOLEAN NOT NULL DEFAULT FALSE,

    show_name_to_recipient BOOLEAN NOT NULL DEFAULT TRUE,

    show_name_to_other_contributors BOOLEAN NOT NULL DEFAULT TRUE,

    can_invite_others BOOLEAN NOT NULL DEFAULT FALSE,

    can_view_contribution_totals BOOLEAN NOT NULL DEFAULT TRUE,

    can_manage_circle BOOLEAN NOT NULL DEFAULT FALSE,

    joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    metadata JSONB NOT NULL DEFAULT '{}'::JSONB
);

CREATE INDEX IF NOT EXISTS idx_gift_circle_members_circle
    ON public.gift_circle_members(circle_id);

CREATE INDEX IF NOT EXISTS idx_gift_circle_members_user
    ON public.gift_circle_members(user_id);

CREATE INDEX IF NOT EXISTS idx_gift_circle_members_status
    ON public.gift_circle_members(membership_status);

CREATE UNIQUE INDEX IF NOT EXISTS idx_gift_circle_member_registered_user
    ON public.gift_circle_members(circle_id, user_id)
    WHERE user_id IS NOT NULL;


-- ============================================================
-- 3. GIFT CIRCLE INVITATIONS
-- Stores invitation metadata and hashed invitation tokens.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.gift_circle_invitations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    circle_id UUID NOT NULL
        REFERENCES public.gift_circles(id) ON DELETE RESTRICT,

    member_id UUID
        REFERENCES public.gift_circle_members(id) ON DELETE SET NULL,

    invited_by UUID NOT NULL
        REFERENCES auth.users(id) ON DELETE RESTRICT,

    invitation_token_hash TEXT NOT NULL UNIQUE
        CHECK (
            invitation_token_hash ~ '^[a-fA-F0-9]{64}$'
        ),

    delivery_channel TEXT NOT NULL
        CHECK (
            delivery_channel IN (
                'whatsapp',
                'sms',
                'email',
                'share_link',
                'other'
            )
        ),

    recipient_email TEXT,

    recipient_phone TEXT,

    status TEXT NOT NULL DEFAULT 'pending'
        CHECK (
            status IN (
                'pending',
                'sent',
                'accepted',
                'declined',
                'expired',
                'revoked',
                'failed'
            )
        ),

    sent_at TIMESTAMPTZ,

    accepted_at TIMESTAMPTZ,

    expires_at TIMESTAMPTZ NOT NULL,

    revoked_at TIMESTAMPTZ,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    metadata JSONB NOT NULL DEFAULT '{}'::JSONB
);

CREATE INDEX IF NOT EXISTS idx_gift_circle_invitations_circle
    ON public.gift_circle_invitations(circle_id);

CREATE INDEX IF NOT EXISTS idx_gift_circle_invitations_member
    ON public.gift_circle_invitations(member_id);

CREATE INDEX IF NOT EXISTS idx_gift_circle_invitations_status
    ON public.gift_circle_invitations(status);

CREATE INDEX IF NOT EXISTS idx_gift_circle_invitations_expiry
    ON public.gift_circle_invitations(expires_at);


-- ============================================================
-- 4. GIFT CIRCLE CONTRIBUTIONS
-- Records each individual contribution.
-- Only verified successful payments count towards funding.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.gift_circle_contributions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    circle_id UUID NOT NULL
        REFERENCES public.gift_circles(id) ON DELETE RESTRICT,

    member_id UUID NOT NULL
        REFERENCES public.gift_circle_members(id) ON DELETE RESTRICT,

    payment_transaction_id UUID
        REFERENCES public.payment_transactions(id) ON DELETE RESTRICT,

    contribution_reference TEXT NOT NULL UNIQUE,

    amount_minor BIGINT NOT NULL
        CHECK (amount_minor > 0),

    currency_code CHAR(3) NOT NULL
        REFERENCES public.currencies(currency_code),

    status TEXT NOT NULL DEFAULT 'pending'
        CHECK (
            status IN (
                'pending',
                'paid',
                'failed',
                'partially_refunded',
                'refunded',
                'cancelled'
            )
        ),

    is_anonymous BOOLEAN NOT NULL DEFAULT FALSE,

    contributor_message TEXT,

    payment_verified_at TIMESTAMPTZ,

    refunded_amount_minor BIGINT NOT NULL DEFAULT 0
        CHECK (refunded_amount_minor >= 0),

    refunded_at TIMESTAMPTZ,

    idempotency_key TEXT NOT NULL UNIQUE,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    metadata JSONB NOT NULL DEFAULT '{}'::JSONB,

    CONSTRAINT gift_circle_contribution_refund_check
        CHECK (
            refunded_amount_minor <= amount_minor
        ),

    CONSTRAINT gift_circle_contribution_currency_check
        CHECK (
            refunded_amount_minor = 0
            OR status IN ('partially_refunded', 'refunded')
        ),

    CONSTRAINT gift_circle_contribution_payment_check
        CHECK (
            status <> 'paid'
            OR (
                payment_transaction_id IS NOT NULL
                AND payment_verified_at IS NOT NULL
            )
        ),

    CONSTRAINT gift_circle_contribution_refunded_check
        CHECK (
            status <> 'refunded'
            OR refunded_amount_minor = amount_minor
        )
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_gift_circle_contribution_payment
    ON public.gift_circle_contributions(payment_transaction_id)
    WHERE payment_transaction_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_gift_circle_contributions_circle
    ON public.gift_circle_contributions(circle_id);

CREATE INDEX IF NOT EXISTS idx_gift_circle_contributions_member
    ON public.gift_circle_contributions(member_id);

CREATE INDEX IF NOT EXISTS idx_gift_circle_contributions_status
    ON public.gift_circle_contributions(status);

CREATE INDEX IF NOT EXISTS idx_gift_circle_contributions_created
    ON public.gift_circle_contributions(created_at DESC);


-- ============================================================
-- 5. GIFT CIRCLE CONTRIBUTION EVENTS
-- Provides an auditable history of contribution changes.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.gift_circle_contribution_events (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    contribution_id UUID NOT NULL
        REFERENCES public.gift_circle_contributions(id) ON DELETE RESTRICT,

    event_type TEXT NOT NULL
        CHECK (
            event_type IN (
                'created',
                'payment_initiated',
                'payment_confirmed',
                'payment_failed',
                'refund_initiated',
                'refund_completed',
                'refund_failed',
                'cancelled',
                'adjustment'
            )
        ),

    previous_status TEXT,

    new_status TEXT,

    amount_minor BIGINT,

    actor_user_id UUID
        REFERENCES auth.users(id) ON DELETE SET NULL,

    event_reference TEXT,

    event_metadata JSONB NOT NULL DEFAULT '{}'::JSONB,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_gift_circle_contribution_events_contribution
    ON public.gift_circle_contribution_events(contribution_id);

CREATE INDEX IF NOT EXISTS idx_gift_circle_contribution_events_created
    ON public.gift_circle_contribution_events(created_at DESC);


-- ============================================================
-- 6. GIFT CIRCLE MESSAGES
-- Personal messages from contributors for the recipient.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.gift_circle_messages (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    circle_id UUID NOT NULL
        REFERENCES public.gift_circles(id) ON DELETE RESTRICT,

    member_id UUID NOT NULL
        REFERENCES public.gift_circle_members(id) ON DELETE RESTRICT,

    message_text TEXT NOT NULL
        CHECK (
            LENGTH(TRIM(message_text)) BETWEEN 1 AND 5000
        ),

    display_name TEXT,

    is_anonymous BOOLEAN NOT NULL DEFAULT FALSE,

    visibility TEXT NOT NULL DEFAULT 'recipient_reveal'
        CHECK (
            visibility IN (
                'recipient_reveal',
                'contributors_and_recipient',
                'organiser_only'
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

    is_featured BOOLEAN NOT NULL DEFAULT FALSE,

    submitted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    moderated_at TIMESTAMPTZ,

    moderated_by UUID
        REFERENCES auth.users(id) ON DELETE SET NULL,

    metadata JSONB NOT NULL DEFAULT '{}'::JSONB
);

CREATE INDEX IF NOT EXISTS idx_gift_circle_messages_circle
    ON public.gift_circle_messages(circle_id);

CREATE INDEX IF NOT EXISTS idx_gift_circle_messages_member
    ON public.gift_circle_messages(member_id);

CREATE INDEX IF NOT EXISTS idx_gift_circle_messages_moderation
    ON public.gift_circle_messages(moderation_status);


-- ============================================================
-- 7. GIFT CIRCLE EVENTS
-- Records the lifecycle of each collaborative gifting circle.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.gift_circle_events (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    circle_id UUID NOT NULL
        REFERENCES public.gift_circles(id) ON DELETE RESTRICT,

    event_type TEXT NOT NULL
        CHECK (
            event_type IN (
                'created',
                'opened',
                'paused',
                'resumed',
                'invitation_sent',
                'member_joined',
                'member_left',
                'contribution_received',
                'target_reached',
                'deadline_changed',
                'completed',
                'gift_created',
                'cancelled',
                'expired',
                'refunded',
                'settings_updated'
            )
        ),

    previous_status TEXT,

    new_status TEXT,

    actor_user_id UUID
        REFERENCES auth.users(id) ON DELETE SET NULL,

    related_member_id UUID
        REFERENCES public.gift_circle_members(id) ON DELETE SET NULL,

    related_contribution_id UUID
        REFERENCES public.gift_circle_contributions(id) ON DELETE SET NULL,

    event_description TEXT,

    event_metadata JSONB NOT NULL DEFAULT '{}'::JSONB,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_gift_circle_events_circle
    ON public.gift_circle_events(circle_id);

CREATE INDEX IF NOT EXISTS idx_gift_circle_events_type
    ON public.gift_circle_events(event_type);

CREATE INDEX IF NOT EXISTS idx_gift_circle_events_created
    ON public.gift_circle_events(created_at DESC);


-- ============================================================
-- 8. AUTOMATIC UPDATED_AT TRIGGERS
-- ============================================================

DROP TRIGGER IF EXISTS set_gift_circles_updated_at
    ON public.gift_circles;

CREATE TRIGGER set_gift_circles_updated_at
BEFORE UPDATE ON public.gift_circles
FOR EACH ROW
EXECUTE FUNCTION private.set_updated_at();


DROP TRIGGER IF EXISTS set_gift_circle_members_updated_at
    ON public.gift_circle_members;

CREATE TRIGGER set_gift_circle_members_updated_at
BEFORE UPDATE ON public.gift_circle_members
FOR EACH ROW
EXECUTE FUNCTION private.set_updated_at();


DROP TRIGGER IF EXISTS set_gift_circle_contributions_updated_at
    ON public.gift_circle_contributions;

CREATE TRIGGER set_gift_circle_contributions_updated_at
BEFORE UPDATE ON public.gift_circle_contributions
FOR EACH ROW
EXECUTE FUNCTION private.set_updated_at();


-- ============================================================
-- 9. ROW LEVEL SECURITY
-- All writes and sensitive reads are mediated by backend
-- functions that validate circle membership and permissions.
-- ============================================================

ALTER TABLE public.gift_circles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.gift_circle_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.gift_circle_invitations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.gift_circle_contributions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.gift_circle_contribution_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.gift_circle_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.gift_circle_events ENABLE ROW LEVEL SECURITY;


-- Revoke direct client access.

REVOKE ALL ON TABLE public.gift_circles
    FROM PUBLIC, anon, authenticated;

REVOKE ALL ON TABLE public.gift_circle_members
    FROM PUBLIC, anon, authenticated;

REVOKE ALL ON TABLE public.gift_circle_invitations
    FROM PUBLIC, anon, authenticated;

REVOKE ALL ON TABLE public.gift_circle_contributions
    FROM PUBLIC, anon, authenticated;

REVOKE ALL ON TABLE public.gift_circle_contribution_events
    FROM PUBLIC, anon, authenticated;

REVOKE ALL ON TABLE public.gift_circle_messages
    FROM PUBLIC, anon, authenticated;

REVOKE ALL ON TABLE public.gift_circle_events
    FROM PUBLIC, anon, authenticated;


-- Backend service access.

GRANT SELECT, INSERT, UPDATE, DELETE
    ON TABLE public.gift_circles
    TO service_role;

GRANT SELECT, INSERT, UPDATE, DELETE
    ON TABLE public.gift_circle_members
    TO service_role;

GRANT SELECT, INSERT, UPDATE, DELETE
    ON TABLE public.gift_circle_invitations
    TO service_role;

GRANT SELECT, INSERT, UPDATE, DELETE
    ON TABLE public.gift_circle_contributions
    TO service_role;

GRANT SELECT, INSERT
    ON TABLE public.gift_circle_contribution_events
    TO service_role;

GRANT SELECT, INSERT, UPDATE, DELETE
    ON TABLE public.gift_circle_messages
    TO service_role;

GRANT SELECT, INSERT
    ON TABLE public.gift_circle_events
    TO service_role;


-- ============================================================
-- 10. TABLE DOCUMENTATION
-- ============================================================

COMMENT ON TABLE public.gift_circles IS
'Rewario collaborative gifting circles, including organisers, funding targets, deadlines and final gift associations.';

COMMENT ON TABLE public.gift_circle_members IS
'Registered and guest participants belonging to a Rewario Gift Circle.';

COMMENT ON TABLE public.gift_circle_invitations IS
'Secure invitation records using hashed invitation tokens.';

COMMENT ON TABLE public.gift_circle_contributions IS
'Individual financial contributions to a Gift Circle, linked to verified payment transactions.';

COMMENT ON TABLE public.gift_circle_contribution_events IS
'Append-only application event history for individual Gift Circle contributions.';

COMMENT ON TABLE public.gift_circle_messages IS
'Personal contributor messages intended for the recipient or other authorised circle participants.';

COMMENT ON TABLE public.gift_circle_events IS
'Audit-friendly lifecycle history for Rewario Gift Circles.';


-- ============================================================
-- END OF MIGRATION 011
-- ============================================================


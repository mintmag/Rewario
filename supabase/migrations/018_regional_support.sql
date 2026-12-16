
-- ============================================================
-- REWARIO
-- STAGE 9.8.18
-- REGIONAL SUPPORT, COUNTRY AND STATE ADMINISTRATION
-- File: 018_regional_support.sql
-- ============================================================


-- ============================================================
-- 1. REGIONAL OPERATING SETTINGS
-- One record per configured country/region.
-- Location codes are validated against migration 004
-- by trusted backend operations.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.regional_operating_settings (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    country_code CHAR(2) NOT NULL,

    state_code TEXT,
    city_code TEXT,

    region_name TEXT NOT NULL,

    region_scope TEXT NOT NULL
        CHECK (region_scope IN (
            'country',
            'state',
            'city'
        )),

    currency_code CHAR(3) NOT NULL,

    timezone_name TEXT NOT NULL DEFAULT 'Africa/Lagos',

    default_language_code TEXT NOT NULL DEFAULT 'en',

    support_enabled BOOLEAN NOT NULL DEFAULT TRUE,

    services_enabled BOOLEAN NOT NULL DEFAULT TRUE,

    regional_settings JSONB NOT NULL DEFAULT '{}'::JSONB,

    region_status TEXT NOT NULL DEFAULT 'active'
        CHECK (region_status IN (
            'draft',
            'active',
            'paused',
            'inactive'
        )),

    created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT regional_settings_scope_valid
        CHECK (
            (region_scope = 'country'
                AND state_code IS NULL
                AND city_code IS NULL)
            OR
            (region_scope = 'state'
                AND state_code IS NOT NULL
                AND city_code IS NULL)
            OR
            (region_scope = 'city'
                AND state_code IS NOT NULL
                AND city_code IS NOT NULL)
        )
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_regional_settings_country
ON public.regional_operating_settings(country_code)
WHERE region_scope = 'country';

CREATE UNIQUE INDEX IF NOT EXISTS uq_regional_settings_state
ON public.regional_operating_settings(country_code, state_code)
WHERE region_scope = 'state';

CREATE UNIQUE INDEX IF NOT EXISTS uq_regional_settings_city
ON public.regional_operating_settings(
    country_code,
    state_code,
    city_code
)
WHERE region_scope = 'city';

CREATE INDEX IF NOT EXISTS idx_regional_settings_status
ON public.regional_operating_settings(region_status, support_enabled);


-- ============================================================
-- 2. REGIONAL SUPPORT CONTACTS
-- Supports WhatsApp, telephone, email and other channels.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.regional_support_contacts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    regional_setting_id UUID
        REFERENCES public.regional_operating_settings(id)
        ON DELETE RESTRICT,

    country_code CHAR(2) NOT NULL,

    state_code TEXT,
    city_code TEXT,

    contact_name TEXT NOT NULL,

    contact_role TEXT,

    channel_type TEXT NOT NULL
        CHECK (channel_type IN (
            'whatsapp',
            'phone',
            'email',
            'website',
            'live_chat',
            'social_media',
            'other'
        )),

    contact_value TEXT NOT NULL,

    display_label TEXT,

    is_primary BOOLEAN NOT NULL DEFAULT FALSE,

    is_public BOOLEAN NOT NULL DEFAULT TRUE,

    is_emergency_contact BOOLEAN NOT NULL DEFAULT FALSE,

    display_order INTEGER NOT NULL DEFAULT 0,

    availability_notes TEXT,

    contact_status TEXT NOT NULL DEFAULT 'active'
        CHECK (contact_status IN (
            'active',
            'paused',
            'inactive'
        )),

    created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_regional_contacts_location
ON public.regional_support_contacts(
    country_code,
    state_code,
    city_code,
    contact_status
);

CREATE INDEX IF NOT EXISTS idx_regional_contacts_channel
ON public.regional_support_contacts(channel_type, is_public);


-- ============================================================
-- 3. REGIONAL SUPPORT TEAMS
-- ============================================================

CREATE TABLE IF NOT EXISTS public.regional_support_teams (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    team_name TEXT NOT NULL,

    team_code TEXT NOT NULL UNIQUE,

    description TEXT,

    country_code CHAR(2),

    state_code TEXT,
    city_code TEXT,

    team_scope TEXT NOT NULL DEFAULT 'global'
        CHECK (team_scope IN (
            'global',
            'country',
            'state',
            'city'
        )),

    team_type TEXT NOT NULL DEFAULT 'customer_support'
        CHECK (team_type IN (
            'customer_support',
            'technical_support',
            'payments_support',
            'gifting_support',
            'delivery_support',
            'merchant_support',
            'partner_support',
            'complaints',
            'other'
        )),

    team_status TEXT NOT NULL DEFAULT 'active'
        CHECK (team_status IN (
            'active',
            'paused',
            'inactive'
        )),

    created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT regional_support_team_scope_valid
        CHECK (
            (team_scope = 'global'
                AND country_code IS NULL
                AND state_code IS NULL
                AND city_code IS NULL)
            OR
            (team_scope = 'country'
                AND country_code IS NOT NULL
                AND state_code IS NULL
                AND city_code IS NULL)
            OR
            (team_scope = 'state'
                AND country_code IS NOT NULL
                AND state_code IS NOT NULL
                AND city_code IS NULL)
            OR
            (team_scope = 'city'
                AND country_code IS NOT NULL
                AND state_code IS NOT NULL
                AND city_code IS NOT NULL)
        )
);

CREATE INDEX IF NOT EXISTS idx_regional_support_teams_scope
ON public.regional_support_teams(
    team_scope,
    country_code,
    state_code,
    city_code
);


-- ============================================================
-- 4. REGIONAL SUPPORT TEAM MEMBERS
-- Membership does not itself grant administrative privileges.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.regional_support_team_members (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    team_id UUID NOT NULL
        REFERENCES public.regional_support_teams(id)
        ON DELETE RESTRICT,

    user_id UUID NOT NULL
        REFERENCES auth.users(id)
        ON DELETE RESTRICT,

    member_role TEXT NOT NULL DEFAULT 'support_agent'
        CHECK (member_role IN (
            'team_lead',
            'support_agent',
            'specialist',
            'observer'
        )),

    member_status TEXT NOT NULL DEFAULT 'active'
        CHECK (member_status IN (
            'active',
            'suspended',
            'removed'
        )),

    joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    UNIQUE (team_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_regional_team_members_user
ON public.regional_support_team_members(user_id, member_status);


-- ============================================================
-- 5. REGIONAL ADMINISTRATIVE ASSIGNMENTS
-- These assignments define geographical scope only.
-- Actual platform permissions must also be checked against
-- the role and permission system from migration 003.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.regional_admin_assignments (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    user_id UUID NOT NULL
        REFERENCES auth.users(id)
        ON DELETE RESTRICT,

    assigned_by UUID NOT NULL
        REFERENCES auth.users(id)
        ON DELETE RESTRICT,

    assignment_name TEXT NOT NULL,

    administrative_scope TEXT NOT NULL
        CHECK (administrative_scope IN (
            'country',
            'state',
            'city'
        )),

    country_code CHAR(2) NOT NULL,

    state_code TEXT,
    city_code TEXT,

    assignment_status TEXT NOT NULL DEFAULT 'active'
        CHECK (assignment_status IN (
            'pending',
            'active',
            'suspended',
            'revoked',
            'expired'
        )),

    starts_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    expires_at TIMESTAMPTZ,

    assignment_permissions JSONB NOT NULL DEFAULT '{}'::JSONB,

    notes TEXT,

    revoked_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,

    revoked_at TIMESTAMPTZ,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT regional_admin_scope_valid
        CHECK (
            (administrative_scope = 'country'
                AND state_code IS NULL
                AND city_code IS NULL)
            OR
            (administrative_scope = 'state'
                AND state_code IS NOT NULL
                AND city_code IS NULL)
            OR
            (administrative_scope = 'city'
                AND state_code IS NOT NULL
                AND city_code IS NOT NULL)
        ),

    CONSTRAINT regional_admin_expiry_valid
        CHECK (expires_at IS NULL OR expires_at > starts_at)
);

CREATE INDEX IF NOT EXISTS idx_regional_admin_user_status
ON public.regional_admin_assignments(user_id, assignment_status);

CREATE INDEX IF NOT EXISTS idx_regional_admin_location
ON public.regional_admin_assignments(
    country_code,
    state_code,
    city_code,
    assignment_status
);


-- ============================================================
-- 6. REGIONAL SUPPORT OPERATING HOURS
-- Day of week: 0 = Sunday, 6 = Saturday.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.regional_support_hours (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    regional_setting_id UUID NOT NULL
        REFERENCES public.regional_operating_settings(id)
        ON DELETE RESTRICT,

    day_of_week SMALLINT NOT NULL
        CHECK (day_of_week BETWEEN 0 AND 6),

    is_open BOOLEAN NOT NULL DEFAULT TRUE,

    opens_at TIME,
    closes_at TIME,

    break_starts_at TIME,
    break_ends_at TIME,

    timezone_name TEXT NOT NULL DEFAULT 'Africa/Lagos',

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    UNIQUE (regional_setting_id, day_of_week),

    CONSTRAINT regional_support_hours_valid
        CHECK (
            (
                is_open = FALSE
                AND opens_at IS NULL
                AND closes_at IS NULL
            )
            OR
            (
                is_open = TRUE
                AND opens_at IS NOT NULL
                AND closes_at IS NOT NULL
                AND opens_at < closes_at
            )
        ),

    CONSTRAINT regional_support_break_valid
        CHECK (
            (
                break_starts_at IS NULL
                AND break_ends_at IS NULL
            )
            OR
            (
                break_starts_at IS NOT NULL
                AND break_ends_at IS NOT NULL
                AND break_starts_at < break_ends_at
            )
        )
);

CREATE INDEX IF NOT EXISTS idx_regional_support_hours_region
ON public.regional_support_hours(regional_setting_id, day_of_week);


-- ============================================================
-- 7. REGIONAL SUPPORT HOLIDAYS AND CLOSURES
-- ============================================================

CREATE TABLE IF NOT EXISTS public.regional_support_holidays (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    country_code CHAR(2) NOT NULL,

    state_code TEXT,
    city_code TEXT,

    holiday_name TEXT NOT NULL,

    holiday_date DATE NOT NULL,

    closure_type TEXT NOT NULL DEFAULT 'full_day'
        CHECK (closure_type IN (
            'full_day',
            'reduced_hours',
            'special_hours'
        )),

    opens_at TIME,
    closes_at TIME,

    description TEXT,

    holiday_status TEXT NOT NULL DEFAULT 'active'
        CHECK (holiday_status IN (
            'active',
            'cancelled'
        )),

    created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT regional_holiday_hours_valid
        CHECK (
            (
                closure_type = 'full_day'
                AND opens_at IS NULL
                AND closes_at IS NULL
            )
            OR
            (
                closure_type IN ('reduced_hours', 'special_hours')
                AND opens_at IS NOT NULL
                AND closes_at IS NOT NULL
                AND opens_at < closes_at
            )
        )
);

CREATE INDEX IF NOT EXISTS idx_regional_support_holidays_date
ON public.regional_support_holidays(
    country_code,
    state_code,
    city_code,
    holiday_date
);


-- ============================================================
-- 8. SUPPORT TICKETS
-- Supports registered and permitted guest enquiries.
-- Sensitive operational details remain backend-controlled.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.support_tickets (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    ticket_reference TEXT NOT NULL UNIQUE,

    user_id UUID REFERENCES auth.users(id) ON DELETE RESTRICT,

    country_code CHAR(2),

    state_code TEXT,
    city_code TEXT,

    customer_name TEXT,

    customer_email TEXT,

    customer_phone TEXT,

    preferred_contact_channel TEXT
        CHECK (
            preferred_contact_channel IS NULL
            OR preferred_contact_channel IN (
                'whatsapp',
                'phone',
                'email',
                'in_app',
                'other'
            )
        ),

    ticket_category TEXT NOT NULL
        CHECK (ticket_category IN (
            'account',
            'payments',
            'digital_gifts',
            'physical_surprises',
            'marketplace',
            'delivery',
            'rewards',
            'referrals',
            'travel',
            'mobility',
            'merchant',
            'partner',
            'technical',
            'complaint',
            'suggestion',
            'other'
        )),

    subject TEXT NOT NULL,

    initial_message TEXT NOT NULL,

    priority TEXT NOT NULL DEFAULT 'normal'
        CHECK (priority IN (
            'low',
            'normal',
            'high',
            'urgent',
            'critical'
        )),

    ticket_status TEXT NOT NULL DEFAULT 'open'
        CHECK (ticket_status IN (
            'open',
            'assigned',
            'in_progress',
            'waiting_for_customer',
            'waiting_for_internal_team',
            'escalated',
            'resolved',
            'closed',
            'reopened',
            'cancelled'
        )),

    visibility TEXT NOT NULL DEFAULT 'customer_support'
        CHECK (visibility IN (
            'customer_support',
            'restricted',
            'internal'
        )),

    related_entity_type TEXT,
    related_entity_id UUID,

    source_channel TEXT NOT NULL DEFAULT 'in_app'
        CHECK (source_channel IN (
            'in_app',
            'website',
            'whatsapp',
            'email',
            'phone',
            'admin_created',
            'other'
        )),

    regional_setting_id UUID
        REFERENCES public.regional_operating_settings(id)
        ON DELETE SET NULL,

    assigned_team_id UUID
        REFERENCES public.regional_support_teams(id)
        ON DELETE SET NULL,

    first_response_at TIMESTAMPTZ,

    last_customer_response_at TIMESTAMPTZ,

    last_agent_response_at TIMESTAMPTZ,

    resolved_at TIMESTAMPTZ,
    closed_at TIMESTAMPTZ,

    satisfaction_rating SMALLINT
        CHECK (
            satisfaction_rating IS NULL
            OR satisfaction_rating BETWEEN 1 AND 5
        ),

    satisfaction_feedback TEXT,

    ticket_metadata JSONB NOT NULL DEFAULT '{}'::JSONB,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_support_tickets_user
ON public.support_tickets(user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_support_tickets_status_priority
ON public.support_tickets(ticket_status, priority, created_at);

CREATE INDEX IF NOT EXISTS idx_support_tickets_region
ON public.support_tickets(country_code, state_code, city_code);

CREATE INDEX IF NOT EXISTS idx_support_tickets_team
ON public.support_tickets(assigned_team_id, ticket_status);


-- ============================================================
-- 9. SUPPORT TICKET ASSIGNMENTS
-- Preserves assignment history.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.support_ticket_assignments (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    ticket_id UUID NOT NULL
        REFERENCES public.support_tickets(id)
        ON DELETE RESTRICT,

    assigned_user_id UUID
        REFERENCES auth.users(id)
        ON DELETE RESTRICT,

    assigned_team_id UUID
        REFERENCES public.regional_support_teams(id)
        ON DELETE RESTRICT,

    assigned_by UUID
        REFERENCES auth.users(id)
        ON DELETE SET NULL,

    assignment_status TEXT NOT NULL DEFAULT 'active'
        CHECK (assignment_status IN (
            'active',
            'completed',
            'reassigned',
            'cancelled'
        )),

    assignment_note TEXT,

    assigned_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    completed_at TIMESTAMPTZ,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT support_assignment_target_required
        CHECK (
            assigned_user_id IS NOT NULL
            OR assigned_team_id IS NOT NULL
        )
);

CREATE INDEX IF NOT EXISTS idx_support_ticket_assignments_ticket
ON public.support_ticket_assignments(ticket_id, assigned_at DESC);

CREATE INDEX IF NOT EXISTS idx_support_ticket_assignments_user
ON public.support_ticket_assignments(assigned_user_id, assignment_status);


-- ============================================================
-- 10. SUPPORT TICKET MESSAGES
-- Internal notes are not visible to customers.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.support_ticket_messages (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    ticket_id UUID NOT NULL
        REFERENCES public.support_tickets(id)
        ON DELETE RESTRICT,

    sender_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,

    sender_type TEXT NOT NULL
        CHECK (sender_type IN (
            'customer',
            'support_agent',
            'administrator',
            'system'
        )),

    message_type TEXT NOT NULL DEFAULT 'text'
        CHECK (message_type IN (
            'text',
            'attachment',
            'system_notice',
            'status_update'
        )),

    message_body TEXT,

    is_internal_note BOOLEAN NOT NULL DEFAULT FALSE,

    attachment_metadata JSONB NOT NULL DEFAULT '[]'::JSONB,

    delivery_channel TEXT
        CHECK (
            delivery_channel IS NULL
            OR delivery_channel IN (
                'in_app',
                'whatsapp',
                'email',
                'sms',
                'other'
            )
        ),

    external_message_reference TEXT,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT support_message_body_required
        CHECK (
            message_type <> 'text'
            OR (
                message_body IS NOT NULL
                AND LENGTH(BTRIM(message_body)) > 0
            )
        )
);

CREATE INDEX IF NOT EXISTS idx_support_ticket_messages_ticket
ON public.support_ticket_messages(ticket_id, created_at);


-- ============================================================
-- 11. SUPPORT TICKET EVENTS
-- Tracks status changes, escalations and other actions.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.support_ticket_events (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    ticket_id UUID NOT NULL
        REFERENCES public.support_tickets(id)
        ON DELETE RESTRICT,

    event_type TEXT NOT NULL
        CHECK (event_type IN (
            'ticket_created',
            'ticket_assigned',
            'ticket_reassigned',
            'status_changed',
            'priority_changed',
            'customer_replied',
            'agent_replied',
            'internal_note_added',
            'escalated',
            'resolved',
            'closed',
            'reopened',
            'rating_submitted',
            'other'
        )),

    previous_value JSONB,
    new_value JSONB,

    event_description TEXT,

    actor_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,

    event_metadata JSONB NOT NULL DEFAULT '{}'::JSONB,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_support_ticket_events_ticket
ON public.support_ticket_events(ticket_id, created_at);


-- ============================================================
-- 12. SUPPORT ESCALATION RULES
-- Defines regional and central support escalation settings.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.support_escalation_rules (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    rule_name TEXT NOT NULL,

    rule_code TEXT NOT NULL UNIQUE,

    country_code CHAR(2),

    state_code TEXT,
    city_code TEXT,

    ticket_category TEXT,

    minimum_priority TEXT
        CHECK (
            minimum_priority IS NULL
            OR minimum_priority IN (
                'low',
                'normal',
                'high',
                'urgent',
                'critical'
            )
        ),

    escalation_after_minutes INTEGER NOT NULL DEFAULT 60
        CHECK (escalation_after_minutes > 0),

    escalation_target_type TEXT NOT NULL
        CHECK (escalation_target_type IN (
            'team',
            'administrator',
            'central_support'
        )),

    target_team_id UUID
        REFERENCES public.regional_support_teams(id)
        ON DELETE RESTRICT,

    target_user_id UUID
        REFERENCES auth.users(id)
        ON DELETE RESTRICT,

    escalation_level SMALLINT NOT NULL DEFAULT 1
        CHECK (escalation_level > 0),

    is_active BOOLEAN NOT NULL DEFAULT TRUE,

    rule_configuration JSONB NOT NULL DEFAULT '{}'::JSONB,

    created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT support_escalation_target_valid
        CHECK (
            (
                escalation_target_type = 'team'
                AND target_team_id IS NOT NULL
                AND target_user_id IS NULL
            )
            OR
            (
                escalation_target_type = 'administrator'
                AND target_user_id IS NOT NULL
                AND target_team_id IS NULL
            )
            OR
            (
                escalation_target_type = 'central_support'
                AND target_team_id IS NULL
                AND target_user_id IS NULL
            )
        )
);

CREATE INDEX IF NOT EXISTS idx_support_escalation_rules_active
ON public.support_escalation_rules(is_active, country_code, ticket_category);


-- ============================================================
-- 13. SUPPORT ESCALATION HISTORY
-- ============================================================

CREATE TABLE IF NOT EXISTS public.support_ticket_escalations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    ticket_id UUID NOT NULL
        REFERENCES public.support_tickets(id)
        ON DELETE RESTRICT,

    escalation_rule_id UUID
        REFERENCES public.support_escalation_rules(id)
        ON DELETE SET NULL,

    previous_team_id UUID
        REFERENCES public.regional_support_teams(id)
        ON DELETE SET NULL,

    new_team_id UUID
        REFERENCES public.regional_support_teams(id)
        ON DELETE SET NULL,

    previous_user_id UUID
        REFERENCES auth.users(id)
        ON DELETE SET NULL,

    new_user_id UUID
        REFERENCES auth.users(id)
        ON DELETE SET NULL,

    escalation_level SMALLINT NOT NULL DEFAULT 1
        CHECK (escalation_level > 0),

    escalation_reason TEXT NOT NULL,

    escalated_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,

    escalated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    escalation_metadata JSONB NOT NULL DEFAULT '{}'::JSONB
);

CREATE INDEX IF NOT EXISTS idx_support_ticket_escalations_ticket
ON public.support_ticket_escalations(ticket_id, escalated_at DESC);


-- ============================================================
-- 14. UPDATED-AT TRIGGERS
-- ============================================================

DROP TRIGGER IF EXISTS set_regional_operating_settings_updated_at
ON public.regional_operating_settings;

CREATE TRIGGER set_regional_operating_settings_updated_at
BEFORE UPDATE ON public.regional_operating_settings
FOR EACH ROW
EXECUTE FUNCTION private.set_updated_at();


DROP TRIGGER IF EXISTS set_regional_support_contacts_updated_at
ON public.regional_support_contacts;

CREATE TRIGGER set_regional_support_contacts_updated_at
BEFORE UPDATE ON public.regional_support_contacts
FOR EACH ROW
EXECUTE FUNCTION private.set_updated_at();


DROP TRIGGER IF EXISTS set_regional_support_teams_updated_at
ON public.regional_support_teams;

CREATE TRIGGER set_regional_support_teams_updated_at
BEFORE UPDATE ON public.regional_support_teams
FOR EACH ROW
EXECUTE FUNCTION private.set_updated_at();


DROP TRIGGER IF EXISTS set_regional_support_team_members_updated_at
ON public.regional_support_team_members;

CREATE TRIGGER set_regional_support_team_members_updated_at
BEFORE UPDATE ON public.regional_support_team_members
FOR EACH ROW
EXECUTE FUNCTION private.set_updated_at();


DROP TRIGGER IF EXISTS set_regional_admin_assignments_updated_at
ON public.regional_admin_assignments;

CREATE TRIGGER set_regional_admin_assignments_updated_at
BEFORE UPDATE ON public.regional_admin_assignments
FOR EACH ROW
EXECUTE FUNCTION private.set_updated_at();


DROP TRIGGER IF EXISTS set_regional_support_hours_updated_at
ON public.regional_support_hours;

CREATE TRIGGER set_regional_support_hours_updated_at
BEFORE UPDATE ON public.regional_support_hours
FOR EACH ROW
EXECUTE FUNCTION private.set_updated_at();


DROP TRIGGER IF EXISTS set_regional_support_holidays_updated_at
ON public.regional_support_holidays;

CREATE TRIGGER set_regional_support_holidays_updated_at
BEFORE UPDATE ON public.regional_support_holidays
FOR EACH ROW
EXECUTE FUNCTION private.set_updated_at();


DROP TRIGGER IF EXISTS set_support_tickets_updated_at
ON public.support_tickets;

CREATE TRIGGER set_support_tickets_updated_at
BEFORE UPDATE ON public.support_tickets
FOR EACH ROW
EXECUTE FUNCTION private.set_updated_at();


DROP TRIGGER IF EXISTS set_support_ticket_assignments_updated_at
ON public.support_ticket_assignments;

CREATE TRIGGER set_support_ticket_assignments_updated_at
BEFORE UPDATE ON public.support_ticket_assignments
FOR EACH ROW
EXECUTE FUNCTION private.set_updated_at();


DROP TRIGGER IF EXISTS set_support_escalation_rules_updated_at
ON public.support_escalation_rules;

CREATE TRIGGER set_support_escalation_rules_updated_at
BEFORE UPDATE ON public.support_escalation_rules
FOR EACH ROW
EXECUTE FUNCTION private.set_updated_at();


-- ============================================================
-- 15. ROW LEVEL SECURITY
-- ============================================================

ALTER TABLE public.regional_operating_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.regional_support_contacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.regional_support_teams ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.regional_support_team_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.regional_admin_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.regional_support_hours ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.regional_support_holidays ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.support_tickets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.support_ticket_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.support_ticket_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.support_ticket_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.support_escalation_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.support_ticket_escalations ENABLE ROW LEVEL SECURITY;


-- Public contact directory: only active, explicitly public contacts.

DROP POLICY IF EXISTS regional_contacts_public_read
ON public.regional_support_contacts;

CREATE POLICY regional_contacts_public_read
ON public.regional_support_contacts
FOR SELECT
TO anon, authenticated
USING (
    is_public = TRUE
    AND contact_status = 'active'
);


-- Authenticated users can read active regional operating settings.

DROP POLICY IF EXISTS regional_settings_active_read
ON public.regional_operating_settings;

CREATE POLICY regional_settings_active_read
ON public.regional_operating_settings
FOR SELECT
TO authenticated
USING (region_status = 'active');


-- Authenticated users can read active support hours.

DROP POLICY IF EXISTS regional_hours_read
ON public.regional_support_hours;

CREATE POLICY regional_hours_read
ON public.regional_support_hours
FOR SELECT
TO authenticated
USING (
    EXISTS (
        SELECT 1
        FROM public.regional_operating_settings r
        WHERE r.id = regional_setting_id
          AND r.region_status = 'active'
          AND r.support_enabled = TRUE
    )
);


-- Authenticated users can read active regional holidays.

DROP POLICY IF EXISTS regional_holidays_read
ON public.regional_support_holidays;

CREATE POLICY regional_holidays_read
ON public.regional_support_holidays
FOR SELECT
TO authenticated
USING (holiday_status = 'active');


-- Customers can read their own support tickets.

DROP POLICY IF EXISTS support_tickets_select_own
ON public.support_tickets;

CREATE POLICY support_tickets_select_own
ON public.support_tickets
FOR SELECT
TO authenticated
USING (user_id = (SELECT auth.uid()));


-- Customers can read public messages on their own tickets.

DROP POLICY IF EXISTS support_ticket_messages_select_own
ON public.support_ticket_messages;

CREATE POLICY support_ticket_messages_select_own
ON public.support_ticket_messages
FOR SELECT
TO authenticated
USING (
    is_internal_note = FALSE
    AND EXISTS (
        SELECT 1
        FROM public.support_tickets t
        WHERE t.id = ticket_id
          AND t.user_id = (SELECT auth.uid())
    )
);


-- Customers can read their own ticket event history.
-- Event metadata must not contain internal notes or sensitive staff data.

DROP POLICY IF EXISTS support_ticket_events_select_own
ON public.support_ticket_events;

CREATE POLICY support_ticket_events_select_own
ON public.support_ticket_events
FOR SELECT
TO authenticated
USING (
    EXISTS (
        SELECT 1
        FROM public.support_tickets t
        WHERE t.id = ticket_id
          AND t.user_id = (SELECT auth.uid())
    )
);


-- Team, assignment, admin assignment, escalation and review data
-- remain inaccessible to customers through direct table access.


-- ============================================================
-- 16. PRIVILEGES
-- ============================================================

REVOKE ALL ON TABLE public.regional_operating_settings
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON TABLE public.regional_support_contacts
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON TABLE public.regional_support_teams
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON TABLE public.regional_support_team_members
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON TABLE public.regional_admin_assignments
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON TABLE public.regional_support_hours
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON TABLE public.regional_support_holidays
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON TABLE public.support_tickets
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON TABLE public.support_ticket_assignments
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON TABLE public.support_ticket_messages
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON TABLE public.support_ticket_events
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON TABLE public.support_escalation_rules
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON TABLE public.support_ticket_escalations
FROM PUBLIC, anon, authenticated;


-- Public can read only the public support contact directory.

GRANT SELECT ON TABLE public.regional_support_contacts
TO anon, authenticated;


-- Authenticated customers can read permitted regional information
-- and their own support records through RLS.

GRANT SELECT ON TABLE
    public.regional_operating_settings,
    public.regional_support_hours,
    public.regional_support_holidays,
    public.support_tickets,
    public.support_ticket_messages,
    public.support_ticket_events
TO authenticated;


-- Trusted backend operations manage all regional and support records.

GRANT ALL ON TABLE
    public.regional_operating_settings,
    public.regional_support_contacts,
    public.regional_support_teams,
    public.regional_support_team_members,
    public.regional_admin_assignments,
    public.regional_support_hours,
    public.regional_support_holidays,
    public.support_tickets,
    public.support_ticket_assignments,
    public.support_ticket_messages,
    public.support_ticket_events,
    public.support_escalation_rules,
    public.support_ticket_escalations
TO service_role;


-- ============================================================
-- 17. SECURITY AND DESIGN COMMENTS
-- ============================================================

COMMENT ON TABLE public.regional_operating_settings IS
'Country, state and city operating settings. Location codes must be validated against the location catalogue.';

COMMENT ON TABLE public.regional_support_contacts IS
'Public and internal regional support contact directory. Only explicitly public active contacts are readable without backend privileges.';

COMMENT ON TABLE public.regional_support_team_members IS
'Regional support team membership. Membership does not grant administrative privileges.';

COMMENT ON TABLE public.regional_admin_assignments IS
'Geographical scope assignments for delegated administrators. Actual authority must also be checked against roles and permissions.';

COMMENT ON TABLE public.support_tickets IS
'Customer support cases with regional routing, priority, status and related service references.';

COMMENT ON TABLE public.support_ticket_messages IS
'Customer and internal support conversation history. Internal notes must never be exposed to customers.';

COMMENT ON TABLE public.support_ticket_events IS
'Support ticket lifecycle and action history.';

COMMENT ON TABLE public.support_escalation_rules IS
'Configurable regional and central support escalation rules.';

COMMENT ON TABLE public.support_ticket_escalations IS
'Historical record of support ticket escalations.';


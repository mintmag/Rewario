
-- ============================================================
-- REWARIO
-- STAGE 9.8.16
-- PARTNER SERVICES: TRAVEL, MOBILITY AND INTEGRATIONS
-- Migration: 016_partner_services.sql
--
-- Supports:
-- 1. Partner provider registration
-- 2. Partner agreements and contacts
-- 3. Travel, mobility and other service categories
-- 4. Provider integration configurations
-- 5. Service offers and regional availability
-- 6. Quote requests and provider quotes
-- 7. Customer partner-service orders
-- 8. Provider booking attempts
-- 9. Booking and fulfilment events
-- 10. Provider webhook event processing
--
-- API credentials must be stored in secure secrets,
-- never in these database tables.
-- ============================================================


-- ============================================================
-- SECTION 1: PARTNER SERVICE PROVIDERS
-- ============================================================

create table public.partner_service_providers (
    id uuid primary key default gen_random_uuid(),

    provider_code text not null unique,

    provider_name text not null,

    provider_type text not null
        check (
            provider_type in (
                'airline',
                'travel_agency',
                'hotel',
                'ride_hailing',
                'transport_operator',
                'car_rental',
                'experience_provider',
                'other'
            )
        ),

    legal_business_name text,

    registration_country_code char(2),

    website_url text,

    public_description text,

    logo_storage_path text,

    provider_status text not null default 'pending_review'
        check (
            provider_status in (
                'pending_review',
                'approved',
                'active',
                'temporarily_suspended',
                'inactive',
                'rejected',
                'terminated'
            )
        ),

    verification_status text not null default 'unverified'
        check (
            verification_status in (
                'unverified',
                'pending',
                'verified',
                'failed',
                'expired'
            )
        ),

    approved_at timestamptz,

    approved_by uuid references auth.users(id) on delete set null,

    internal_notes text,

    metadata jsonb not null default '{}'::jsonb,

    created_at timestamptz not null default now(),

    updated_at timestamptz not null default now()
);

create index partner_service_providers_type_idx
    on public.partner_service_providers(provider_type);

create index partner_service_providers_status_idx
    on public.partner_service_providers(provider_status);


-- ============================================================
-- SECTION 2: PARTNER CONTACTS
-- ============================================================

create table public.partner_service_provider_contacts (
    id uuid primary key default gen_random_uuid(),

    provider_id uuid not null
        references public.partner_service_providers(id) on delete restrict,

    contact_name text not null,

    job_title text,

    email text,

    phone text,

    contact_type text not null default 'general'
        check (
            contact_type in (
                'general',
                'commercial',
                'technical',
                'finance',
                'operations',
                'emergency'
            )
        ),

    is_primary boolean not null default false,

    is_active boolean not null default true,

    notes text,

    created_at timestamptz not null default now(),

    updated_at timestamptz not null default now()
);

create index partner_service_contacts_provider_idx
    on public.partner_service_provider_contacts(provider_id);


-- ============================================================
-- SECTION 3: PARTNER AGREEMENTS
-- ============================================================

create table public.partner_service_agreements (
    id uuid primary key default gen_random_uuid(),

    provider_id uuid not null
        references public.partner_service_providers(id) on delete restrict,

    agreement_reference text not null unique,

    agreement_type text not null
        check (
            agreement_type in (
                'commercial',
                'api_integration',
                'distribution',
                'referral',
                'voucher',
                'settlement',
                'other'
            )
        ),

    agreement_status text not null default 'draft'
        check (
            agreement_status in (
                'draft',
                'under_review',
                'approved',
                'active',
                'expired',
                'suspended',
                'terminated'
            )
        ),

    effective_from date,

    effective_until date,

    commission_model text
        check (
            commission_model is null
            or commission_model in (
                'percentage',
                'fixed',
                'tiered',
                'net_rate',
                'no_commission',
                'custom'
            )
        ),

    commission_percentage numeric(7,4)
        check (
            commission_percentage is null
            or commission_percentage between 0 and 100
        ),

    fixed_commission_minor bigint
        check (
            fixed_commission_minor is null
            or fixed_commission_minor >= 0
        ),

    currency_code char(3),

    agreement_document_path text,

    commercial_terms jsonb not null default '{}'::jsonb,

    approved_by uuid references auth.users(id) on delete set null,

    approved_at timestamptz,

    internal_notes text,

    created_at timestamptz not null default now(),

    updated_at timestamptz not null default now(),

    constraint partner_agreement_dates_check
        check (
            effective_until is null
            or effective_from is null
            or effective_until >= effective_from
        )
);

create index partner_service_agreements_provider_idx
    on public.partner_service_agreements(provider_id);

create index partner_service_agreements_status_idx
    on public.partner_service_agreements(agreement_status);


-- ============================================================
-- SECTION 4: SERVICE CATEGORIES
-- ============================================================

create table public.partner_service_categories (
    id uuid primary key default gen_random_uuid(),

    category_code text not null unique,

    category_name text not null,

    parent_category_id uuid
        references public.partner_service_categories(id) on delete restrict,

    service_type text not null
        check (
            service_type in (
                'travel',
                'mobility',
                'accommodation',
                'experience',
                'other'
            )
        ),

    description text,

    icon_reference text,

    display_order integer not null default 0,

    is_active boolean not null default true,

    created_at timestamptz not null default now(),

    updated_at timestamptz not null default now()
);

create index partner_service_categories_parent_idx
    on public.partner_service_categories(parent_category_id);

create index partner_service_categories_type_idx
    on public.partner_service_categories(service_type);


-- ============================================================
-- SECTION 5: PROVIDER API INTEGRATIONS
-- ============================================================

create table public.partner_service_integrations (
    id uuid primary key default gen_random_uuid(),

    provider_id uuid not null
        references public.partner_service_providers(id) on delete restrict,

    integration_name text not null,

    integration_type text not null
        check (
            integration_type in (
                'booking_api',
                'flight_search_api',
                'ride_booking_api',
                'hotel_booking_api',
                'voucher_api',
                'webhook',
                'manual_fulfilment',
                'other'
            )
        ),

    environment text not null default 'sandbox'
        check (
            environment in (
                'sandbox',
                'testing',
                'production'
            )
        ),

    base_url text,

    authentication_method text
        check (
            authentication_method is null
            or authentication_method in (
                'api_key',
                'oauth2',
                'basic',
                'signed_request',
                'mutual_tls',
                'none',
                'other'
            )
        ),

    credential_secret_name text,

    webhook_secret_name text,

    supported_operations text[] not null default '{}',

    integration_status text not null default 'not_configured'
        check (
            integration_status in (
                'not_configured',
                'configuration_pending',
                'testing',
                'active',
                'degraded',
                'disabled',
                'failed'
            )
        ),

    last_successful_request_at timestamptz,

    last_failed_request_at timestamptz,

    last_health_check_at timestamptz,

    health_status text not null default 'unknown'
        check (
            health_status in (
                'unknown',
                'healthy',
                'degraded',
                'unavailable'
            )
        ),

    timeout_seconds integer not null default 30
        check (timeout_seconds between 1 and 300),

    retry_limit integer not null default 2
        check (retry_limit between 0 and 10),

    rate_limit_per_minute integer
        check (
            rate_limit_per_minute is null
            or rate_limit_per_minute > 0
        ),

    configuration_snapshot jsonb not null default '{}'::jsonb,

    internal_notes text,

    created_at timestamptz not null default now(),

    updated_at timestamptz not null default now(),

    unique (provider_id, integration_name, environment)
);

create index partner_service_integrations_provider_idx
    on public.partner_service_integrations(provider_id);

create index partner_service_integrations_status_idx
    on public.partner_service_integrations(integration_status);


-- ============================================================
-- SECTION 6: PROVIDER SERVICE OFFERS
-- ============================================================

create table public.partner_service_offers (
    id uuid primary key default gen_random_uuid(),

    provider_id uuid not null
        references public.partner_service_providers(id) on delete restrict,

    category_id uuid not null
        references public.partner_service_categories(id) on delete restrict,

    integration_id uuid
        references public.partner_service_integrations(id) on delete restrict,

    provider_offer_reference text,

    offer_code text not null unique,

    offer_name text not null,

    offer_description text,

    fulfilment_type text not null
        check (
            fulfilment_type in (
                'flight_ticket',
                'ride_fare',
                'hotel_booking',
                'car_rental',
                'voucher',
                'experience_booking',
                'manual_confirmation',
                'other'
            )
        ),

    booking_mode text not null default 'request_to_book'
        check (
            booking_mode in (
                'instant_booking',
                'request_to_book',
                'quote_then_book',
                'voucher_issuance',
                'manual_fulfilment'
            )
        ),

    currency_code char(3) not null,

    indicative_price_minor bigint
        check (
            indicative_price_minor is null
            or indicative_price_minor >= 0
        ),

    minimum_price_minor bigint
        check (
            minimum_price_minor is null
            or minimum_price_minor >= 0
        ),

    maximum_price_minor bigint
        check (
            maximum_price_minor is null
            or maximum_price_minor >= 0
        ),

    customer_fee_minor bigint not null default 0
        check (customer_fee_minor >= 0),

    customer_fee_percentage numeric(7,4) not null default 0
        check (customer_fee_percentage between 0 and 100),

    offer_status text not null default 'draft'
        check (
            offer_status in (
                'draft',
                'pending_review',
                'published',
                'paused',
                'unavailable',
                'retired'
            )
        ),

    requires_customer_details boolean not null default true,

    requires_identity_verification boolean not null default false,

    requires_provider_confirmation boolean not null default true,

    cancellation_supported boolean not null default false,

    refund_supported boolean not null default false,

    terms_and_conditions text,

    restrictions jsonb not null default '{}'::jsonb,

    offer_snapshot jsonb not null default '{}'::jsonb,

    published_at timestamptz,

    created_at timestamptz not null default now(),

    updated_at timestamptz not null default now(),

    constraint partner_offer_price_range_check
        check (
            minimum_price_minor is null
            or maximum_price_minor is null
            or maximum_price_minor >= minimum_price_minor
        )
);

create index partner_service_offers_provider_idx
    on public.partner_service_offers(provider_id);

create index partner_service_offers_category_idx
    on public.partner_service_offers(category_id);

create index partner_service_offers_status_idx
    on public.partner_service_offers(offer_status);


-- ============================================================
-- SECTION 7: OFFER REGIONAL AVAILABILITY
-- ============================================================

create table public.partner_service_offer_availability (
    id uuid primary key default gen_random_uuid(),

    offer_id uuid not null
        references public.partner_service_offers(id) on delete restrict,

    country_code char(2) not null,

    state_code text,

    city_code text,

    availability_status text not null default 'available'
        check (
            availability_status in (
                'available',
                'limited',
                'temporarily_unavailable',
                'unavailable'
            )
        ),

    available_from timestamptz,

    available_until timestamptz,

    minimum_notice_minutes integer
        check (
            minimum_notice_minutes is null
            or minimum_notice_minutes >= 0
        ),

    maximum_advance_days integer
        check (
            maximum_advance_days is null
            or maximum_advance_days >= 0
        ),

    availability_rules jsonb not null default '{}'::jsonb,

    updated_by uuid references auth.users(id) on delete set null,

    created_at timestamptz not null default now(),

    updated_at timestamptz not null default now(),

    constraint partner_offer_availability_dates_check
        check (
            available_until is null
            or available_from is null
            or available_until >= available_from
        )
);

create index partner_service_offer_availability_region_idx
    on public.partner_service_offer_availability(
        offer_id,
        country_code,
        state_code,
        city_code
    );


-- ============================================================
-- SECTION 8: PARTNER SERVICE QUOTE REQUESTS
-- ============================================================

create table public.partner_service_quote_requests (
    id uuid primary key default gen_random_uuid(),

    quote_reference text not null unique,

    offer_id uuid not null
        references public.partner_service_offers(id) on delete restrict,

    provider_id uuid not null
        references public.partner_service_providers(id) on delete restrict,

    requested_by uuid references auth.users(id) on delete set null,

    request_status text not null default 'pending'
        check (
            request_status in (
                'pending',
                'processing',
                'quoted',
                'no_availability',
                'rejected',
                'failed',
                'expired',
                'cancelled'
            )
        ),

    currency_code char(3) not null,

    origin_snapshot jsonb not null default '{}'::jsonb,

    destination_snapshot jsonb not null default '{}'::jsonb,

    travel_or_service_date timestamptz,

    return_or_end_date timestamptz,

    passenger_or_guest_count integer
        check (
            passenger_or_guest_count is null
            or passenger_or_guest_count > 0
        ),

    search_criteria jsonb not null default '{}'::jsonb,

    provider_request_reference text,

    requested_at timestamptz not null default now(),

    completed_at timestamptz,

    expires_at timestamptz,

    error_code text,

    error_message text,

    created_at timestamptz not null default now(),

    updated_at timestamptz not null default now(),

    constraint partner_quote_dates_check
        check (
            return_or_end_date is null
            or travel_or_service_date is null
            or return_or_end_date >= travel_or_service_date
        )
);

create index partner_service_quote_requests_user_idx
    on public.partner_service_quote_requests(requested_by, created_at desc);

create index partner_service_quote_requests_offer_idx
    on public.partner_service_quote_requests(offer_id);

create index partner_service_quote_requests_status_idx
    on public.partner_service_quote_requests(request_status);


-- ============================================================
-- SECTION 9: PARTNER SERVICE QUOTES
-- ============================================================

create table public.partner_service_quotes (
    id uuid primary key default gen_random_uuid(),

    quote_request_id uuid not null
        references public.partner_service_quote_requests(id) on delete restrict,

    provider_id uuid not null
        references public.partner_service_providers(id) on delete restrict,

    provider_quote_reference text,

    quote_status text not null default 'available'
        check (
            quote_status in (
                'available',
                'selected',
                'expired',
                'rejected',
                'unavailable'
            )
        ),

    currency_code char(3) not null,

    base_amount_minor bigint not null
        check (base_amount_minor >= 0),

    provider_fee_minor bigint not null default 0
        check (provider_fee_minor >= 0),

    tax_amount_minor bigint not null default 0
        check (tax_amount_minor >= 0),

    rewario_fee_minor bigint not null default 0
        check (rewario_fee_minor >= 0),

    discount_minor bigint not null default 0
        check (discount_minor >= 0),

    total_amount_minor bigint not null
        check (total_amount_minor >= 0),

    quote_details jsonb not null default '{}'::jsonb,

    fare_or_rate_conditions jsonb not null default '{}'::jsonb,

    cancellation_conditions jsonb not null default '{}'::jsonb,

    expires_at timestamptz,

    selected_at timestamptz,

    created_at timestamptz not null default now(),

    constraint partner_quote_total_check
        check (
            total_amount_minor =
            base_amount_minor +
            provider_fee_minor +
            tax_amount_minor +
            rewario_fee_minor -
            discount_minor
        )
);

create index partner_service_quotes_request_idx
    on public.partner_service_quotes(quote_request_id);

create index partner_service_quotes_status_idx
    on public.partner_service_quotes(quote_status);


-- ============================================================
-- SECTION 10: PARTNER SERVICE ORDERS
-- ============================================================

create table public.partner_service_orders (
    id uuid primary key default gen_random_uuid(),

    order_reference text not null unique,

    user_id uuid references auth.users(id) on delete set null,

    digital_gift_id uuid
        references public.digital_gifts(id) on delete restrict,

    payment_transaction_id uuid
        references public.payment_transactions(id) on delete restrict,

    offer_id uuid not null
        references public.partner_service_offers(id) on delete restrict,

    provider_id uuid not null
        references public.partner_service_providers(id) on delete restrict,

    selected_quote_id uuid
        references public.partner_service_quotes(id) on delete restrict,

    order_type text not null default 'gift'
        check (
            order_type in (
                'gift',
                'self_purchase',
                'gift_redemption',
                'corporate_gift'
            )
        ),

    order_status text not null default 'pending_payment'
        check (
            order_status in (
                'draft',
                'pending_payment',
                'paid',
                'booking_pending',
                'booking_processing',
                'confirmed',
                'partially_confirmed',
                'ticket_or_voucher_issued',
                'fulfilled',
                'cancellation_pending',
                'cancelled',
                'refund_pending',
                'partially_refunded',
                'refunded',
                'failed',
                'disputed',
                'expired'
            )
        ),

    currency_code char(3) not null,

    base_amount_minor bigint not null
        check (base_amount_minor >= 0),

    provider_fee_minor bigint not null default 0
        check (provider_fee_minor >= 0),

    tax_amount_minor bigint not null default 0
        check (tax_amount_minor >= 0),

    rewario_fee_minor bigint not null default 0
        check (rewario_fee_minor >= 0),

    discount_minor bigint not null default 0
        check (discount_minor >= 0),

    total_amount_minor bigint not null
        check (total_amount_minor >= 0),

    provider_order_reference text,

    recipient_name text,

    recipient_email text,

    recipient_phone text,

    recipient_details_snapshot jsonb not null default '{}'::jsonb,

    booking_details_snapshot jsonb not null default '{}'::jsonb,

    offer_snapshot jsonb not null default '{}'::jsonb,

    terms_snapshot jsonb not null default '{}'::jsonb,

    idempotency_key text not null unique,

    paid_at timestamptz,

    booking_confirmed_at timestamptz,

    fulfilled_at timestamptz,

    cancelled_at timestamptz,

    expires_at timestamptz,

    created_at timestamptz not null default now(),

    updated_at timestamptz not null default now(),

    constraint partner_service_order_total_check
        check (
            total_amount_minor =
            base_amount_minor +
            provider_fee_minor +
            tax_amount_minor +
            rewario_fee_minor -
            discount_minor
        )
);

create index partner_service_orders_user_idx
    on public.partner_service_orders(user_id, created_at desc);

create index partner_service_orders_gift_idx
    on public.partner_service_orders(digital_gift_id);

create index partner_service_orders_provider_idx
    on public.partner_service_orders(provider_id);

create index partner_service_orders_status_idx
    on public.partner_service_orders(order_status);

create index partner_service_orders_payment_idx
    on public.partner_service_orders(payment_transaction_id);


-- ============================================================
-- SECTION 11: PROVIDER BOOKING ATTEMPTS
-- ============================================================

create table public.partner_service_booking_attempts (
    id uuid primary key default gen_random_uuid(),

    partner_service_order_id uuid not null
        references public.partner_service_orders(id) on delete restrict,

    integration_id uuid
        references public.partner_service_integrations(id) on delete restrict,

    attempt_number integer not null
        check (attempt_number > 0),

    attempt_status text not null default 'pending'
        check (
            attempt_status in (
                'pending',
                'submitted',
                'processing',
                'confirmed',
                'rejected',
                'timed_out',
                'failed',
                'unknown'
            )
        ),

    provider_request_reference text,

    provider_booking_reference text,

    request_payload_redacted jsonb not null default '{}'::jsonb,

    response_payload_redacted jsonb not null default '{}'::jsonb,

    provider_error_code text,

    provider_error_message text,

    started_at timestamptz not null default now(),

    completed_at timestamptz,

    idempotency_key text not null unique,

    created_at timestamptz not null default now(),

    updated_at timestamptz not null default now(),

    unique (partner_service_order_id, attempt_number)
);

create index partner_service_booking_attempts_order_idx
    on public.partner_service_booking_attempts(partner_service_order_id);

create index partner_service_booking_attempts_status_idx
    on public.partner_service_booking_attempts(attempt_status);


-- ============================================================
-- SECTION 12: PARTNER SERVICE FULFILMENTS
-- ============================================================

create table public.partner_service_fulfilments (
    id uuid primary key default gen_random_uuid(),

    partner_service_order_id uuid not null unique
        references public.partner_service_orders(id) on delete restrict,

    fulfilment_status text not null default 'pending'
        check (
            fulfilment_status in (
                'pending',
                'awaiting_provider',
                'confirmed',
                'document_issued',
                'voucher_issued',
                'ride_scheduled',
                'ride_in_progress',
                'completed',
                'partially_completed',
                'failed',
                'cancelled',
                'expired'
            )
        ),

    fulfilment_reference text,

    provider_confirmation_reference text,

    ticket_or_voucher_reference text,

    secure_document_storage_path text,

    document_type text
        check (
            document_type is null
            or document_type in (
                'flight_ticket',
                'boarding_document',
                'hotel_voucher',
                'ride_voucher',
                'booking_confirmation',
                'other'
            )
        ),

    document_issued_at timestamptz,

    service_start_at timestamptz,

    service_end_at timestamptz,

    completed_at timestamptz,

    fulfilment_snapshot jsonb not null default '{}'::jsonb,

    internal_notes text,

    created_at timestamptz not null default now(),

    updated_at timestamptz not null default now()
);

create index partner_service_fulfilments_status_idx
    on public.partner_service_fulfilments(fulfilment_status);


-- ============================================================
-- SECTION 13: PARTNER SERVICE EVENTS
-- ============================================================

create table public.partner_service_events (
    id uuid primary key default gen_random_uuid(),

    partner_service_order_id uuid not null
        references public.partner_service_orders(id) on delete restrict,

    event_type text not null,

    previous_status text,

    new_status text,

    event_description text,

    event_source text not null default 'system'
        check (
            event_source in (
                'system',
                'customer',
                'provider',
                'admin',
                'webhook',
                'payment_provider'
            )
        ),

    actor_user_id uuid references auth.users(id) on delete set null,

    provider_event_reference text,

    event_metadata jsonb not null default '{}'::jsonb,

    occurred_at timestamptz not null default now(),

    created_at timestamptz not null default now()
);

create index partner_service_events_order_idx
    on public.partner_service_events(
        partner_service_order_id,
        occurred_at desc
    );


-- ============================================================
-- SECTION 14: PROVIDER WEBHOOK EVENTS
-- ============================================================

create table public.partner_service_webhook_events (
    id uuid primary key default gen_random_uuid(),

    provider_id uuid not null
        references public.partner_service_providers(id) on delete restrict,

    integration_id uuid
        references public.partner_service_integrations(id) on delete restrict,

    provider_event_reference text,

    event_type text not null,

    processing_status text not null default 'received'
        check (
            processing_status in (
                'received',
                'validating',
                'verified',
                'processing',
                'processed',
                'ignored',
                'failed',
                'quarantined'
            )
        ),

    signature_verified boolean not null default false,

    related_order_id uuid
        references public.partner_service_orders(id) on delete restrict,

    payload_redacted jsonb not null default '{}'::jsonb,

    processing_attempts integer not null default 0
        check (processing_attempts >= 0),

    last_error text,

    received_at timestamptz not null default now(),

    processed_at timestamptz,

    created_at timestamptz not null default now()
);

create unique index partner_service_webhook_provider_event_unique
    on public.partner_service_webhook_events(
        provider_id,
        provider_event_reference
    )
    where provider_event_reference is not null;

create index partner_service_webhook_status_idx
    on public.partner_service_webhook_events(processing_status);


-- ============================================================
-- SECTION 15: CANCELLATION AND REFUND REQUESTS
-- ============================================================

create table public.partner_service_cancellation_requests (
    id uuid primary key default gen_random_uuid(),

    partner_service_order_id uuid not null
        references public.partner_service_orders(id) on delete restrict,

    requested_by uuid references auth.users(id) on delete set null,

    request_reference text not null unique,

    request_status text not null default 'pending'
        check (
            request_status in (
                'pending',
                'submitted_to_provider',
                'approved',
                'partially_approved',
                'rejected',
                'completed',
                'failed'
            )
        ),

    cancellation_reason text,

    provider_cancellation_reference text,

    requested_refund_minor bigint
        check (
            requested_refund_minor is null
            or requested_refund_minor >= 0
        ),

    approved_refund_minor bigint
        check (
            approved_refund_minor is null
            or approved_refund_minor >= 0
        ),

    currency_code char(3),

    provider_response jsonb not null default '{}'::jsonb,

    requested_at timestamptz not null default now(),

    resolved_at timestamptz,

    internal_notes text,

    created_at timestamptz not null default now(),

    updated_at timestamptz not null default now()
);

create index partner_service_cancellations_order_idx
    on public.partner_service_cancellation_requests(
        partner_service_order_id
    );

create index partner_service_cancellations_status_idx
    on public.partner_service_cancellation_requests(request_status);


-- ============================================================
-- SECTION 16: UPDATED_AT TRIGGERS
-- ============================================================

create trigger partner_service_providers_updated_at
before update on public.partner_service_providers
for each row execute function private.set_updated_at();

create trigger partner_service_contacts_updated_at
before update on public.partner_service_provider_contacts
for each row execute function private.set_updated_at();

create trigger partner_service_agreements_updated_at
before update on public.partner_service_agreements
for each row execute function private.set_updated_at();

create trigger partner_service_categories_updated_at
before update on public.partner_service_categories
for each row execute function private.set_updated_at();

create trigger partner_service_integrations_updated_at
before update on public.partner_service_integrations
for each row execute function private.set_updated_at();

create trigger partner_service_offers_updated_at
before update on public.partner_service_offers
for each row execute function private.set_updated_at();

create trigger partner_service_availability_updated_at
before update on public.partner_service_offer_availability
for each row execute function private.set_updated_at();

create trigger partner_service_quote_requests_updated_at
before update on public.partner_service_quote_requests
for each row execute function private.set_updated_at();

create trigger partner_service_orders_updated_at
before update on public.partner_service_orders
for each row execute function private.set_updated_at();

create trigger partner_service_booking_attempts_updated_at
before update on public.partner_service_booking_attempts
for each row execute function private.set_updated_at();

create trigger partner_service_fulfilments_updated_at
before update on public.partner_service_fulfilments
for each row execute function private.set_updated_at();

create trigger partner_service_cancellations_updated_at
before update on public.partner_service_cancellation_requests
for each row execute function private.set_updated_at();


-- ============================================================
-- SECTION 17: ROW LEVEL SECURITY
-- ============================================================

alter table public.partner_service_providers enable row level security;
alter table public.partner_service_provider_contacts enable row level security;
alter table public.partner_service_agreements enable row level security;
alter table public.partner_service_categories enable row level security;
alter table public.partner_service_integrations enable row level security;
alter table public.partner_service_offers enable row level security;
alter table public.partner_service_offer_availability enable row level security;
alter table public.partner_service_quote_requests enable row level security;
alter table public.partner_service_quotes enable row level security;
alter table public.partner_service_orders enable row level security;
alter table public.partner_service_booking_attempts enable row level security;
alter table public.partner_service_fulfilments enable row level security;
alter table public.partner_service_events enable row level security;
alter table public.partner_service_webhook_events enable row level security;
alter table public.partner_service_cancellation_requests enable row level security;


-- Customers can read only their own partner-service orders.

create policy "Customers read own partner service orders"
on public.partner_service_orders
for select
to authenticated
using (
    user_id = (select auth.uid())
);


-- Customers can read their own quote requests.

create policy "Customers read own partner quote requests"
on public.partner_service_quote_requests
for select
to authenticated
using (
    requested_by = (select auth.uid())
);


-- Customers can read quotes belonging to their own quote requests.

create policy "Customers read own partner quotes"
on public.partner_service_quotes
for select
to authenticated
using (
    exists (
        select 1
        from public.partner_service_quote_requests qr
        where qr.id = partner_service_quotes.quote_request_id
          and qr.requested_by = (select auth.uid())
    )
);


-- Customers can read their own cancellation requests.

create policy "Customers read own partner cancellations"
on public.partner_service_cancellation_requests
for select
to authenticated
using (
    exists (
        select 1
        from public.partner_service_orders o
        where o.id =
            partner_service_cancellation_requests.partner_service_order_id
          and o.user_id = (select auth.uid())
    )
);


-- ============================================================
-- SECTION 18: PRIVILEGE CONTROL
-- ============================================================

revoke all on
    public.partner_service_providers,
    public.partner_service_provider_contacts,
    public.partner_service_agreements,
    public.partner_service_categories,
    public.partner_service_integrations,
    public.partner_service_offers,
    public.partner_service_offer_availability,
    public.partner_service_quote_requests,
    public.partner_service_quotes,
    public.partner_service_orders,
    public.partner_service_booking_attempts,
    public.partner_service_fulfilments,
    public.partner_service_events,
    public.partner_service_webhook_events,
    public.partner_service_cancellation_requests
from anon, authenticated;


grant select on
    public.partner_service_quote_requests,
    public.partner_service_quotes,
    public.partner_service_orders,
    public.partner_service_cancellation_requests
to authenticated;


grant all on
    public.partner_service_providers,
    public.partner_service_provider_contacts,
    public.partner_service_agreements,
    public.partner_service_categories,
    public.partner_service_integrations,
    public.partner_service_offers,
    public.partner_service_offer_availability,
    public.partner_service_quote_requests,
    public.partner_service_quotes,
    public.partner_service_orders,
    public.partner_service_booking_attempts,
    public.partner_service_fulfilments,
    public.partner_service_events,
    public.partner_service_webhook_events,
    public.partner_service_cancellation_requests
to service_role;


-- ============================================================
-- SECTION 19: TABLE COMMENTS
-- ============================================================

comment on table public.partner_service_providers is
'Approved and prospective external providers for Rewario travel, mobility, accommodation and other partner services.';

comment on table public.partner_service_provider_contacts is
'Operational, technical, commercial and finance contacts for partner providers.';

comment on table public.partner_service_agreements is
'Commercial, API, distribution, voucher and settlement agreements with partner providers.';

comment on table public.partner_service_categories is
'Categories for partner-powered travel, mobility, accommodation and experience services.';

comment on table public.partner_service_integrations is
'Provider API and manual integration configurations. Secret values must remain in secure secret storage.';

comment on table public.partner_service_offers is
'Individual partner services that Rewario may publish after approval and availability checks.';

comment on table public.partner_service_offer_availability is
'Country, state and city availability rules for partner service offers.';

comment on table public.partner_service_quote_requests is
'Customer or system requests for current provider pricing and availability.';

comment on table public.partner_service_quotes is
'Provider quote responses with a transparent Rewario customer price calculation.';

comment on table public.partner_service_orders is
'Customer orders for partner-powered services, including gift and gift-redemption orders.';

comment on table public.partner_service_booking_attempts is
'Tracks each attempt to submit or confirm a booking with an external provider.';

comment on table public.partner_service_fulfilments is
'Records confirmed tickets, vouchers, rides and other partner service fulfilment outcomes.';

comment on table public.partner_service_events is
'Chronological event history for partner-service orders.';

comment on table public.partner_service_webhook_events is
'Provider webhook event inbox with signature verification and idempotent processing records.';

comment on table public.partner_service_cancellation_requests is
'Cancellation and provider refund requests for partner-service orders.';


-- ============================================================
-- END OF MIGRATION 016
-- ============================================================


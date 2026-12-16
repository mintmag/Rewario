
-- ============================================================
-- REWARIO
-- MIGRATION 013: PHYSICAL SURPRISE ORDERS AND ORDER MANAGEMENT
-- ============================================================
--
-- Purpose:
-- Establish the database foundation for Rewario Surprises.
--
-- Supported order types:
--   1. card_only
--   2. product_plus_card
--   3. product_only
--
-- Rewario Surprises is separate from the digital Rewario Gifts
-- and Rewario Credit systems.
--
-- This migration stores order records and fulfilment metadata.
-- Actual printing, packaging production, procurement workflows,
-- delivery integrations and physical voice-chip production
-- are handled by later services and migrations.
--
-- Financial writes and order lifecycle changes must be performed
-- by trusted Supabase Edge Functions.
--
-- ============================================================


-- ============================================================
-- 1. PHYSICAL SURPRISE ORDERS
-- ============================================================

create table if not exists public.surprise_orders (

    id uuid primary key default gen_random_uuid(),

    order_reference text not null unique,

    sender_user_id uuid not null
        references auth.users(id) on delete restrict,

    order_type text not null
        check (
            order_type in (
                'card_only',
                'product_plus_card',
                'product_only'
            )
        ),

    order_status text not null default 'draft'
        check (
            order_status in (
                'draft',
                'payment_pending',
                'paid',
                'stock_confirmed',
                'procurement_required',
                'procurement',
                'card_design_approved',
                'printing',
                'packaging',
                'ready_for_dispatch',
                'dispatched',
                'delivered',
                'delivery_failed',
                'returned',
                'cancelled',
                'payment_failed',
                'refund_pending',
                'refunded'
            )
        ),

    -- Payment relationship
    payment_transaction_id uuid
        references public.payment_transactions(id)
        on delete restrict,

    payment_status text not null default 'unpaid'
        check (
            payment_status in (
                'unpaid',
                'pending',
                'paid',
                'failed',
                'partially_refunded',
                'refunded'
            )
        ),

    -- Country and currency
    country_code text not null default 'NG',

    currency_code char(3) not null default 'NGN',

    -- Recipient information
    recipient_name text not null,

    recipient_phone text not null,

    recipient_email text,

    recipient_whatsapp text,

    recipient_user_id uuid
        references auth.users(id)
        on delete set null,

    -- Delivery destination snapshot
    delivery_country_code text not null default 'NG',

    delivery_state text,

    delivery_city text,

    delivery_area text,

    delivery_address text not null,

    delivery_address_landmark text,

    delivery_postal_code text,

    delivery_instructions text,

    -- Sender's delivery preferences
    preferred_delivery_date date,

    preferred_delivery_start_time time,

    preferred_delivery_end_time time,

    -- Recipient availability contact settings
    recipient_contact_preference text not null default 'no_advance_call'
        check (
            recipient_contact_preference in (
                'no_advance_call',
                'discreet_availability_call',
                'delivery_coordination_call'
            )
        ),

    recipient_contact_authorised boolean not null default false,

    recipient_contact_notes text,

    -- Surprise privacy settings
    preserve_surprise boolean not null default true,

    reveal_sender_identity boolean not null default true,

    reveal_gift_details_before_delivery boolean not null default false,

    -- Personalised physical card
    includes_physical_card boolean not null default false,

    card_design_id uuid
        references public.gift_card_designs(id)
        on delete set null,

    card_design_version integer,

    card_design_snapshot jsonb not null default '{}'::jsonb,

    card_personalisation_snapshot jsonb not null default '{}'::jsonb,

    card_message text,

    card_sender_display_name text,

    card_recipient_display_name text,

    -- Optional media attached to the physical gift
    includes_voice_greeting boolean not null default false,

    includes_video_greeting boolean not null default false,

    media_attachment_metadata jsonb not null default '{}'::jsonb,

    -- Financial snapshots (minor currency units)
    product_subtotal_minor bigint not null default 0
        check (product_subtotal_minor >= 0),

    card_price_minor bigint not null default 0
        check (card_price_minor >= 0),

    printing_fee_minor bigint not null default 0
        check (printing_fee_minor >= 0),

    packaging_fee_minor bigint not null default 0
        check (packaging_fee_minor >= 0),

    procurement_fee_minor bigint not null default 0
        check (procurement_fee_minor >= 0),

    delivery_fee_minor bigint not null default 0
        check (delivery_fee_minor >= 0),

    service_fee_minor bigint not null default 0
        check (service_fee_minor >= 0),

    other_fee_minor bigint not null default 0
        check (other_fee_minor >= 0),

    discount_minor bigint not null default 0
        check (discount_minor >= 0),

    tax_minor bigint not null default 0
        check (tax_minor >= 0),

    total_amount_minor bigint not null default 0
        check (total_amount_minor >= 0),

    pricing_snapshot jsonb not null default '{}'::jsonb,

    pricing_rule_version text,

    -- Operational notes
    sender_notes text,

    internal_admin_notes text,

    cancellation_reason text,

    refund_reason text,

    -- Idempotency
    idempotency_key text not null unique,

    -- Timestamps
    paid_at timestamptz,

    procurement_started_at timestamptz,

    printing_started_at timestamptz,

    packaging_started_at timestamptz,

    dispatched_at timestamptz,

    delivered_at timestamptz,

    cancelled_at timestamptz,

    created_at timestamptz not null default now(),

    updated_at timestamptz not null default now(),

    -- Order type and physical card consistency
    constraint surprise_order_card_type_check check (
        (
            order_type = 'card_only'
            and includes_physical_card = true
        )
        or
        (
            order_type = 'product_plus_card'
            and includes_physical_card = true
        )
        or
        (
            order_type = 'product_only'
            and includes_physical_card = false
        )
    ),

    -- A card design must be selected when a card is included.
    constraint surprise_order_card_design_check check (
        includes_physical_card = true
        or card_design_id is null
    ),

    -- Recipient contact authorisation must be explicit.
    constraint surprise_order_contact_authorisation_check check (
        recipient_contact_preference = 'no_advance_call'
        or recipient_contact_authorised = true
    ),

    -- Delivery window must be logically valid.
    constraint surprise_order_delivery_window_check check (
        preferred_delivery_start_time is null
        or preferred_delivery_end_time is null
        or preferred_delivery_end_time > preferred_delivery_start_time
    ),

    -- Prevent discounts from exceeding the pre-discount total.
    constraint surprise_order_discount_check check (
        discount_minor <= (
            product_subtotal_minor
            + card_price_minor
            + printing_fee_minor
            + packaging_fee_minor
            + procurement_fee_minor
            + delivery_fee_minor
            + service_fee_minor
            + other_fee_minor
            + tax_minor
        )
    )

);


-- ============================================================
-- 2. SURPRISE ORDER ITEMS
-- ============================================================

create table if not exists public.surprise_order_items (

    id uuid primary key default gen_random_uuid(),

    order_id uuid not null
        references public.surprise_orders(id)
        on delete restrict,

    product_id uuid not null
        references public.marketplace_products(id)
        on delete restrict,

    variant_id uuid
        references public.marketplace_product_variants(id)
        on delete restrict,

    supplier_offer_id uuid
        references public.supplier_product_offers(id)
        on delete restrict,

    supplier_id uuid
        references public.suppliers(id)
        on delete restrict,

    product_name_snapshot text not null,

    variant_name_snapshot text,

    product_description_snapshot text,

    supplier_name_snapshot text,

    quantity integer not null default 1
        check (quantity > 0),

    unit_price_minor bigint not null
        check (unit_price_minor >= 0),

    line_total_minor bigint not null
        check (line_total_minor >= 0),

    currency_code char(3) not null default 'NGN',

    item_personalisation jsonb not null default '{}'::jsonb,

    item_fulfilment_notes text,

    created_at timestamptz not null default now(),

    constraint surprise_order_item_total_check
        check (line_total_minor = unit_price_minor * quantity)

);


-- ============================================================
-- 3. ORDER STATUS EVENT HISTORY
-- ============================================================

create table if not exists public.surprise_order_events (

    id uuid primary key default gen_random_uuid(),

    order_id uuid not null
        references public.surprise_orders(id)
        on delete restrict,

    previous_status text,

    new_status text not null,

    event_type text not null default 'status_change',

    event_description text,

    actor_user_id uuid
        references auth.users(id)
        on delete set null,

    actor_type text not null default 'system'
        check (
            actor_type in (
                'customer',
                'admin',
                'staff',
                'supplier',
                'delivery_agent',
                'system'
            )
        ),

    metadata jsonb not null default '{}'::jsonb,

    created_at timestamptz not null default now()

);


-- ============================================================
-- 4. RECIPIENT DELIVERY CONTACT HISTORY
-- ============================================================

create table if not exists public.surprise_delivery_contacts (

    id uuid primary key default gen_random_uuid(),

    order_id uuid not null
        references public.surprise_orders(id)
        on delete restrict,

    contact_channel text not null default 'voice_call'
        check (
            contact_channel in (
                'voice_call',
                'sms',
                'whatsapp',
                'email'
            )
        ),

    contact_purpose text not null
        check (
            contact_purpose in (
                'availability_check',
                'delivery_coordination',
                'delivery_arrival',
                'delivery_exception'
            )
        ),

    contact_status text not null default 'queued'
        check (
            contact_status in (
                'queued',
                'initiated',
                'answered',
                'no_answer',
                'busy',
                'failed',
                'cancelled',
                'completed'
            )
        ),

    recipient_response text
        check (
            recipient_response is null
            or recipient_response in (
                'available',
                'unavailable',
                'requested_reschedule',
                'requested_callback',
                'declined',
                'unknown'
            )
        ),

    provider_reference text,

    attempt_number integer not null default 1
        check (attempt_number > 0),

    initiated_at timestamptz,

    completed_at timestamptz,

    next_contact_at timestamptz,

    contact_notes text,

    metadata jsonb not null default '{}'::jsonb,

    created_at timestamptz not null default now()

);


-- ============================================================
-- 5. UPDATED_AT TRIGGER
-- ============================================================

drop trigger if exists surprise_orders_set_updated_at
on public.surprise_orders;

create trigger surprise_orders_set_updated_at
before update on public.surprise_orders
for each row
execute function private.set_updated_at();


-- ============================================================
-- 6. AUTOMATIC ORDER EVENT RECORDING
-- ============================================================

create or replace function private.record_surprise_order_event()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin

    if tg_op = 'INSERT' then

        insert into public.surprise_order_events (
            order_id,
            previous_status,
            new_status,
            event_type,
            event_description,
            actor_type,
            metadata
        )
        values (
            new.id,
            null,
            new.order_status,
            'order_created',
            'Physical surprise order created.',
            'system',
            jsonb_build_object(
                'order_reference',
                new.order_reference,
                'order_type',
                new.order_type
            )
        );

        return new;

    end if;

    if old.order_status is distinct from new.order_status then

        insert into public.surprise_order_events (
            order_id,
            previous_status,
            new_status,
            event_type,
            event_description,
            actor_type,
            metadata
        )
        values (
            new.id,
            old.order_status,
            new.order_status,
            'status_change',
            'Physical surprise order status changed.',
            'system',
            jsonb_build_object(
                'payment_status',
                new.payment_status
            )
        );

    end if;

    return new;

end;
$$;


revoke all on function private.record_surprise_order_event()
from public, anon, authenticated;

drop trigger if exists surprise_order_event_recorder
on public.surprise_orders;

create trigger surprise_order_event_recorder
after insert or update of order_status
on public.surprise_orders
for each row
execute function private.record_surprise_order_event();


-- ============================================================
-- 7. INDEXES
-- ============================================================

create index if not exists surprise_orders_sender_idx
on public.surprise_orders(sender_user_id, created_at desc);

create index if not exists surprise_orders_status_idx
on public.surprise_orders(order_status, created_at);

create index if not exists surprise_orders_payment_idx
on public.surprise_orders(payment_transaction_id);

create index if not exists surprise_orders_recipient_phone_idx
on public.surprise_orders(recipient_phone);

create index if not exists surprise_orders_delivery_date_idx
on public.surprise_orders(preferred_delivery_date);

create index if not exists surprise_orders_country_status_idx
on public.surprise_orders(country_code, order_status);

create index if not exists surprise_order_items_order_idx
on public.surprise_order_items(order_id);

create index if not exists surprise_order_items_product_idx
on public.surprise_order_items(product_id);

create index if not exists surprise_order_events_order_idx
on public.surprise_order_events(order_id, created_at desc);

create index if not exists surprise_delivery_contacts_order_idx
on public.surprise_delivery_contacts(order_id, created_at desc);

create index if not exists surprise_delivery_contacts_status_idx
on public.surprise_delivery_contacts(contact_status, next_contact_at);


-- ============================================================
-- 8. ROW LEVEL SECURITY
-- ============================================================

alter table public.surprise_orders
enable row level security;

alter table public.surprise_order_items
enable row level security;

alter table public.surprise_order_events
enable row level security;

alter table public.surprise_delivery_contacts
enable row level security;


-- Customers may read only their own orders.

drop policy if exists "Customers read own surprise orders"
on public.surprise_orders;

create policy "Customers read own surprise orders"
on public.surprise_orders
for select
to authenticated
using (
    sender_user_id = (select auth.uid())
);


-- Customers may read items belonging to their own orders.

drop policy if exists "Customers read own surprise order items"
on public.surprise_order_items;

create policy "Customers read own surprise order items"
on public.surprise_order_items
for select
to authenticated
using (
    exists (
        select 1
        from public.surprise_orders o
        where o.id = surprise_order_items.order_id
          and o.sender_user_id = (select auth.uid())
    )
);


-- Customers may read status events belonging to their own orders.

drop policy if exists "Customers read own surprise order events"
on public.surprise_order_events;

create policy "Customers read own surprise order events"
on public.surprise_order_events
for select
to authenticated
using (
    exists (
        select 1
        from public.surprise_orders o
        where o.id = surprise_order_events.order_id
          and o.sender_user_id = (select auth.uid())
    )
);


-- Delivery contact records are restricted to trusted backend access.
-- They may contain sensitive recipient contact and call information.


-- ============================================================
-- 9. TABLE PRIVILEGES
-- ============================================================

revoke all on public.surprise_orders
from anon, authenticated;

revoke all on public.surprise_order_items
from anon, authenticated;

revoke all on public.surprise_order_events
from anon, authenticated;

revoke all on public.surprise_delivery_contacts
from anon, authenticated;


grant select on public.surprise_orders
to authenticated;

grant select on public.surprise_order_items
to authenticated;

grant select on public.surprise_order_events
to authenticated;


grant all on public.surprise_orders
to service_role;

grant all on public.surprise_order_items
to service_role;

grant all on public.surprise_order_events
to service_role;

grant all on public.surprise_delivery_contacts
to service_role;


-- ============================================================
-- 10. DATABASE COMMENTS
-- ============================================================

comment on table public.surprise_orders is
'Physical Rewario Surprises orders. Separate from digital Rewario Gifts.';

comment on table public.surprise_order_items is
'Physical marketplace products selected for Rewario Surprises orders.';

comment on table public.surprise_order_events is
'Order lifecycle history for physical Rewario Surprises orders.';

comment on table public.surprise_delivery_contacts is
'Controlled history of recipient contact attempts for physical surprise delivery.';

comment on column public.surprise_orders.recipient_contact_preference is
'Controls whether Rewario may discreetly contact the recipient before physical delivery.';

comment on column public.surprise_orders.preserve_surprise is
'Indicates whether delivery communications must preserve the surprise until the agreed reveal point.';

comment on column public.surprise_orders.pricing_snapshot is
'Immutable purchase-time breakdown of physical gift, printing, packaging, delivery and service charges.';

comment on column public.surprise_orders.card_design_snapshot is
'Purchase-time snapshot of the selected physical card design.';

comment on column public.surprise_orders.media_attachment_metadata is
'Metadata references for optional voice or video greetings. Binary media is stored separately.';


-- ============================================================
-- END OF MIGRATION 013
-- ============================================================


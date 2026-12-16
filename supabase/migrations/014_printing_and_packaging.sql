
-- ============================================================
-- REWARIO
-- MIGRATION 014:
-- PHYSICAL CARD PRINTING, PERSONALISATION AND PACKAGING
-- ============================================================
--
-- Builds the production database for Rewario Surprises.
--
-- Includes:
--   1. Physical card print specifications
--   2. Configurable printing options
--   3. Card printing jobs
--   4. Card personalisation and approval revisions
--   5. Rewario packaging options
--   6. Packaging production jobs
--   7. Production batches
--   8. Optional physical voice-chip production records
--
-- This migration does not implement printer integrations,
-- manufacturing APIs, chip programming hardware or delivery.
--
-- All production records and pricing changes are controlled
-- by trusted backend services.
--
-- ============================================================


-- ============================================================
-- 1. PHYSICAL CARD PRINT SPECIFICATIONS
-- ============================================================

create table if not exists public.surprise_print_specifications (

    id uuid primary key default gen_random_uuid(),

    specification_code text not null unique,

    specification_name text not null,

    description text,

    card_width_mm numeric(8,2) not null
        check (card_width_mm > 0),

    card_height_mm numeric(8,2) not null
        check (card_height_mm > 0),

    card_orientation text not null
        check (
            card_orientation in (
                'portrait',
                'landscape',
                'square',
                'custom'
            )
        ),

    paper_type text not null,

    paper_weight_gsm integer
        check (
            paper_weight_gsm is null
            or paper_weight_gsm > 0
        ),

    print_sides text not null default 'single'
        check (
            print_sides in (
                'single',
                'double'
            )
        ),

    finish_type text
        check (
            finish_type is null
            or finish_type in (
                'matte',
                'gloss',
                'soft_touch',
                'textured',
                'metallic',
                'uncoated',
                'custom'
            )
        ),

    fold_type text not null default 'none'
        check (
            fold_type in (
                'none',
                'half_fold',
                'gate_fold',
                'z_fold',
                'custom'
            )
        ),

    bleed_required boolean not null default true,

    safe_margin_mm numeric(6,2) not null default 3
        check (safe_margin_mm >= 0),

    supports_front_personalisation boolean not null default true,

    supports_inside_personalisation boolean not null default false,

    supports_back_personalisation boolean not null default false,

    supports_full_bleed boolean not null default true,

    is_active boolean not null default true,

    display_order integer not null default 0,

    metadata jsonb not null default '{}'::jsonb,

    created_at timestamptz not null default now(),

    updated_at timestamptz not null default now()

);


-- ============================================================
-- 2. CONFIGURABLE PRINTING OPTIONS
-- ============================================================

create table if not exists public.surprise_print_options (

    id uuid primary key default gen_random_uuid(),

    option_code text not null unique,

    option_name text not null,

    description text,

    specification_id uuid
        references public.surprise_print_specifications(id)
        on delete restrict,

    print_method text not null default 'digital'
        check (
            print_method in (
                'digital',
                'offset',
                'specialty',
                'other'
            )
        ),

    finish_type text
        check (
            finish_type is null
            or finish_type in (
                'matte',
                'gloss',
                'soft_touch',
                'textured',
                'metallic',
                'uncoated',
                'custom'
            )
        ),

    premium_option boolean not null default false,

    country_code text not null default 'NG',

    currency_code char(3) not null default 'NGN',

    base_price_minor bigint not null default 0
        check (base_price_minor >= 0),

    setup_fee_minor bigint not null default 0
        check (setup_fee_minor >= 0),

    additional_copy_fee_minor bigint not null default 0
        check (additional_copy_fee_minor >= 0),

    estimated_production_hours integer
        check (
            estimated_production_hours is null
            or estimated_production_hours >= 0
        ),

    is_active boolean not null default true,

    available_from timestamptz,

    available_until timestamptz,

    display_order integer not null default 0,

    metadata jsonb not null default '{}'::jsonb,

    created_at timestamptz not null default now(),

    updated_at timestamptz not null default now(),

    constraint surprise_print_option_dates_check check (
        available_until is null
        or available_from is null
        or available_until > available_from
    )

);


-- ============================================================
-- 3. PHYSICAL CARD PRINTING JOBS
-- ============================================================

create table if not exists public.surprise_print_jobs (

    id uuid primary key default gen_random_uuid(),

    print_job_reference text not null unique,

    order_id uuid not null
        references public.surprise_orders(id)
        on delete restrict,

    print_option_id uuid
        references public.surprise_print_options(id)
        on delete restrict,

    specification_id uuid
        references public.surprise_print_specifications(id)
        on delete restrict,

    job_status text not null default 'draft'
        check (
            job_status in (
                'draft',
                'awaiting_approval',
                'approved',
                'queued',
                'printing',
                'printed',
                'qc_pending',
                'qc_passed',
                'qc_failed',
                'reprint_required',
                'cancelled'
            )
        ),

    quantity integer not null default 1
        check (quantity > 0),

    copies_printed integer not null default 0
        check (copies_printed >= 0),

    copies_approved integer not null default 0
        check (copies_approved >= 0),

    print_design_snapshot jsonb not null default '{}'::jsonb,

    personalisation_snapshot jsonb not null default '{}'::jsonb,

    approved_content_hash text,

    approval_status text not null default 'pending'
        check (
            approval_status in (
                'pending',
                'approved',
                'rejected',
                'revision_requested',
                'not_required'
            )
        ),

    approved_by uuid
        references auth.users(id)
        on delete set null,

    approved_at timestamptz,

    production_file_reference text,

    production_file_version integer,

    printer_name text,

    production_location text,

    production_notes text,

    failure_reason text,

    reprint_reason text,

    unit_cost_minor bigint not null default 0
        check (unit_cost_minor >= 0),

    total_cost_minor bigint not null default 0
        check (total_cost_minor >= 0),

    currency_code char(3) not null default 'NGN',

    queued_at timestamptz,

    printing_started_at timestamptz,

    printed_at timestamptz,

    quality_checked_at timestamptz,

    completed_at timestamptz,

    created_at timestamptz not null default now(),

    updated_at timestamptz not null default now(),

    constraint surprise_print_job_copies_check check (
        copies_printed <= quantity
    ),

    constraint surprise_print_job_approved_copies_check check (
        copies_approved <= copies_printed
    )

);


-- ============================================================
-- 4. CARD PERSONALISATION AND APPROVAL REVISIONS
-- ============================================================

create table if not exists public.surprise_print_revisions (

    id uuid primary key default gen_random_uuid(),

    print_job_id uuid not null
        references public.surprise_print_jobs(id)
        on delete restrict,

    revision_number integer not null
        check (revision_number > 0),

    design_snapshot jsonb not null default '{}'::jsonb,

    personalisation_snapshot jsonb not null default '{}'::jsonb,

    message_snapshot text,

    sender_display_name_snapshot text,

    recipient_display_name_snapshot text,

    preview_file_reference text,

    content_hash text,

    revision_status text not null default 'draft'
        check (
            revision_status in (
                'draft',
                'submitted',
                'approved',
                'rejected',
                'superseded'
            )
        ),

    submitted_at timestamptz,

    reviewed_at timestamptz,

    reviewed_by uuid
        references auth.users(id)
        on delete set null,

    review_notes text,

    created_at timestamptz not null default now(),

    constraint surprise_print_revision_unique
        unique (print_job_id, revision_number)

);


-- ============================================================
-- 5. REWARIO PACKAGING OPTIONS
-- ============================================================

create table if not exists public.surprise_packaging_options (

    id uuid primary key default gen_random_uuid(),

    packaging_code text not null unique,

    packaging_name text not null,

    description text,

    packaging_type text not null
        check (
            packaging_type in (
                'envelope',
                'gift_box',
                'gift_bag',
                'wrapping',
                'protective_packaging',
                'premium_presentation',
                'custom'
            )
        ),

    packaging_material text,

    packaging_size text,

    brand_identity text not null default 'rewario'
        check (
            brand_identity in (
                'rewario',
                'partner',
                'neutral',
                'custom'
            )
        ),

    supports_card_only_orders boolean not null default true,

    supports_product_orders boolean not null default true,

    supports_fragile_products boolean not null default false,

    supports_premium_orders boolean not null default false,

    country_code text not null default 'NG',

    currency_code char(3) not null default 'NGN',

    base_price_minor bigint not null default 0
        check (base_price_minor >= 0),

    additional_material_fee_minor bigint not null default 0
        check (additional_material_fee_minor >= 0),

    is_active boolean not null default true,

    available_from timestamptz,

    available_until timestamptz,

    display_order integer not null default 0,

    metadata jsonb not null default '{}'::jsonb,

    created_at timestamptz not null default now(),

    updated_at timestamptz not null default now(),

    constraint surprise_packaging_option_dates_check check (
        available_until is null
        or available_from is null
        or available_until > available_from
    )

);


-- ============================================================
-- 6. PACKAGING PRODUCTION JOBS
-- ============================================================

create table if not exists public.surprise_packaging_jobs (

    id uuid primary key default gen_random_uuid(),

    packaging_job_reference text not null unique,

    order_id uuid not null
        references public.surprise_orders(id)
        on delete restrict,

    packaging_option_id uuid
        references public.surprise_packaging_options(id)
        on delete restrict,

    job_status text not null default 'pending'
        check (
            job_status in (
                'pending',
                'materials_reserved',
                'queued',
                'in_progress',
                'assembled',
                'qc_pending',
                'qc_passed',
                'qc_failed',
                'rework_required',
                'completed',
                'cancelled'
            )
        ),

    quantity integer not null default 1
        check (quantity > 0),

    quantity_assembled integer not null default 0
        check (quantity_assembled >= 0),

    quantity_approved integer not null default 0
        check (quantity_approved >= 0),

    packaging_snapshot jsonb not null default '{}'::jsonb,

    branding_snapshot jsonb not null default '{}'::jsonb,

    production_location text,

    assigned_staff_user_id uuid
        references auth.users(id)
        on delete set null,

    production_notes text,

    failure_reason text,

    rework_reason text,

    unit_cost_minor bigint not null default 0
        check (unit_cost_minor >= 0),

    total_cost_minor bigint not null default 0
        check (total_cost_minor >= 0),

    currency_code char(3) not null default 'NGN',

    started_at timestamptz,

    assembled_at timestamptz,

    quality_checked_at timestamptz,

    completed_at timestamptz,

    created_at timestamptz not null default now(),

    updated_at timestamptz not null default now(),

    constraint surprise_packaging_assembled_check check (
        quantity_assembled <= quantity
    ),

    constraint surprise_packaging_approved_check check (
        quantity_approved <= quantity_assembled
    )

);


-- ============================================================
-- 7. PRODUCTION BATCHES
-- ============================================================

create table if not exists public.surprise_production_batches (

    id uuid primary key default gen_random_uuid(),

    batch_reference text not null unique,

    batch_type text not null
        check (
            batch_type in (
                'card_printing',
                'packaging',
                'audio_chip'
            )
        ),

    batch_status text not null default 'planned'
        check (
            batch_status in (
                'planned',
                'open',
                'in_progress',
                'quality_control',
                'completed',
                'cancelled'
            )
        ),

    production_location text,

    assigned_manager_user_id uuid
        references auth.users(id)
        on delete set null,

    planned_start_at timestamptz,

    actual_start_at timestamptz,

    completed_at timestamptz,

    batch_notes text,

    metadata jsonb not null default '{}'::jsonb,

    created_at timestamptz not null default now(),

    updated_at timestamptz not null default now()

);


create table if not exists public.surprise_print_batch_jobs (

    id uuid primary key default gen_random_uuid(),

    batch_id uuid not null
        references public.surprise_production_batches(id)
        on delete restrict,

    print_job_id uuid not null
        references public.surprise_print_jobs(id)
        on delete restrict,

    created_at timestamptz not null default now(),

    constraint surprise_print_batch_job_unique
        unique (batch_id, print_job_id),

    constraint surprise_print_job_single_batch_unique
        unique (print_job_id)

);


create table if not exists public.surprise_packaging_batch_jobs (

    id uuid primary key default gen_random_uuid(),

    batch_id uuid not null
        references public.surprise_production_batches(id)
        on delete restrict,

    packaging_job_id uuid not null
        references public.surprise_packaging_jobs(id)
        on delete restrict,

    created_at timestamptz not null default now(),

    constraint surprise_packaging_batch_job_unique
        unique (batch_id, packaging_job_id),

    constraint surprise_packaging_job_single_batch_unique
        unique (packaging_job_id)

);


-- ============================================================
-- 8. OPTIONAL PHYSICAL AUDIO-CHIP PRODUCTION JOBS
-- ============================================================
--
-- Reserved for the future physical press-and-play voice chip.
-- This does not implement chip hardware or programming.
--
-- A chip is optional. It must never be assumed for every order.
-- The sender must supply an eligible voice recording and select
-- the physical audio-chip option.
--
-- Video greetings remain accessible through secure digital
-- media links or QR experiences, not through an audio chip.
-- ============================================================

create table if not exists public.surprise_audio_chip_jobs (

    id uuid primary key default gen_random_uuid(),

    chip_job_reference text not null unique,

    order_id uuid not null
        references public.surprise_orders(id)
        on delete restrict,

    media_asset_id uuid not null
        references public.media_assets(id)
        on delete restrict,

    job_status text not null default 'pending'
        check (
            job_status in (
                'pending',
                'audio_validation',
                'audio_conversion',
                'awaiting_programming',
                'programming',
                'programmed',
                'qc_pending',
                'qc_passed',
                'qc_failed',
                'reprogram_required',
                'installed',
                'cancelled'
            )
        ),

    chip_model text,

    chip_manufacturer text,

    chip_serial_number text unique,

    production_batch_id uuid
        references public.surprise_production_batches(id)
        on delete restrict,

    audio_format text,

    audio_duration_seconds integer
        check (
            audio_duration_seconds is null
            or audio_duration_seconds > 0
        ),

    audio_file_reference text,

    programmed_at timestamptz,

    quality_checked_at timestamptz,

    installed_at timestamptz,

    battery_check_status text
        check (
            battery_check_status is null
            or battery_check_status in (
                'not_checked',
                'passed',
                'failed',
                'not_applicable'
            )
        ),

    playback_test_status text
        check (
            playback_test_status is null
            or playback_test_status in (
                'not_tested',
                'passed',
                'failed'
            )
        ),

    quality_control_notes text,

    failure_reason text,

    unit_cost_minor bigint not null default 0
        check (unit_cost_minor >= 0),

    currency_code char(3) not null default 'NGN',

    metadata jsonb not null default '{}'::jsonb,

    created_at timestamptz not null default now(),

    updated_at timestamptz not null default now()

);


-- ============================================================
-- 9. CONNECT PRODUCTION CONFIGURATION TO SURPRISE ORDERS
-- ============================================================

alter table public.surprise_orders
add column if not exists print_option_id uuid
references public.surprise_print_options(id)
on delete set null;

alter table public.surprise_orders
add column if not exists print_option_snapshot jsonb
not null default '{}'::jsonb;

alter table public.surprise_orders
add column if not exists packaging_option_id uuid
references public.surprise_packaging_options(id)
on delete set null;

alter table public.surprise_orders
add column if not exists packaging_option_snapshot jsonb
not null default '{}'::jsonb;

alter table public.surprise_orders
add column if not exists audio_chip_requested boolean
not null default false;

alter table public.surprise_orders
add column if not exists audio_chip_fee_minor bigint
not null default 0
check (audio_chip_fee_minor >= 0);

alter table public.surprise_orders
add column if not exists production_snapshot jsonb
not null default '{}'::jsonb;


-- ============================================================
-- 10. UPDATED_AT TRIGGERS
-- ============================================================

drop trigger if exists surprise_print_specifications_set_updated_at
on public.surprise_print_specifications;

create trigger surprise_print_specifications_set_updated_at
before update on public.surprise_print_specifications
for each row execute function private.set_updated_at();


drop trigger if exists surprise_print_options_set_updated_at
on public.surprise_print_options;

create trigger surprise_print_options_set_updated_at
before update on public.surprise_print_options
for each row execute function private.set_updated_at();


drop trigger if exists surprise_print_jobs_set_updated_at
on public.surprise_print_jobs;

create trigger surprise_print_jobs_set_updated_at
before update on public.surprise_print_jobs
for each row execute function private.set_updated_at();


drop trigger if exists surprise_packaging_options_set_updated_at
on public.surprise_packaging_options;

create trigger surprise_packaging_options_set_updated_at
before update on public.surprise_packaging_options
for each row execute function private.set_updated_at();


drop trigger if exists surprise_packaging_jobs_set_updated_at
on public.surprise_packaging_jobs;

create trigger surprise_packaging_jobs_set_updated_at
before update on public.surprise_packaging_jobs
for each row execute function private.set_updated_at();


drop trigger if exists surprise_production_batches_set_updated_at
on public.surprise_production_batches;

create trigger surprise_production_batches_set_updated_at
before update on public.surprise_production_batches
for each row execute function private.set_updated_at();


drop trigger if exists surprise_audio_chip_jobs_set_updated_at
on public.surprise_audio_chip_jobs;

create trigger surprise_audio_chip_jobs_set_updated_at
before update on public.surprise_audio_chip_jobs
for each row execute function private.set_updated_at();


-- ============================================================
-- 11. INDEXES
-- ============================================================

create index if not exists surprise_print_specifications_active_idx
on public.surprise_print_specifications(is_active, display_order);

create index if not exists surprise_print_options_active_idx
on public.surprise_print_options(country_code, is_active, display_order);

create index if not exists surprise_print_jobs_order_idx
on public.surprise_print_jobs(order_id, created_at desc);

create index if not exists surprise_print_jobs_status_idx
on public.surprise_print_jobs(job_status, created_at);

create index if not exists surprise_print_revisions_job_idx
on public.surprise_print_revisions(print_job_id, revision_number desc);

create index if not exists surprise_packaging_options_active_idx
on public.surprise_packaging_options(country_code, is_active, display_order);

create index if not exists surprise_packaging_jobs_order_idx
on public.surprise_packaging_jobs(order_id, created_at desc);

create index if not exists surprise_packaging_jobs_status_idx
on public.surprise_packaging_jobs(job_status, created_at);

create index if not exists surprise_production_batches_status_idx
on public.surprise_production_batches(batch_type, batch_status);

create index if not exists surprise_audio_chip_jobs_order_idx
on public.surprise_audio_chip_jobs(order_id, created_at desc);

create index if not exists surprise_audio_chip_jobs_status_idx
on public.surprise_audio_chip_jobs(job_status, created_at);

create index if not exists surprise_audio_chip_jobs_batch_idx
on public.surprise_audio_chip_jobs(production_batch_id);


-- ============================================================
-- 12. ROW LEVEL SECURITY
-- ============================================================

alter table public.surprise_print_specifications
enable row level security;

alter table public.surprise_print_options
enable row level security;

alter table public.surprise_print_jobs
enable row level security;

alter table public.surprise_print_revisions
enable row level security;

alter table public.surprise_packaging_options
enable row level security;

alter table public.surprise_packaging_jobs
enable row level security;

alter table public.surprise_production_batches
enable row level security;

alter table public.surprise_print_batch_jobs
enable row level security;

alter table public.surprise_packaging_batch_jobs
enable row level security;

alter table public.surprise_audio_chip_jobs
enable row level security;


-- Published/active catalogue options may be read by customers.

drop policy if exists "Customers read active print specifications"
on public.surprise_print_specifications;

create policy "Customers read active print specifications"
on public.surprise_print_specifications
for select
to authenticated
using (is_active = true);


drop policy if exists "Customers read active print options"
on public.surprise_print_options;

create policy "Customers read active print options"
on public.surprise_print_options
for select
to authenticated
using (
    is_active = true
    and (
        available_from is null
        or available_from <= now()
    )
    and (
        available_until is null
        or available_until > now()
    )
);


drop policy if exists "Customers read active packaging options"
on public.surprise_packaging_options;

create policy "Customers read active packaging options"
on public.surprise_packaging_options
for select
to authenticated
using (
    is_active = true
    and (
        available_from is null
        or available_from <= now()
    )
    and (
        available_until is null
        or available_until > now()
    )
);


-- Sender may read production status for their own order.

drop policy if exists "Customers read own print jobs"
on public.surprise_print_jobs;

create policy "Customers read own print jobs"
on public.surprise_print_jobs
for select
to authenticated
using (
    exists (
        select 1
        from public.surprise_orders o
        where o.id = surprise_print_jobs.order_id
          and o.sender_user_id = (select auth.uid())
    )
);


drop policy if exists "Customers read own print revisions"
on public.surprise_print_revisions;

create policy "Customers read own print revisions"
on public.surprise_print_revisions
for select
to authenticated
using (
    exists (
        select 1
        from public.surprise_print_jobs j
        join public.surprise_orders o
          on o.id = j.order_id
        where j.id = surprise_print_revisions.print_job_id
          and o.sender_user_id = (select auth.uid())
    )
);


drop policy if exists "Customers read own packaging jobs"
on public.surprise_packaging_jobs;

create policy "Customers read own packaging jobs"
on public.surprise_packaging_jobs
for select
to authenticated
using (
    exists (
        select 1
        from public.surprise_orders o
        where o.id = surprise_packaging_jobs.order_id
          and o.sender_user_id = (select auth.uid())
    )
);


-- Production batches and physical audio-chip jobs are private
-- operational records. They are accessible only through trusted
-- backend services.


-- ============================================================
-- 13. TABLE PRIVILEGES
-- ============================================================

revoke all on public.surprise_print_specifications
from anon, authenticated;

revoke all on public.surprise_print_options
from anon, authenticated;

revoke all on public.surprise_print_jobs
from anon, authenticated;

revoke all on public.surprise_print_revisions
from anon, authenticated;

revoke all on public.surprise_packaging_options
from anon, authenticated;

revoke all on public.surprise_packaging_jobs
from anon, authenticated;

revoke all on public.surprise_production_batches
from anon, authenticated;

revoke all on public.surprise_print_batch_jobs
from anon, authenticated;

revoke all on public.surprise_packaging_batch_jobs
from anon, authenticated;

revoke all on public.surprise_audio_chip_jobs
from anon, authenticated;


grant select on public.surprise_print_specifications
to authenticated;

grant select on public.surprise_print_options
to authenticated;

grant select on public.surprise_print_jobs
to authenticated;

grant select on public.surprise_print_revisions
to authenticated;

grant select on public.surprise_packaging_options
to authenticated;

grant select on public.surprise_packaging_jobs
to authenticated;


grant all on public.surprise_print_specifications
to service_role;

grant all on public.surprise_print_options
to service_role;

grant all on public.surprise_print_jobs
to service_role;

grant all on public.surprise_print_revisions
to service_role;

grant all on public.surprise_packaging_options
to service_role;

grant all on public.surprise_packaging_jobs
to service_role;

grant all on public.surprise_production_batches
to service_role;

grant all on public.surprise_print_batch_jobs
to service_role;

grant all on public.surprise_packaging_batch_jobs
to service_role;

grant all on public.surprise_audio_chip_jobs
to service_role;


-- ============================================================
-- 14. DATABASE COMMENTS
-- ============================================================

comment on table public.surprise_print_specifications is
'Physical card dimensions, paper, finish, fold and print specifications.';

comment on table public.surprise_print_options is
'Configurable physical card printing options and customer-facing prices.';

comment on table public.surprise_print_jobs is
'Production jobs for personalised physical Rewario greeting cards.';

comment on table public.surprise_print_revisions is
'Versioned card design and personalisation approvals before printing.';

comment on table public.surprise_packaging_options is
'Configurable Rewario physical gift packaging and presentation options.';

comment on table public.surprise_packaging_jobs is
'Operational packaging preparation and quality-control jobs.';

comment on table public.surprise_production_batches is
'Groups printing, packaging and future audio-chip jobs into production batches.';

comment on table public.surprise_audio_chip_jobs is
'Reserved production records for optional physical press-and-play voice chips.';

comment on column public.surprise_orders.print_option_snapshot is
'Purchase-time snapshot of the selected printing configuration.';

comment on column public.surprise_orders.packaging_option_snapshot is
'Purchase-time snapshot of the selected packaging configuration.';

comment on column public.surprise_orders.audio_chip_requested is
'Indicates whether the sender selected an optional physical voice-chip service.';

comment on column public.surprise_orders.production_snapshot is
'Immutable production configuration snapshot for the physical surprise order.';


-- ============================================================
-- END OF MIGRATION 014
-- ============================================================


-- Rewario Stage 9.5 — Digital envelope catalogue foundation.
-- Private assets are served only through short-lived signed URLs issued by
-- trusted Edge Functions. No anonymous/authenticated storage policy is added.

create table if not exists public.digital_envelope_designs (
  id uuid primary key default gen_random_uuid(),
  design_code text not null,
  design_name text not null,
  design_description text,
  design_version integer not null default 1,
  publication_status text not null default 'draft',
  is_active boolean not null default false,
  supported_contexts text[] not null default array['digital_gift']::text[],
  available_from timestamptz,
  available_until timestamptz,
  renderer_config jsonb not null,
  display_order integer not null default 0,
  is_featured boolean not null default false,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint digital_envelope_design_code_valid
    check (design_code ~ '^[a-z0-9][a-z0-9_-]{1,63}$'),
  constraint digital_envelope_design_name_valid
    check (char_length(btrim(design_name)) between 1 and 120),
  constraint digital_envelope_design_version_valid
    check (design_version > 0),
  constraint digital_envelope_publication_status_valid
    check (publication_status in ('draft', 'published', 'archived')),
  constraint digital_envelope_supported_contexts_valid
    check (supported_contexts = array['digital_gift']::text[]),
  constraint digital_envelope_availability_valid
    check (available_until is null or available_from is null or available_until > available_from),
  constraint digital_envelope_renderer_config_object
    check (jsonb_typeof(renderer_config) = 'object'),
  constraint digital_envelope_display_order_valid
    check (display_order >= 0)
);

create unique index if not exists digital_envelope_design_code_unique
  on public.digital_envelope_designs (lower(design_code));

create index if not exists digital_envelope_designs_publication_lookup
  on public.digital_envelope_designs (publication_status, is_active, display_order)
  where publication_status = 'published' and is_active = true;

create table if not exists public.digital_envelope_design_assets (
  id uuid primary key default gen_random_uuid(),
  design_id uuid not null references public.digital_envelope_designs(id) on delete cascade,
  asset_role text not null,
  storage_bucket text not null default 'rewario-digital-envelopes-private',
  storage_path text not null,
  mime_type text not null,
  is_active boolean not null default true,
  is_required boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint digital_envelope_asset_role_valid
    check (asset_role in (
      'envelope_exterior',
      'envelope_flap',
      'envelope_seal',
      'envelope_interior',
      'envelope_preview',
      'envelope_texture',
      'envelope_decoration'
    )),
  constraint digital_envelope_asset_bucket_valid
    check (storage_bucket = 'rewario-digital-envelopes-private'),
  constraint digital_envelope_asset_path_valid
    check (
      char_length(storage_path) between 1 and 512
      and storage_path !~ '(^/|(^|/)\.\.(/|$)|[^A-Za-z0-9._/-])'
    ),
  constraint digital_envelope_asset_mime_valid
    check (mime_type in ('image/png', 'image/jpeg', 'image/webp')),
  constraint digital_envelope_asset_role_path_unique
    unique (design_id, asset_role, storage_path)
);

create index if not exists digital_envelope_assets_design_active
  on public.digital_envelope_design_assets (design_id, is_active, asset_role);

alter table public.digital_envelope_designs enable row level security;
alter table public.digital_envelope_design_assets enable row level security;

revoke all on public.digital_envelope_designs from anon, authenticated;
revoke all on public.digital_envelope_design_assets from anon, authenticated;
grant select, insert, update, delete on public.digital_envelope_designs to service_role;
grant select, insert, update, delete on public.digital_envelope_design_assets to service_role;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'rewario-digital-envelopes-private',
  'rewario-digital-envelopes-private',
  false,
  15728640,
  array['image/png', 'image/jpeg', 'image/webp']::text[]
)
on conflict (id) do update
set public = false,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

comment on table public.digital_envelope_designs is
  'Admin-managed digital gift envelope designs. Customer reads are mediated by the authenticated catalogue Edge Function.';
comment on table public.digital_envelope_design_assets is
  'Private storage assets for digital envelope designs. Never expose bucket paths to customers.';
comment on column public.digital_envelope_designs.renderer_config is
  'Validated by the shared digital-envelope renderer contract before signed asset URLs are issued.';
comment on column public.digital_envelope_designs.supported_contexts is
  'Currently restricted to digital_gift; physical surprise cards use their separate catalogue.';

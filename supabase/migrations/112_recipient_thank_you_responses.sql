-- ============================================================
-- REWARIO — STAGE 9.5.244
-- PRIVATE RECIPIENT THANK-YOU RESPONSES
--
-- One private text, voice or video response per digital gift or
-- delivered physical Surprise. Responses are available for a
-- configurable, limited window and visible only to the sender.
-- ============================================================

create table if not exists public.recipient_thank_you_policies (
  id boolean primary key default true check (id = true),
  response_window_days integer not null default 14
    check (response_window_days between 1 and 90),
  max_text_chars integer not null default 500
    check (max_text_chars between 100 and 1000),
  allow_text boolean not null default true,
  allow_voice boolean not null default true,
  allow_video boolean not null default true,
  updated_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now()
);

insert into public.recipient_thank_you_policies (id)
values (true)
on conflict (id) do nothing;

alter table public.recipient_thank_you_policies enable row level security;

create table if not exists public.recipient_thank_you_responses (
  id uuid primary key default gen_random_uuid(),
  gift_id uuid references public.digital_gifts(id) on delete restrict,
  surprise_order_id uuid references public.surprise_orders(id) on delete restrict,
  sender_user_id uuid not null references auth.users(id) on delete restrict,
  recipient_display_name text,
  response_type text not null
    check (response_type in ('text', 'audio', 'video')),
  message_text text,
  media_asset_id uuid references public.media_assets(id) on delete restrict,
  media_type text check (media_type is null or media_type in ('audio', 'video')),
  response_window_ends_at timestamptz not null,
  status text not null default 'submitted'
    check (status in ('submitted', 'withdrawn', 'deleted')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint recipient_thank_you_exactly_one_context
    check ((gift_id is not null) <> (surprise_order_id is not null)),
  constraint recipient_thank_you_media_pair
    check ((media_asset_id is null) = (media_type is null)),
  constraint recipient_thank_you_has_content
    check (
      (message_text is not null and length(trim(message_text)) between 1 and 1000)
      or media_asset_id is not null
    ),
  constraint recipient_thank_you_response_type_matches
    check (
      (response_type = 'text' and media_asset_id is null)
      or (response_type = 'audio' and media_asset_id is not null and media_type = 'audio')
      or (response_type = 'video' and media_asset_id is not null and media_type = 'video')
    )
);

create unique index if not exists recipient_thank_you_one_per_digital_gift
  on public.recipient_thank_you_responses(gift_id)
  where gift_id is not null;

create unique index if not exists recipient_thank_you_one_per_surprise
  on public.recipient_thank_you_responses(surprise_order_id)
  where surprise_order_id is not null;

create index if not exists recipient_thank_you_sender_created_idx
  on public.recipient_thank_you_responses(sender_user_id, created_at desc);

create index if not exists recipient_thank_you_media_idx
  on public.recipient_thank_you_responses(media_asset_id)
  where media_asset_id is not null;

alter table public.recipient_thank_you_responses enable row level security;

drop policy if exists recipient_thank_you_sender_select on public.recipient_thank_you_responses;
create policy recipient_thank_you_sender_select
  on public.recipient_thank_you_responses
  for select
  to authenticated
  using (sender_user_id = (select auth.uid()));

-- Recipient writes are performed only through the rate-limited,
-- token-validated Edge Function using the service role.
grant select on public.recipient_thank_you_responses to authenticated;
revoke insert, update, delete on public.recipient_thank_you_responses from anon, authenticated;
revoke all on public.recipient_thank_you_policies from anon, authenticated;

-- Extend the existing private media foundation for recipient thank-you
-- voice/video. The storage bucket remains private.
alter table public.media_assets
  drop constraint if exists media_assets_purpose_check;
alter table public.media_assets
  add constraint media_assets_purpose_check
  check (
    purpose in (
      'sender_voice_greeting',
      'sender_video_greeting',
      'gift_message_audio',
      'gift_message_video',
      'corporate_greeting',
      'circle_greeting',
      'recipient_portrait',
      'recipient_thank_you_audio',
      'recipient_thank_you_video'
    )
  );

alter table public.media_attachments
  drop constraint if exists media_attachments_attachment_role_check;
alter table public.media_attachments
  add constraint media_attachments_attachment_role_check
  check (
    attachment_role in (
      'sender_voice_greeting',
      'sender_video_greeting',
      'card_audio',
      'card_video',
      'corporate_audio_greeting',
      'corporate_video_greeting',
      'circle_audio_greeting',
      'circle_video_greeting',
      'recipient_portrait',
      'recipient_thank_you_media'
    )
  );

comment on table public.recipient_thank_you_responses is
  'One private recipient thank-you response per delivered/revealed gift, visible only to the sender and authorised staff.';
comment on table public.recipient_thank_you_policies is
  'Super Admin-managed recipient thank-you response window and allowed response types.';

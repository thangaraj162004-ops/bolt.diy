-- 0008_abuse_reports.sql
--
-- Task 10F: safety tools for published sites.
--   abuse_reports    reports sent from the public /report page (no sign-in needed)
--   publish_blocks   users who may no longer publish (set by an admin)
--   publish_events   also records admin actions (admin_id = the admin who did it)
--
-- Only the server (the secret key, role service_role) reads or writes these
-- tables. Row Level Security is on with no policies, so the browser (anon,
-- authenticated) gets nothing. Safe to run more than once.
-- Needs 0006_published_sites.sql and 0007_publish_grants.sql.

-- ---------------------------------------------------------------- abuse_reports

create table if not exists public.abuse_reports (
  id uuid primary key default gen_random_uuid(),
  site_slug text not null check (site_slug ~ '^[a-z0-9]{8,10}$'),
  reason text not null check (reason in ('phishing', 'illegal', 'adult', 'copyright', 'other')),
  details text not null default '' check (length(details) <= 500),
  reporter_email text check (reporter_email is null or length(reporter_email) <= 254),

  -- a hash of the visitor's IP address (never the address), for the limit of reports per hour
  reporter_key text check (reporter_key is null or length(reporter_key) <= 64),
  status text not null default 'open' check (status in ('open', 'closed')),
  created_at timestamptz not null default now(),
  closed_at timestamptz
);

create index if not exists abuse_reports_status_idx on public.abuse_reports (status, created_at desc);
create index if not exists abuse_reports_reporter_idx on public.abuse_reports (reporter_key, created_at desc);

alter table public.abuse_reports enable row level security;
revoke all on public.abuse_reports from anon, authenticated;
grant select, insert, update on public.abuse_reports to service_role;

-- ---------------------------------------------------------------- publish_blocks

create table if not exists public.publish_blocks (
  user_id uuid primary key references auth.users (id) on delete cascade,
  reason text check (reason is null or length(reason) <= 200),
  blocked_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);

alter table public.publish_blocks enable row level security;
revoke all on public.publish_blocks from anon, authenticated;
grant select, insert, update, delete on public.publish_blocks to service_role;

-- ---------------------------------------------------------------- admin actions in publish_events

alter table public.publish_events add column if not exists admin_id uuid references auth.users (id) on delete set null;

alter table public.publish_events drop constraint if exists publish_events_action_check;
alter table public.publish_events add constraint publish_events_action_check check (
  action in ('publish', 'update', 'admin_unpublish', 'admin_block', 'admin_unblock', 'admin_close_report')
);

grant select, insert, delete on public.publish_events to service_role;

-- Admins are not stored here: the server compares the signed-in user's email
-- (from Supabase Auth) with the ADMIN_EMAILS Worker secret on every request.

grant usage on schema public to service_role;

-- make the API see the new tables and grants at once
notify pgrst, 'reload schema';

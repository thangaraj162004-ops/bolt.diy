-- 0006_published_sites.sql
--
-- Published sites (Task 10D, design B in docs/publish-plan-b.md): each live site
-- is one Cloudflare Worker "s-<slug>" in the separate sites account, with the
-- link https://s-<slug>.<CF_SITES_SUBDOMAIN>.workers.dev
--
--   published_sites   one row per published site (kept after removal, status 'removed')
--   publish_events    one row per publish or update try, for the limit of 10 per hour
--
-- Row Level Security: a signed-in user may only READ their own sites. Nobody
-- writes from the browser: all writes come from the server (/api/publish) with
-- the secret key, which bypasses RLS. publish_events cannot be read from the
-- browser at all.
--
-- Limits (the same numbers as app/lib/publish/limits.ts): at most 500 files and
-- 10 MB (10,485,760 bytes) per site. The per-plan and total limits are checked
-- by the server.
-- Needs 0001_users_and_credits.sql.

-- ---------------------------------------------------------------- published_sites

create table public.published_sites (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  slug text not null unique check (slug ~ '^[a-z0-9]{8,10}$'),
  project_id text check (project_id is null or length(project_id) between 1 and 100),
  title text not null default 'My site' check (length(title) between 1 and 80),
  status text not null default 'live' check (status in ('live', 'removed')),
  file_count integer not null default 0 check (file_count between 0 and 500),
  total_bytes bigint not null default 0 check (total_bytes between 0 and 10485760),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  removed_at timestamptz,
  removed_reason text check (removed_reason is null or length(removed_reason) <= 200),
  check ((status = 'removed') = (removed_at is not null))
);

create index published_sites_user_id_idx on public.published_sites (user_id);
create index published_sites_status_idx on public.published_sites (status);

alter table public.published_sites enable row level security;

create policy "Users read their own published sites"
  on public.published_sites for select to authenticated
  using ((select auth.uid()) = user_id);

-- guests get nothing; signed-in users may only read (the policy above limits it to their rows)
revoke all on public.published_sites from anon, authenticated;
grant select on public.published_sites to authenticated;

-- ---------------------------------------------------------------- publish_events

create table public.publish_events (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  action text not null check (action in ('publish', 'update')),
  created_at timestamptz not null default now()
);

create index publish_events_user_id_created_at_idx on public.publish_events (user_id, created_at desc);

-- RLS on with no policies: no browser access at all (the server's secret key only)
alter table public.publish_events enable row level security;
revoke all on public.publish_events from anon, authenticated;

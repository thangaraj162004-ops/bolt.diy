-- 0007_publish_grants.sql
--
-- Task 10E-fix3: the server (/api/publish) uses the Supabase secret key, which
-- acts as the role service_role. 0006 granted the new tables only to the
-- browser's roles, and this project does not give new tables to service_role
-- automatically, so the server's first read of published_sites failed with
-- "permission denied" (42501).
--
-- This file only GRANTS what the publish server needs. It is safe to run more
-- than once (a grant that already exists changes nothing). It gives the browser
-- nothing new: anon still has no access, and signed-in users can still only read
-- their own sites (Row Level Security from 0006 stays on).
-- Needs 0006_published_sites.sql.

grant usage on schema public to service_role;

-- the sites: list, count, add, update, mark removed
grant select, insert, update, delete on public.published_sites to service_role;

-- the publish tries (10 per hour): count and add
grant select, insert, delete on public.publish_events to service_role;

-- the id of publish_events comes from its identity sequence
do $$
declare
  sequence_name text := pg_get_serial_sequence('public.publish_events', 'id');
begin
  if sequence_name is not null then
    execute format('grant usage, select on sequence %s to service_role', sequence_name);
  end if;
end;
$$;

-- the plan check reads the user's plan
grant select on public.profiles to service_role;

-- make the API see the grants (and the 0006 tables) at once
notify pgrst, 'reload schema';

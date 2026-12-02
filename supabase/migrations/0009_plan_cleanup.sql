-- 0009_plan_cleanup.sql
--
-- Task 10G: when a plan ends, its published sites stay live for 14 days; then
-- the daily cleanup unpublishes them (removed_reason 'plan_ended') and logs each
-- one in publish_events with the new action 'cleanup_plan_ended'.
--
-- This only widens the list of allowed publish_events actions and repeats the
-- grants the cleanup needs. Safe to run more than once.
-- Needs 0006, 0007 and 0008.

alter table public.publish_events drop constraint if exists publish_events_action_check;
alter table public.publish_events add constraint publish_events_action_check check (
  action in (
    'publish', 'update',
    'admin_unpublish', 'admin_block', 'admin_unblock', 'admin_close_report',
    'cleanup_plan_ended'
  )
);

-- the cleanup reads plans and sites, marks sites removed and logs each action
grant select on public.profiles to service_role;
grant select, insert, update, delete on public.published_sites to service_role;
grant select, insert, delete on public.publish_events to service_role;

notify pgrst, 'reload schema';

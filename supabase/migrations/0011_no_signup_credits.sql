-- 0011_no_signup_credits.sql
--
-- Task 13D: there is no free plan, so a new sign-up starts with 0 credits.
--
-- This replaces public.handle_new_user() (from 0001_users_and_credits.sql) with
-- the same function, except:
--   * the new balance row starts at 0 (it is still created, so the credits code
--     always finds a row for the user);
--   * no "signup bonus" row is written to credit_ledger (the ledger does not
--     allow a change of 0).
-- The profile row, security definer, search_path, grants and the trigger
-- on_auth_user_created stay as they are; the trigger keeps calling this
-- function by name, so it does not need to be created again.
--
-- Existing users are NOT changed: their balances and ledger rows stay exactly
-- as they are. Safe to run more than once. Needs 0001_users_and_credits.sql.

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, email)
  values (new.id, new.email);

  -- no free credits: credits come only from buying a plan
  insert into public.credit_balances (user_id, balance)
  values (new.id, 0);

  return new;
end;
$$;

-- the same grants as in 0001
revoke all on function public.handle_new_user() from public, anon, authenticated;

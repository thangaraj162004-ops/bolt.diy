import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * Task 13D: no free plan, so a new sign-up starts with 0 credits.
 * 0011 replaces handle_new_user() (0001 has already run and is not edited).
 * The SQL was also run against a local Postgres 16 after 0001: a new user got a
 * balance of 0 and no ledger row; an existing user kept 20 and their ledger row.
 */
const read = (name: string) => readFileSync(new URL(`../../../supabase/migrations/${name}`, import.meta.url), 'utf8');

const sql = read('0011_no_signup_credits.sql');
const body = sql.slice(sql.indexOf('as $$'), sql.lastIndexOf('$$;'));

describe('0011_no_signup_credits.sql', () => {
  it('replaces handle_new_user() as the same kind of function (security definer, empty search_path)', () => {
    expect(sql).toMatch(
      /create or replace function public\.handle_new_user\(\)\s+returns trigger\s+language plpgsql\s+security definer\s+set search_path = ''/,
    );
    expect(sql).toContain('revoke all on function public.handle_new_user() from public, anon, authenticated;');
  });

  it('still creates the profile and a balance row, at 0, and writes no signup bonus', () => {
    expect(body).toContain('insert into public.profiles (id, email)');
    expect(body).toMatch(/insert into public\.credit_balances \(user_id, balance\)\s+values \(new\.id, 0\);/);
    expect(body).not.toMatch(/credit_ledger/);
    expect(body).not.toMatch(/signup bonus/);
    expect(body).not.toMatch(/\b20\b/);
  });

  it('does not touch existing balances or ledger rows, and keeps the trigger', () => {
    expect(sql).not.toMatch(/\b(update|delete from|truncate)\b/i);
    expect(sql).not.toMatch(/drop trigger|create trigger/i);
  });

  it('0001 is left as it was (it has already run in Supabase)', () => {
    expect(read('0001_users_and_credits.sql')).toContain("values (new.id, 20, 'signup bonus');");
  });
});

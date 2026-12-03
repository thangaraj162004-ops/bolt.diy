import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * Task 13C-check: the sign-up guard migration keeps to the official Before User
 * Created hook contract (as checked by the owner on the Supabase page). The SQL
 * itself was also run against a local Postgres 16; this test guards the rules
 * in the file so a later edit cannot break them unnoticed.
 */
const sql = readFileSync(new URL('../../../supabase/migrations/0010_signup_guard.sql', import.meta.url), 'utf8');
const hook = sql.slice(sql.indexOf('create or replace function public.hook_before_user_created'));

describe('0010_signup_guard.sql: the Before User Created hook', () => {
  it('is (event jsonb) returns jsonb, plpgsql, and reads the email from event.user.email', () => {
    expect(hook).toMatch(/hook_before_user_created\(event jsonb\)\s+returns jsonb\s+language plpgsql/);
    expect(hook).toContain("event -> 'user' ->> 'email'");
  });

  it("allows with '{}' and refuses with {error: {message, http_code: 400}} (a 4xx code)", () => {
    expect(hook).toContain("return '{}'::jsonb;");

    const refusals = [
      ...hook.matchAll(/'error', jsonb_build_object\(\s*'message', '([^']+)',\s*'http_code', (\d+)\s*\)/g),
    ];
    expect(refusals.map((match) => match[1])).toEqual([
      'This email address is not allowed. Please use a different email.',
      'An account already uses this Gmail address (dots and +tags count as the same address). Log in instead.',
    ]);
    refusals.forEach((match) => expect(Number(match[2])).toBeGreaterThanOrEqual(400));
    refusals.forEach((match) => expect(Number(match[2])).toBeLessThan(500));
  });

  it('never raises: everything is inside one handler that allows the sign-up', () => {
    expect(hook).toMatch(
      /exception when others then\s+-- never block sign-ups because of a problem in this check\s+return '\{\}'::jsonb;/,
    );
    expect(hook).not.toMatch(/\braise\b/i);

    // no email (phone-only, anonymous, some social sign-ins): allowed before any lookup
    expect(hook).toMatch(/if new_email = '' or new_domain = '' then\s+return '\{\}'::jsonb;/);
  });

  it('only supabase_auth_admin may run it; the domain table is not readable from the browser', () => {
    expect(sql).toContain(
      'revoke all on function public.hook_before_user_created(jsonb) from public, anon, authenticated;',
    );
    expect(sql).toContain('grant execute on function public.hook_before_user_created(jsonb) to supabase_auth_admin;');
    expect(sql).toContain('revoke all on public.disposable_email_domains from public, anon, authenticated;');
    expect(sql).toContain('grant select on public.disposable_email_domains to supabase_auth_admin;');
    expect(sql).toContain('revoke all on function public.normalized_email(text) from public, anon, authenticated;');
  });

  it('has at least 150 lower-case blocked domains', () => {
    const domains = [...sql.matchAll(/^ {2}\('([^']+)'\)/gm)].map((match) => match[1]);

    expect(domains.length).toBeGreaterThanOrEqual(150);
    expect(new Set(domains).size).toBe(domains.length);
    domains.forEach((domain) => expect(domain).toMatch(/^[a-z0-9.-]+\.[a-z]{2,}$/));
  });
});

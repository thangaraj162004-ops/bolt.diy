-- 0010_signup_guard.sql
--
-- Task 13C: block disposable email addresses and repeated Gmail addresses at
-- sign-up, in the database, with Supabase's "Before User Created" auth hook.
--
--   public.disposable_email_domains    the blocked domains (subdomains are blocked too)
--   public.hook_before_user_created    the hook: Supabase Auth calls it before it creates a user
--
-- A sign-up is refused when:
--   * the email's domain, or a domain it is a subdomain of, is in the table;
--   * it is a Gmail address whose normal form (lower case, dots and "+tag"
--     removed from the name, googlemail.com = gmail.com) already belongs to a user.
--
-- After running this file, switch the hook on: Supabase > Authentication >
-- Hooks > Before User Created > Postgres > public.hook_before_user_created
-- (docs/signup-guard.md). Nothing is blocked until the hook is on.
--
-- Only service_role (the server's secret key) can change the domain list; the
-- browser cannot read or change it. Safe to run more than once.

-- ---------------------------------------------------------------- disposable_email_domains

create table if not exists public.disposable_email_domains (
  domain text primary key check (domain = lower(domain) and domain ~ '^[a-z0-9.-]+\.[a-z]{2,}$'),
  created_at timestamptz not null default now()
);

alter table public.disposable_email_domains enable row level security;

revoke all on public.disposable_email_domains from public, anon, authenticated;
grant select, insert, update, delete on public.disposable_email_domains to service_role;

-- the hook runs as supabase_auth_admin: it may only read the list
grant usage on schema public to supabase_auth_admin;
grant select on public.disposable_email_domains to supabase_auth_admin;

drop policy if exists "Auth hook reads disposable domains" on public.disposable_email_domains;
create policy "Auth hook reads disposable domains"
  on public.disposable_email_domains for select to supabase_auth_admin
  using (true);

-- a starter list of well-known disposable email services; add more with
-- insert into public.disposable_email_domains (domain) values ('example.com') on conflict do nothing;
insert into public.disposable_email_domains (domain) values
  ('mailinator.com'),
  ('mailinator.net'),
  ('mailinator2.com'),
  ('mailinater.com'),
  ('notmailinator.com'),
  ('tmailinator.com'),
  ('sogetthis.com'),
  ('mailin8r.com'),
  ('binkmail.com'),
  ('bobmail.info'),
  ('chammy.info'),
  ('reallymymail.com'),
  ('suremail.info'),
  ('thisisnotmyrealemail.com'),
  ('tradermail.info'),
  ('veryrealemail.com'),
  ('zippymail.info'),
  ('safetymail.info'),
  ('spamherelots.com'),
  ('spamhereplease.com'),
  ('sendspamhere.com'),
  ('letthemeatspam.com'),
  ('monumentmail.com'),
  ('mailtothis.com'),
  ('streetwisemail.com'),
  ('guerrillamail.com'),
  ('guerrillamail.net'),
  ('guerrillamail.org'),
  ('guerrillamail.biz'),
  ('guerrillamail.de'),
  ('guerrillamail.info'),
  ('guerrillamailblock.com'),
  ('grr.la'),
  ('sharklasers.com'),
  ('pokemail.net'),
  ('spam4.me'),
  ('yopmail.com'),
  ('yopmail.net'),
  ('yopmail.fr'),
  ('cool.fr.nf'),
  ('jetable.fr.nf'),
  ('nospam.ze.tc'),
  ('nomail.xl.cx'),
  ('mega.zik.dz'),
  ('speed.1s.fr'),
  ('courriel.fr.nf'),
  ('moncourrier.fr.nf'),
  ('monemail.fr.nf'),
  ('monmail.fr.nf'),
  ('10minutemail.com'),
  ('10minutemail.net'),
  ('20minutemail.com'),
  ('zehnminutenmail.de'),
  ('temp-mail.org'),
  ('temp-mail.io'),
  ('tempmailo.com'),
  ('tempail.com'),
  ('tempinbox.com'),
  ('tempr.email'),
  ('temporaryinbox.com'),
  ('tmpmail.org'),
  ('tmpmail.net'),
  ('mytemp.email'),
  ('tempemail.net'),
  ('tempymail.com'),
  ('tempomail.fr'),
  ('temporarily.de'),
  ('trashmail.com'),
  ('trashmail.net'),
  ('trashmail.de'),
  ('trashmail.me'),
  ('trashmail.at'),
  ('trashmail.io'),
  ('trashmail.ws'),
  ('trash-mail.at'),
  ('trash-mail.com'),
  ('trash-mail.de'),
  ('trashemail.de'),
  ('trashymail.com'),
  ('trashdevil.com'),
  ('trash2009.com'),
  ('mytrashmail.com'),
  ('wegwerfmail.de'),
  ('wegwerfmail.net'),
  ('wegwerfmail.org'),
  ('einrot.com'),
  ('armyspy.com'),
  ('cuvox.de'),
  ('dayrep.com'),
  ('fleckens.hu'),
  ('gustr.com'),
  ('jourrapide.com'),
  ('rhyta.com'),
  ('superrito.com'),
  ('teleworm.us'),
  ('throwawaymail.com'),
  ('maildrop.cc'),
  ('mailnesia.com'),
  ('mailcatch.com'),
  ('getnada.com'),
  ('dispostable.com'),
  ('fakeinbox.com'),
  ('emailondeck.com'),
  ('mintemail.com'),
  ('mohmal.com'),
  ('mailpoof.com'),
  ('mailsac.com'),
  ('inboxkitten.com'),
  ('spamgourmet.com'),
  ('spamgourmet.net'),
  ('spamgourmet.org'),
  ('spambox.us'),
  ('spamex.com'),
  ('spamfree24.org'),
  ('spamhole.com'),
  ('spaml.com'),
  ('spambog.com'),
  ('spambog.de'),
  ('spambog.ru'),
  ('spamavert.com'),
  ('spambob.com'),
  ('spamcero.com'),
  ('spamday.com'),
  ('spamfree.eu'),
  ('spamgoes.in'),
  ('spaminator.de'),
  ('spamkill.info'),
  ('spammotel.com'),
  ('spamobox.com'),
  ('spamslicer.com'),
  ('spamspot.com'),
  ('spamthis.co.uk'),
  ('spamtrail.com'),
  ('discard.email'),
  ('discardmail.com'),
  ('discardmail.de'),
  ('dropmail.me'),
  ('10mail.org'),
  ('yomail.info'),
  ('emlpro.com'),
  ('emlhub.com'),
  ('emltmp.com'),
  ('harakirimail.com'),
  ('incognitomail.com'),
  ('incognitomail.org'),
  ('jetable.org'),
  ('jetable.com'),
  ('jetable.net'),
  ('mailexpire.com'),
  ('mailmetrash.com'),
  ('mailmoat.com'),
  ('mailzilla.com'),
  ('meltmail.com'),
  ('nobulk.com'),
  ('noclickemail.com'),
  ('nowmymail.com'),
  ('objectmail.com'),
  ('obobbo.com'),
  ('oneoffemail.com'),
  ('onewaymail.com'),
  ('pookmail.com'),
  ('slopsbox.com'),
  ('mailforspam.com'),
  ('mail-temporaire.fr'),
  ('0815.ru'),
  ('0-mail.com'),
  ('deadaddress.com'),
  ('despam.it'),
  ('devnullmail.com'),
  ('dodgeit.com'),
  ('dodgit.com'),
  ('dontreg.com'),
  ('dontsendmespam.de'),
  ('dump-email.info'),
  ('dumpmail.de'),
  ('dumpyemail.com'),
  ('ephemail.net'),
  ('get2mail.fr'),
  ('haltospam.com'),
  ('hidemail.de'),
  ('ieatspam.eu'),
  ('ieatspam.info'),
  ('inboxclean.com'),
  ('inboxclean.org'),
  ('kurzepost.de'),
  ('lortemail.dk'),
  ('mail4trash.com'),
  ('mailguard.me'),
  ('mailscrap.com'),
  ('nomail2me.com'),
  ('nospamfor.us'),
  ('nospammail.net'),
  ('nurfuerspam.de'),
  ('quickinbox.com'),
  ('recyclemail.dk'),
  ('schrott-email.de'),
  ('shitmail.me'),
  ('shitware.nl'),
  ('sneakemail.com'),
  ('sofort-mail.de'),
  ('spam.la'),
  ('spam.su'),
  ('spamail.de'),
  ('tempe-mail.com'),
  ('thanksnospam.info'),
  ('whyspam.me'),
  ('willselfdestruct.com'),
  ('wuzupmail.net')
on conflict (domain) do nothing;

-- ---------------------------------------------------------------- Gmail normal form

-- "J.Doe+shop@GoogleMail.com" -> "jdoe@gmail.com"; other addresses: lower case only
create or replace function public.normalized_email(email text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when split_part(lower(trim(email)), '@', 2) in ('gmail.com', 'googlemail.com')
      then replace(split_part(split_part(lower(trim(email)), '@', 1), '+', 1), '.', '') || '@gmail.com'
    else lower(trim(email))
  end;
$$;

revoke all on function public.normalized_email(text) from public, anon, authenticated;
grant execute on function public.normalized_email(text) to supabase_auth_admin, service_role;

-- ---------------------------------------------------------------- the hook

-- Input: the hook event (jsonb): {"metadata": {...}, "user": {"id", "email", "app_metadata",
-- "user_metadata", "identities", "is_anonymous", ...}}. The new user is not in auth.users yet.
-- Output: '{}' to allow the sign-up, or
--   {"error": {"message": "...", "http_code": 400}} (a 4xx code) to refuse it with that message.
--
-- It must never raise: an error in this function could block EVERY sign-up. So
-- anything unexpected (no email: phone-only, anonymous or some social sign-ins;
-- odd input; a missing table or permission) allows the sign-up ('{}').
create or replace function public.hook_before_user_created(event jsonb)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  -- named so they never clash with table columns (email, domain)
  new_email text;
  new_domain text;
begin
  begin
    new_email := lower(trim(coalesce(event -> 'user' ->> 'email', '')));
    new_domain := split_part(new_email, '@', 2);

    if new_email = '' or new_domain = '' then
      return '{}'::jsonb;
    end if;

    -- the domain itself, or any domain it is a subdomain of (mail.mailinator.com -> mailinator.com)
    if exists (
      select 1
        from public.disposable_email_domains d
       where new_domain = d.domain or new_domain like '%.' || d.domain
    ) then
      return jsonb_build_object(
        'error', jsonb_build_object(
          'message', 'This email address is not allowed. Please use a different email.',
          'http_code', 400
        )
      );
    end if;

    -- one account per Gmail inbox: dots, "+tags" and googlemail.com do not make a new address
    -- (auth.users belongs to supabase_auth_admin, which runs this hook, so it can read it)
    if new_domain in ('gmail.com', 'googlemail.com') and exists (
      select 1
        from auth.users u
       where split_part(lower(u.email), '@', 2) in ('gmail.com', 'googlemail.com')
         and public.normalized_email(u.email) = public.normalized_email(new_email)
    ) then
      return jsonb_build_object(
        'error', jsonb_build_object(
          'message', 'An account already uses this Gmail address (dots and +tags count as the same address). Log in instead.',
          'http_code', 400
        )
      );
    end if;

    return '{}'::jsonb;
  exception when others then
    -- never block sign-ups because of a problem in this check
    return '{}'::jsonb;
  end;
end;
$$;

-- only Supabase Auth may run the hook
revoke all on function public.hook_before_user_created(jsonb) from public, anon, authenticated;
grant execute on function public.hook_before_user_created(jsonb) to supabase_auth_admin;

# Sign-up guard: disposable emails and repeated Gmail addresses (Task 13C)

The check runs in the database. Supabase's **Before User Created** auth hook
calls `public.hook_before_user_created` before it creates a new user. A sign-up
is refused when:

- the email's domain, or a domain it is a subdomain of, is in
  `public.disposable_email_domains` (starter list: 208 well-known disposable
  services). The message is "This email address is not allowed. Please use a
  different email."
- it is a Gmail address that already belongs to someone, counting dots,
  `+tags` and `googlemail.com` as the same address. The message is "An account
  already uses this Gmail address (dots and +tags count as the same address).
  Log in instead."

The sign-in dialog shows these messages as they are. Nothing is blocked until
you switch the hook on (step 2).

> **Checked against the official Supabase page (Task 13C-check):**
> - The input is `event` (jsonb) with `metadata` and `user`. The email is at
>   `event -> 'user' ->> 'email'`, and the user is not in `auth.users` yet.
> - Allow: `{}`. Refuse: `{"error": {"message": "...", "http_code": 400}}`,
>   where a 4xx code is needed to block.
> - The function is `(event jsonb) returns jsonb`, plpgsql. Execute is
>   granted to `supabase_auth_admin` and revoked from `authenticated`, `anon`
>   and `public`. The domain table gets the same grants and revokes.
>
> **Safety:** the function never raises. A sign-up with no email (phone-only,
> anonymous or some social sign-ins), odd input, or any problem inside it
> (for example a missing table or permission) is **allowed**, so a fault can
> never block all sign-ups. This was tested on a local Postgres 16.
>
> **Not known:** the Supabase page does not say whether this hook is on the
> Free plan. If **Before User Created** is not offered in step 2, your plan
> does not have it: stop there and tell me.

## 1. Run migration 0010 in Supabase (once)

1. Open **supabase.com** in Chrome and sign in, then open the project **"CodeApp AI"**.
2. Open the menu (☰), tap **SQL Editor**, then **New query**.
3. In this repository, open `supabase/migrations/0010_signup_guard.sql`, tap
   **Raw**, select all and copy.
4. Paste it into the query box and tap **Run**. You should see "Success. No rows
   returned". It is safe to run again.

## 2. Switch the hook on

1. In the project, open the menu (☰) and tap **Authentication**.
2. Tap **Hooks**. On some versions it is under **Authentication > Auth Hooks**.
3. Find **Before User Created** and tap **Add hook** (or **Enable**).
4. Choose **Postgres** (Postgres function) as the type.
5. Schema **public**, function **hook_before_user_created**.
6. Tap **Create** or **Save**, and check that the hook shows as enabled.

## 3. Check list

- [ ] **Confirm email is ON**: Authentication > Sign In / Providers > Email >
      **Confirm email**. Without it, anyone can sign up with an address they
      do not own.
- [ ] Try a sign-up with `test@mailinator.com`: the dialog says "This email
      address is not allowed. Please use a different email."
- [ ] Try your own Gmail with a dot or `+test` added: the dialog says that an
      account already uses this Gmail address.
- [ ] A normal new email still signs up.

## Add or remove a blocked domain

In the SQL Editor:

```sql
insert into public.disposable_email_domains (domain) values ('example-temp.com') on conflict do nothing;
delete from public.disposable_email_domains where domain = 'example-temp.com';
```

Only the server's secret key (`service_role`) and the SQL Editor can change the
list. The browser cannot read or change it.

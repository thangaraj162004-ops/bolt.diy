# No free credits at sign-up (Task 13D)

There is no free plan. New users start with **0 credits** and get credits only
by buying a plan.

- Migration `0001_users_and_credits.sql` gave every new user 20 credits and a
  "signup bonus" ledger row. It has already run, so it is not edited.
- `0011_no_signup_credits.sql` replaces the sign-up function
  `handle_new_user()` with the same function. It still creates the profile row
  and the balance row, but the balance starts at **0** and no "signup bonus"
  row is written.
- **Existing users are not changed:** anyone who already got the 20 credits
  keeps them.

## Run it in Supabase (once)

1. Open **supabase.com** in Chrome and sign in, then open the project **"CodeApp AI"**.
2. Open the menu (☰), tap **SQL Editor**, then **New query**.
3. On GitHub, open `supabase/migrations/0011_no_signup_credits.sql` on the
   branch `esbuild-shim-1`, tap **Raw**, select all and copy.
4. Paste it into the query box and tap **Run**. You should see "Success. No rows
   returned". It is safe to run again.

## Check that it worked

1. Sign up with a new test email (confirm it from the email if asked).
2. The credits chip shows **0**.
3. Optional, in the SQL Editor:

   ```sql
   select b.balance, (select count(*) from public.credit_ledger l where l.user_id = b.user_id) as ledger_rows
     from public.credit_balances b join auth.users u on u.id = b.user_id
    where u.email = 'your-test-email@example.com';
   ```

   You should see `balance 0` and `ledger_rows 0`.

## Remove before launch (not changed here)

- `PAYMENT_TEST_INR=1` (Cloudflare runtime variable): makes test orders INR.
- `VITE_PREVIEW_DEMO=1` (Cloudflare build variable): turns on `/preview-demo`.

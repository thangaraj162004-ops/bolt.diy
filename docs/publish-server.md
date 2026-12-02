# Publish: the server side (Task 10D)

A signed-in user with an active paid plan publishes a built site (static files)
and gets a live link:

    https://s-<slug>.<CF_SITES_SUBDOMAIN>.workers.dev
    for example https://s-ab12cd34.crp831035.workers.dev

Each site is **one Cloudflare Worker named `s-<slug>`** with static files only,
in the separate "sites" Cloudflare account (design B in
`docs/publish-plan-b.md`). There is no button yet: this is the server only.

## How it works

Routes (`app/routes/api.publish.ts`, logic in `app/lib/.server/publish/`):

| Route | What it does |
|---|---|
| `POST /api/publish` | Body `{ title, projectId?, slug?, files: [{ path, contentBase64 }] }`. Without `slug`: a new site. With `slug`: updates one of your own live sites. Answers `{ ok, updated, site: { slug, link, title, status, fileCount, totalBytes, ... } }`. |
| `DELETE /api/publish` | Body `{ slug }`. Your own sites only. Deletes the Worker and marks the row `removed`. |
| `GET /api/publish` | Your own sites (live and removed) with links, plus `used` and `limit`. |

Every request needs the Supabase access token in `Authorization: Bearer ...`.

Publishing a new site, in order:
1. Checks: signed in, active plan, at most 10 tries in the last hour, then the
   body (paths, file types, sizes, `index.html`), your plan's site limit and the
   global cap.
2. A random slug of 8 to 10 lowercase letters and digits that is not used yet.
3. Cloudflare (`app/lib/.server/publish/cloudflare.ts`, checked against the official
   "Direct Uploads" docs): upload session with the file list and hashes, upload
   the files Cloudflare asks for, deploy the Worker, turn on its workers.dev link.
   - The site gets `not_found_handling: single-page-application` (a page link
     that does not match a file shows `index.html`).
   - It gets a `_headers` file: `X-Content-Type-Options: nosniff` and
     `Referrer-Policy: strict-origin-when-cross-origin`.
   - The Worker runs no user code. The API needs one script, so every site gets
     the same tiny fixed script, which only answers "Not found" for a missing
     file. Page views are static-file requests: free and unlimited.
4. Saves the row in `published_sites`. If anything fails after the Worker may
   exist, the Worker is deleted again, so no slot is wasted. A failed update
   leaves the old version live.

Error answers look like `{ error: true, code, message, statusCode }`. The codes
are: `publish_unavailable`, `login_required`, `plan_required`, `site_limit`
(with `used` and `limit`), `global_limit`, `rate_limited`, `bad_request`,
`empty_site`, `no_index`, `too_many_files`, `too_large`, `file_too_large`,
`bad_path` and `bad_file_type` (with `path`), `site_not_found`, `deploy_failed`,
`remove_failed` and `server_error`.

## Limits

All are in `app/lib/publish/limits.ts`:

- Live sites per user: **Pro 5, Ultra 20** (Enterprise 20 for now). You need an
  active plan (`profiles.plan_until` in the future).
- **90 live sites in total.** The free Cloudflare account allows 100 Workers,
  and the test Worker `codeapp-site` uses one.
- Per site: at most **10 MB in total, 500 files, 25 MiB per file**. Sizes are
  counted from the data itself, never taken from the browser.
- **10 publish or update tries per hour** per user. A try that reached
  Cloudflare counts even if it failed; a request refused at once (bad file) does not.
- File types: `html css js mjs json txt svg png jpg jpeg webp gif ico woff woff2`.
  Everything else is refused (`php`, `exe`, `wasm`, `zip`, no extension, ...).
- Paths must be relative: no leading `/`, no `..`, no empty parts, no hidden files
  (`.env`), no backslashes or spaces, at most 200 characters. `index.html` must
  be at the top.

## Secrets

These are runtime secrets on the `codeapp-ai` Worker (already set). They are never
`VITE_`, never sent to the browser and never logged:

- `CF_SITES_API_TOKEN`: the sites account token (*Workers Scripts: Edit*, that account only)
- `CF_SITES_ACCOUNT_ID`: the sites account's ID
- `CF_SITES_SUBDOMAIN`: only the name, for example `crp831035` (without `.workers.dev`)

The routes also use `SUPABASE_SECRET_KEY` and `VITE_SUPABASE_URL`, like payments.
If any of these is missing, every publish route answers **503** "Publishing is not
set up on this server yet." and changes nothing.

## Take a site down by hand

1. In the **sites** Cloudflare account, open **Workers & Pages**.
2. Open the Worker **`s-<slug>`** (the slug is in the link).
3. Go to **Settings**, scroll down, tap **Delete**, and confirm.
4. In Supabase, mark the row removed: **SQL Editor > New query**, paste this, put
   in the slug, and tap **Run**:

   ```sql
   update public.published_sites
      set status = 'removed', removed_at = now(), removed_reason = 'taken down by admin', updated_at = now()
    where slug = 'ab12cd34';
   ```

When a user account is deleted, its rows are deleted too, but its Workers stay
in Cloudflare. Delete them by hand as above.

## Run migration 0006 in Supabase (on an Android phone)

1. Open **supabase.com** in Chrome and sign in.
2. Open the project **"CodeApp AI"**.
3. Open the menu (☰, top left) and tap **SQL Editor**.
4. Tap **New query** (or **+**).
5. In this repository, open `supabase/migrations/0006_published_sites.sql`.
   Tap **Raw**, then select all and copy.
6. Paste it into the empty query box and tap **Run**.
   You should see "Success. No rows returned".
7. Check that it worked: tap **New query**, paste this, and tap **Run**:

   ```sql
   select table_name from information_schema.tables
    where table_schema = 'public' and table_name in ('published_sites', 'publish_events');
   ```

   You should see **two rows**: `published_sites` and `publish_events`. You can
   also open **Table Editor** from the menu: both tables are listed, each with
   the "RLS enabled" label.

Run it **once**. A second run fails with "already exists", which is harmless.

## CPU time (Cloudflare free plan: 10 ms per request)

Waiting for Cloudflare and Supabase does not count as CPU time. Reading the
body, checking it and hashing the files does: roughly **10 ms per MB** of site.
- A typical site (one `index.html` of 100 to 300 KB) uses a few milliseconds: fine.
- **Sites over about 1 MB may go over 10 ms.** Cloudflare can then stop the
  request with error 1102.
- If that happens often, either move `codeapp-ai` to the Workers Paid plan
  ($5 a month, 30 s CPU), or lower `MAX_SITE_BYTES` in `app/lib/publish/limits.ts`.

## Not checked against Cloudflare yet

- The multipart format of the file upload (each file is a form part named by
  its hash) follows Wrangler's behaviour; the docs only say "multipart form
  data, base64".
- Free accounts allow 50 outgoing requests per request. A publish uses about 13,
  plus one per upload batch that Cloudflare asks for. More than 30 batches is
  refused as `deploy_failed`.
- Tests use a fake Cloudflare and a fake Supabase. Try one real publish before
  showing the button to users.

## The Publish button (Task 10E)

- **Deploy menu > Publish** opens the Publish dialog: a bottom sheet on phones,
  a centered dialog on wider screens. It shows the site title (editable),
  "x of y sites used" and the plan.
- **Publish** runs the project's `npm run build` in the browser preview. It then
  reads `dist/` plus the files in `public/` that `dist/` does not have, and
  sends them as base64 to `POST /api/publish`. Files of a type that cannot be
  published (for example `.mp4`) are left out and listed. A site over 10 MB is
  refused before uploading.
- The dialog shows "Building...", then "Uploading...", then "Live!" with the
  link and Copy, Open and Share buttons. Share appears only where the browser
  supports it, usually on phones.
- The site is remembered with the project. In this browser it is kept in the
  localStorage key `ca_published_sites`. Online it is the `project_id` on the
  site's row, which is the project's online id once the project is saved
  online, so another device finds it too. Next time the button says
  **Update site** and sends the slug.
- **My sites** is in the account sheet (phone), the account menu (wide touch
  screens) and the Deploy menu (desktop). It lists your sites, and each live
  site's "..." menu has Open, Copy link and Unpublish (Unpublish asks first).
- Code: `app/lib/publish/client.ts` (calls and plain-language errors),
  `app/lib/publish/collect.ts` (build and read files), `app/lib/publish/flow.ts`,
  `app/components/publish/`.

## Run migration 0007 in Supabase (Task 10E-fix3; needed once)

`0007_publish_grants.sql` lets the server (the secret key, role `service_role`)
read and write the publish tables. Without it, every publish fails at step
`list_sites` with `db: 42501` (permission denied). It is safe to run again.

1. Open **supabase.com** in Chrome and sign in.
2. Open the project **"CodeApp AI"**.
3. Open the menu (☰, top left) and tap **SQL Editor**.
4. Tap **New query** (or **+**).
5. In this repository, open `supabase/migrations/0007_publish_grants.sql`.
   Tap **Raw**, then select all and copy.
6. Paste it into the empty query box and tap **Run**. You should see
   "Success. No rows returned".
7. Check that it worked: tap **New query**, paste this, and tap **Run**:

   ```sql
   select table_name, privilege_type from information_schema.role_table_grants
    where grantee = 'service_role' and table_name in ('published_sites', 'publish_events')
    order by table_name, privilege_type;
   ```

   You should see rows for both tables (SELECT, INSERT, ...).
8. In the app, open Deploy > Publish again.

## Reading an error line

The Publish dialog shows, for example,
`Error: server_error (500) · step: list_sites · db: 42501`:
- `step` is where it stopped;
- `db` is the database error code (42501 = no permission: run 0007;
  42P01 or PGRST205 = table missing: run 0006, then 0007);
- `cf` is Cloudflare's HTTP status and error code (for example `403:10000` =
  the token cannot do this: check that it has Workers Scripts: Edit on the
  sites account).

The Worker log has one matching `publish_failed` line. It never contains keys,
tokens, headers or the request body.

## Safety tools (Task 10F)

- **/report**: a public form (no sign-in). Fields: site link (prefilled from
  `?site=`), reason, details (max 500 characters), optional reply email.
  The limit is 5 reports per visitor per hour. The visitor is counted by a
  one-way hash of their IP address; the address itself is never stored.
  Saved in `abuse_reports`.
- **/admin/sites**: for admins only. Admins are the emails in the Worker
  secret `ADMIN_EMAILS`, comma separated, for example
  `you@example.com, partner@example.com`. The server checks it on every admin
  request: someone who is not signed in gets 401, and anyone else gets 403.
  The page shows open reports and all sites, with these buttons:
  - **Unpublish**: the same Cloudflare call as the owner's Unpublish;
  - **Block this user** / **Unblock user**: kept in `publish_blocks`; a blocked
    user's publish answers "This account can no longer publish sites";
  - **Close report**.

  Each action is saved in `publish_events` with `admin_id`.
- **/terms-sites**: the terms for published sites. They are a DRAFT, to be
  reviewed with a lawyer before launch. They are linked from the Publish
  dialog, My sites, the start page footer and the report page. The footer
  also has "Report abuse".

### Run migration 0008 in Supabase (needed once)

1. Open **supabase.com** in Chrome and sign in, then open the project
   **"CodeApp AI"**.
2. Open the menu (☰), tap **SQL Editor**, then **New query**.
3. In this repository, open `supabase/migrations/0008_abuse_reports.sql`, tap
   **Raw**, select all and copy.
4. Paste it into the query box and tap **Run**. You should see
   "Success. No rows returned". It is safe to run again.
5. Check: **New query**, paste this, and tap **Run**:

   ```sql
   select table_name from information_schema.tables
    where table_schema = 'public' and table_name in ('abuse_reports', 'publish_blocks');
   ```

   You should see two rows.

### Add the ADMIN_EMAILS secret in Cloudflare

Cloudflare dashboard > **Workers & Pages** > **codeapp-ai** > **Settings** >
**Variables and Secrets** > **Add**. Choose type **Secret**, name
`ADMIN_EMAILS`, and for the value the email you sign in to CodeApp AI with.
Use commas to add more than one. Then **Deploy**. Without it, nobody is an
admin.

## When a plan ends (Task 10G)

- A plan is active while `profiles.plan_until` is in the future, as payments
  set it. Nothing new decides this.
- When a plan has ended, its published sites stay live for **14 days**
  (`PLAN_GRACE_DAYS` in `app/lib/publish/limits.ts`). My sites shows "Your plan
  ended. This site goes offline on <date>." with a **Buy credits** button.
- After that, the cleanup unpublishes them. It uses the same Cloudflare delete
  as Unpublish, marks the site removed with the reason `plan_ended` (My sites
  shows "Offline: plan ended"), and logs each one in `publish_events`
  (`cleanup_plan_ended`). The project and its files stay saved.
- If the plan comes back, publishing the same project again brings back the
  same link: the removed row keeps the slug, so nobody else can take it.
- The cleanup runs **once a day at 03:23 UTC** (the cron trigger in
  `wrangler.jsonc`, handled by `scheduled` in `workers/app.ts`). Admins can also
  tap **Run cleanup now** on `/admin/sites` (`POST /api/admin/cleanup`).
  - Each run removes at most 20 sites; the rest wait for the next run.
  - One failure does not stop the others; a failed site stays live and is tried
    again next run.
  - Sites whose owner has no plan end date are never removed.
- Deleted accounts: the app has no "delete my account" feature. An account
  deleted in the Supabase dashboard also deletes its `published_sites` rows,
  but its Workers stay live. Unpublish its sites first, on `/admin/sites`.

### Run migration 0009 in Supabase (needed once)

1. supabase.com > project **"CodeApp AI"** > ☰ > **SQL Editor** > **New query**.
2. Paste all of `supabase/migrations/0009_plan_cleanup.sql` (open it on GitHub,
   tap **Raw**, select all and copy), then tap **Run**. You should see
   "Success. No rows returned". It is safe to run again.
3. Check: **New query**, paste this, and tap **Run**:

   ```sql
   select pg_get_constraintdef(oid) from pg_constraint where conname = 'publish_events_action_check';
   ```

   The answer should include `cleanup_plan_ended`.

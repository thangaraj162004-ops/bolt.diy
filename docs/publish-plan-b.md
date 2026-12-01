# Publish plan B (Task 10B): research and plan

Status: **PLAN ONLY.** No app code is written for this yet.

Goal: a signed-in user presses **Publish** and gets a live link to the site
they built. It must cost **nothing** until there is income. We use the separate
free Cloudflare account that already serves the test Worker
`codeapp-site.<account>.workers.dev`. There is no custom domain yet.

> **Important: the numbers below are NOT checked yet.**
> This session's network could not reach developers.cloudflare.com (the request
> to allow it was declined), so every number comes from memory of the docs and is
> marked **(check)**. Before any code is written, open the pages in section 6
> and correct this file. The designs and the recommendation do not depend
> on the exact numbers, only on their size (about 100 versus thousands).

---

## 1. What a published site is

`npm run build` in our in-browser preview writes **one file**, `dist/index.html`.
The app's JavaScript and CSS are inlined into it, and packages load from esm.sh.
Usually a site is **one HTML file**.

The exception is pictures and other files in `public/` that the page loads by an
absolute path, such as `/logo.png` or `/assets/hero.jpg`. Those must be uploaded
too, and their paths must still work after publishing.

---

## 2. Free plan numbers (from memory, **check** each one)

| Product | Free plan limit (check) |
|---|---|
| **Pages** | 100 projects per account (can ask for more); 500 builds per month (it is unclear whether Direct Uploads count); 20,000 files per site; 25 MiB per file; static requests free and unlimited |
| Pages upload | Drag-and-drop in the dashboard: up to 1,000 files. Wrangler: up to 20,000. **There is no documented public REST API for uploading files**: Wrangler uses internal endpoints that may change. |
| Pages links | `<project>.pages.dev` (the project name is global on pages.dev, so a name can be taken); each branch: `<branch>.<project>.pages.dev` (branch name shortened to about 28 characters) |
| **Workers** | 100,000 requests per day per account; 10 ms CPU per request; **100 Workers per account**; 3 MB script (compressed) |
| Workers static assets | 20,000 files per Worker version; 25 MiB per file; **requests for static files are free and unlimited** and do not count toward the 100,000 per day |
| Workers asset upload | **Documented API** in 3 steps: (1) start an upload session with a list of files and their hashes; (2) upload the files it asks for; (3) deploy the Worker script with the completion token. |
| workers.dev | `<worker>.<account-subdomain>.workers.dev`. **No wildcard and no deeper subdomains.** Preview links look like `<alias>-<worker>.<account-subdomain>.workers.dev`. |
| **KV** | 100,000 reads per day; **1,000 writes per day**; 1,000 deletes and 1,000 lists per day; 1 GB storage; 25 MiB per value; changes can take up to about 60 s to show everywhere |
| **R2** | 10 GB storage; 1 million writes (Class A) and 10 million reads (Class B) per month; no egress fees. **R2 needs a payment card on the account even on the free tier**, so a bill is possible. |
| Over the limit on the free plan | Worker requests fail with an error until the daily reset (00:00 UTC). **No charge.** |

---

## 3. The three designs

### A) One Pages project per published site
- **First limit:** 100 projects per account, so about 100 sites.
- **Variant A2:** one project `codeapp-sites` and one *branch* per site gives
  `my-shop.codeapp-sites.pages.dev`. That avoids the project limit.
- **Link:** `my-shop.pages.dev` (name may be taken) or, with A2,
  `my-shop.codeapp-sites.pages.dev`. Works **with no domain** (pages.dev allows it).
- **Absolute `/assets` paths:** work, because each site has its own host name.
- **Unpublish:** delete the project (A) or that branch's deployments (A2;
  deployments a branch link still points to need a "force" delete).
- **Abuse:** each site is its own origin (good). Take a site down by deleting it.
- **Main risk:** **no documented upload API** (only Wrangler's internal calls),
  and it is unclear whether Direct Uploads count toward the 500 per month.

### B) One Worker (with static assets) per published site
- **First limit:** **100 Workers per account**, and the test Worker uses one,
  so about **99 sites**.
- **Link:** `my-shop.<account>.workers.dev`. Works **with no domain**: it is
  the normal one-level Worker link, no wildcard needed.
- **Absolute `/assets` paths:** work, because each site has its own host name.
- **Cost:** page views are static asset requests: free, unlimited, and **not**
  counted in the 100,000 per day.
- **Unpublish:** delete the Worker (one API call). The link stops at once.
- **Abuse:** each site is its own origin, so one site cannot read another
  site's storage or cookies. Take a site down by deleting its Worker.
- **Effort:** a documented upload API (start session, upload, deploy) plus one
  call to turn on its workers.dev link.

### C) One router Worker that reads every site from KV or R2
- **First limit:** **100,000 page views per day in total** (every view runs the
  Worker), then all sites show an error until the reset. With KV: **1,000 publishes
  per day** (writes). With R2: 1 million writes per month, but it **needs a
  payment card**, so a charge is possible. That breaks "zero cost".
- **Link with no domain: by path only.**
  `codeapp-site.<account>.workers.dev/s/my-shop/`. A link like
  `my-shop.codeapp-site.<account>.workers.dev` is **not possible**: workers.dev
  has no wildcard. Subdomain links need our own domain.
- **Absolute `/assets` paths: they break under a path prefix.** The page asks for
  `/assets/hero.jpg`, not `/s/my-shop/assets/hero.jpg`. Fixes: rewrite the paths
  when publishing, inline small pictures as `data:` links, or guess the site from
  the `Referer` header (fragile). Every fix adds code and edge cases.
- **Unpublish:** delete the site's keys. KV may keep serving the old copy for
  up to about 60 s.
- **Abuse and safety: the weak point.** All sites share **one origin**, so a page
  from one site can read and change another site's `localStorage`, IndexedDB and
  script cookies (for example a shop cart). The only full fix, a "sandbox" CSP
  header, also blocks `localStorage`, which many generated apps use.
  Also, if Cloudflare acts on an abuse report against one bad site, the whole
  shared host can go down, taking every site with it.
- **Scales to many sites:** yes. KV holds 1 GB, which is thousands of small sites.

### Side by side

| | A) Pages per site (A2: branches) | **B) Worker per site** | C) Router Worker + KV/R2 |
|---|---|---|---|
| Works with no domain | Yes | **Yes** | Only by path (`/s/name/`) |
| Link | `name.codeapp-sites.pages.dev` | `name.<account>.workers.dev` | `codeapp-site.<account>.workers.dev/s/name/` |
| First free limit hit | 100 projects (A); unclear upload quota (A2) | **~99 sites** (100 Workers) | 100,000 views/day for all sites; 1,000 publishes/day (KV) |
| Page views cost | Free, unlimited | **Free, unlimited** | Counted, 100,000/day |
| `/assets/...` paths | Work | **Work** | Break; need rewriting |
| Each site its own origin | Yes | **Yes** | No (shared storage and cookies) |
| Upload API | Not documented | **Documented** | Documented (KV/R2) |
| Unpublish | Delete project or deployments | **Delete Worker (instant)** | Delete keys (up to ~60 s) |
| Zero-cost guarantee | Yes | **Yes** | KV yes; R2 needs a card |
| Code effort | Medium, risky API | **Small to medium** | Medium (router, path fixes, cache) |

---

## 4. Recommendation

**At launch (no domain): design B, one Worker per published site, in the
separate free account.**
- Simple, uses documented APIs only, and has the lowest risk.
- Each site is its own origin, `/assets` paths just work, and views are free and
  unlimited.
- Unpublish and takedown are one API call.
- The known limit is about 99 sites. Set a hard server cap (for example
  **90 sites in total**) and plan limits per user (for example Pro 3, Ultra 10).
  When the total passes about 70, move to the "later" design.

**Later (with a domain, for example `codeappsites.com`, about $10 a year):
design C on wildcard subdomains.**
- One router Worker on the route `*.codeappsites.com/*` reads the host name
  (`my-shop.codeappsites.com`) and serves that site's files from KV.
- Each site is then its own origin again, `/assets` paths work, and there is no
  site-count limit.
- The page-view limit (100,000 per day) then applies; that is the point to buy
  the $5 Workers plan, when there is income.
- Move existing B sites by copying their files to KV and deleting their Workers.

Rules for both:
- Only **signed-in** users with an active plan can publish; the **server**
  checks the plan, the per-user limit and the total cap.
- Site names: `a-z`, `0-9` and `-`, 3 to 40 characters, unique, not reserved
  (`www`, `admin`, `api`, `codeapp`, `login`, `pay` and similar).
- Size cap per publish (for example 5 MB in total, 50 files) and a rate limit
  (for example 10 publishes per hour per user).
- The server records owner, name, link and time in a table (RLS: users read their
  own rows only).
- Unpublish button for the owner; an admin takedown; a "Report abuse" link
  and short terms before public launch. Sites are never served on the app's
  own domain.

---

## 5. Cloudflare API token and secrets

Create **one** token in the **separate sites account** (My Profile → API Tokens →
Create Token → Custom token):

| Permission | Level | Why |
|---|---|---|
| Account → **Workers Scripts** → **Edit** | Only the sites account (Account Resources: include that one account) | Upload a site's files, deploy its Worker, turn on its workers.dev link, delete it |

Nothing else: no Zone permissions, no DNS, no Pages, no KV, no R2, and not "All
accounts". Optionally add a **TTL** (end date) and **IP filtering** to the
token. Later, for design C, create a **new** token with
*Account → Workers KV Storage → Edit* on that account only.

Three **runtime** secrets on the `codeapp-ai` Worker (Settings → Variables and
Secrets, type **Secret**; never `VITE_`, never build variables, never in chat):

| Secret name | What goes in it |
|---|---|
| `CF_SITES_ACCOUNT_ID` | The sites account's Account ID (shown on its overview page) |
| `CF_SITES_API_TOKEN` | The token above |
| `CF_SITES_SUBDOMAIN` | The sites account's workers.dev subdomain (the `<account>` part of `codeapp-site.<account>.workers.dev`) |

If any of these is missing, the publish route will answer 503 and change nothing.

---

## 6. Check these pages before coding (task 10C)

Open each page and correct section 2 where it differs:
- Workers limits: developers.cloudflare.com/workers/platform/limits/
  (Workers per account, requests per day, assets per version)
- Static assets billing: developers.cloudflare.com/workers/static-assets/billing-and-limitations/
  (are asset requests free and not counted?)
- Asset upload API: developers.cloudflare.com/workers/static-assets/direct-upload/
- workers.dev links: developers.cloudflare.com/workers/configuration/routing/workers-dev/
- Pages limits: developers.cloudflare.com/pages/platform/limits/
- KV limits: developers.cloudflare.com/kv/platform/limits/
- R2 pricing: developers.cloudflare.com/r2/pricing/
- Token permission names: developers.cloudflare.com/fundamentals/api/reference/permissions/

The most important check: **"Workers per account" on the free plan**, and
**that static asset requests are free and uncounted**. If either is wrong,
design B loses its advantage and design C (by path, with KV) becomes the
launch choice.

---

## 7. Next small tasks

- **10C:** check section 6; migration `published_sites` (owner, name, link,
  status, times; unique name; RLS read own rows; server-only writes) and the limits.
- **10D:** `POST /api/publish` and `POST /api/unpublish` (server only): checks,
  upload session, upload, deploy, workers.dev on, save row. Tests with a fake
  Cloudflare API.
- **10E:** Publish button and dialog (name, build, upload, show link with Copy
  and Open).
- **10F:** My sites list, Unpublish, admin takedown, Report abuse link, terms.

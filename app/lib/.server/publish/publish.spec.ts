import { describe, expect, it, vi } from 'vitest';
import { assetHash, SITE_HEADERS } from './cloudflare';
import { parsePublishBody, publishSite, randomSlug, unpublishSite, listSites, type PublishDeps } from './publish';
import {
  GLOBAL_LIVE_SITES_CAP,
  MAX_PUBLISHES_PER_HOUR,
  MAX_SITE_FILES,
  pathProblem,
  sanitizeTitle,
  siteLink,
} from '~/lib/publish/limits';

/* ---------------------------------------------------------------- a fake Supabase (in memory) */

type Row = Record<string, any>;

function fakeSupabase(tables: Record<string, Row[]>, users: Record<string, string>) {
  class Query {
    private _filters: Array<(row: Row) => boolean> = [];
    private _mode: 'select' | 'insert' | 'update' = 'select';
    private _head = false;
    private _patch: Row = {};
    private _inserted: Row[] = [];

    constructor(private _table: string) {
      tables[_table] ??= [];
    }

    select(_columns?: string, options?: { count?: string; head?: boolean }) {
      this._head = options?.head === true;
      return this;
    }

    insert(row: Row) {
      this._mode = 'insert';
      this._inserted = [{ id: tables[this._table].length + 1, created_at: new Date().toISOString(), ...row }];
      tables[this._table].push(...this._inserted);

      return this;
    }

    update(patch: Row) {
      this._mode = 'update';
      this._patch = patch;

      return this;
    }

    eq(column: string, value: unknown) {
      this._filters.push((row) => row[column] === value);
      return this;
    }

    in(column: string, values: unknown[]) {
      this._filters.push((row) => values.includes(row[column]));
      return this;
    }

    gte(column: string, value: string) {
      this._filters.push((row) => String(row[column]) >= value);
      return this;
    }

    order() {
      return this;
    }

    limit() {
      return this;
    }

    private _rows(): Row[] {
      if (this._mode === 'insert') {
        return this._inserted;
      }

      const matching = tables[this._table].filter((row) => this._filters.every((filter) => filter(row)));

      if (this._mode === 'update') {
        matching.forEach((row) => Object.assign(row, this._patch));
      }

      return matching;
    }

    async maybeSingle() {
      return { data: this._rows()[0] ?? null, error: null };
    }

    async single() {
      const [row] = this._rows();
      return row ? { data: row, error: null } : { data: null, error: { message: 'no rows' } };
    }

    then(resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) {
      const rows = this._rows();
      const result = this._head ? { count: rows.length, error: null, data: null } : { data: rows, error: null };

      return Promise.resolve(result).then(resolve, reject);
    }
  }

  const client = {
    from: (table: string) => new Query(table),
    auth: {
      getUser: async (token: string) =>
        users[token] ? { data: { user: { id: users[token] } }, error: null } : { data: { user: null }, error: {} },
    },
  };

  return vi.fn(() => client) as unknown as NonNullable<PublishDeps['createSupabase']>;
}

/* ---------------------------------------------------------------- a fake Cloudflare API */

function fakeCloudflare(options: { failAt?: 'session' | 'upload' | 'deploy' | 'subdomain' | 'delete' } = {}) {
  const calls: Array<{ method: string; path: string; auth: string | null; body?: unknown }> = [];
  const workers = new Set<string>();

  const fetchFn = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const path = url.pathname.replace('/client/v4/accounts/acc123/workers', '');
    const method = init.method ?? 'GET';
    const auth = new Headers(init.headers).get('authorization');
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body;
    calls.push({ method, path, auth, body });

    const step = path.endsWith('/assets-upload-session')
      ? 'session'
      : path.startsWith('/assets/upload')
        ? 'upload'
        : path.endsWith('/subdomain')
          ? 'subdomain'
          : method === 'PUT'
            ? 'deploy'
            : method === 'DELETE'
              ? 'delete'
              : 'other';

    const name = path.split('/')[2];

    if (step === 'deploy') {
      // the script exists even if the step is then reported as failed
      workers.add(name);
    }

    if (options.failAt === step) {
      return Response.json({ success: false, errors: [{ code: 10000, message: 'nope' }] }, { status: 500 });
    }

    if (step === 'session') {
      const hashes = Object.values((body as { manifest: Record<string, { hash: string }> }).manifest).map(
        (entry) => entry.hash,
      );
      return Response.json({ success: true, result: { jwt: 'upload-jwt', buckets: [hashes] } });
    }

    if (step === 'upload') {
      return Response.json({ success: true, result: { jwt: 'completion-jwt' } }, { status: 201 });
    }

    if (step === 'delete') {
      if (!workers.delete(name)) {
        return Response.json({ success: false, errors: [{ code: 10007 }] }, { status: 404 });
      }

      return new Response(null, { status: 200 });
    }

    return Response.json({ success: true, result: {} });
  });

  return { fetchFn: fetchFn as unknown as typeof fetch, calls, workers };
}

/* ---------------------------------------------------------------- helpers */

const ENV = {
  CF_SITES_API_TOKEN: 'cf-token-secret',
  CF_SITES_ACCOUNT_ID: 'acc123',
  CF_SITES_SUBDOMAIN: 'crp831035',
  SUPABASE_SECRET_KEY: 'sb_secret_x',
  VITE_SUPABASE_URL: 'https://example.supabase.co',
};

const NOW = new Date('2026-12-01T12:00:00Z');
const FUTURE = '2026-12-31T00:00:00Z';

const b64 = (text: string) => Buffer.from(text).toString('base64');

const site = (extra: Record<string, unknown> = {}) => ({
  title: 'My <b>shop</b>',
  files: [
    { path: 'index.html', contentBase64: b64('<h1>Hi</h1>') },
    { path: 'assets/app.js', contentBase64: b64('console.log(1)') },
  ],
  ...extra,
});

function setup(
  options: {
    plan?: string | null;
    planUntil?: string;
    sites?: Row[];
    events?: Row[];
    failAt?: 'session' | 'upload' | 'deploy' | 'subdomain' | 'delete';
    env?: Record<string, string>;
    slugs?: string[];
  } = {},
) {
  const tables: Record<string, Row[]> = {
    profiles: [
      { id: 'u1', plan: options.plan === undefined ? 'pro' : options.plan, plan_until: options.planUntil ?? FUTURE },
      { id: 'u2', plan: 'ultra', plan_until: FUTURE },
    ],
    published_sites: options.sites ?? [],
    publish_events: options.events ?? [],
  };

  const cloudflare = fakeCloudflare({ failAt: options.failAt });
  const slugs = [...(options.slugs ?? ['abcd1234', 'efgh5678', 'ijkl9012'])];

  const deps: PublishDeps = {
    env: options.env ?? ENV,
    fetch: cloudflare.fetchFn,
    createSupabase: fakeSupabase(tables, { 'token-1': 'u1', 'token-2': 'u2' }),
    now: () => NOW,
    randomSlug: () => slugs.shift() ?? 'zzzz0000',
  };

  return { tables, cloudflare, deps };
}

const request = (method: string, body?: unknown, token = 'token-1') =>
  new Request('https://app.test/api/publish', {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

const liveSite = (slug: string, userId = 'u1'): Row => ({
  slug,
  user_id: userId,
  title: 'Old',
  status: 'live',
  file_count: 1,
  total_bytes: 10,
  project_id: null,
  created_at: '2026-11-01T00:00:00Z',
  updated_at: '2026-11-01T00:00:00Z',
  removed_at: null,
});

/* ---------------------------------------------------------------- tests */

describe('publish limits and checks', () => {
  it('allows only safe relative paths', () => {
    for (const ok of ['index.html', 'assets/app.js', 'img/logo-2_x.png', 'fonts/a.woff2']) {
      expect(pathProblem(ok)).toBeUndefined();
    }

    for (const bad of [
      '/index.html',
      '../x.html',
      'a/../b.html',
      'a//b.html',
      'a/',
      '',
      '.env',
      'a/.hidden.js',
      'a\\b.js',
      'a b.html',
      'x'.repeat(201) + '.js',
    ]) {
      expect(pathProblem(bad)).toBe('bad_path');
    }
  });

  it('allows only the listed file types', () => {
    for (const ok of ['a.html', 'a.CSS', 'a.mjs', 'a.json', 'a.txt', 'a.svg', 'a.jpeg', 'a.webp', 'a.ico', 'a.woff']) {
      expect(pathProblem(ok)).toBeUndefined();
    }

    for (const bad of ['a.php', 'a.exe', 'a.wasm', 'a.zip', 'README', 'a.html.php', 'a.sh', '_headers']) {
      expect(pathProblem(bad)).toBe('bad_file_type');
    }
  });

  it('cleans titles', () => {
    expect(sanitizeTitle('My <b>shop</b>\n\tnew')).toBe('My b shop /b new');
    expect(sanitizeTitle('   ')).toBe('My site');
    expect(sanitizeTitle('x'.repeat(200))).toHaveLength(80);
    expect(sanitizeTitle(42)).toBe('My site');
  });

  it('makes slugs of 8-10 lowercase letters and digits, and the link from them', () => {
    for (let i = 0; i < 50; i++) {
      expect(randomSlug()).toMatch(/^[a-z0-9]{8,10}$/);
    }

    expect(siteLink('abcd1234', 'crp831035')).toBe('https://s-abcd1234.crp831035.workers.dev');
  });

  it('counts real bytes and rejects empty, index-less, too big and too many', () => {
    const parsed = parsePublishBody(site());
    expect(parsed.ok && parsed.body.files.map((file) => file.bytes)).toEqual([11, 14]);

    expect(parsePublishBody({ files: [] })).toMatchObject({ ok: false, code: 'empty_site' });
    expect(parsePublishBody({ files: [{ path: 'a.html', contentBase64: b64('x') }] })).toMatchObject({
      code: 'no_index',
    });
    expect(parsePublishBody({ files: [{ path: 'index.html', contentBase64: '' }] })).toMatchObject({
      code: 'empty_site',
    });
    expect(parsePublishBody({ files: [{ path: 'index.html', contentBase64: 'not base64!' }] })).toMatchObject({
      code: 'bad_request',
    });

    const many = Array.from({ length: MAX_SITE_FILES + 1 }, (_, i) => ({ path: `f${i}.txt`, contentBase64: b64('x') }));
    expect(parsePublishBody({ files: many })).toMatchObject({ code: 'too_many_files' });

    // 11 MB in two files: over the 10 MB site limit (sizes come from the data, not from the client)
    const fiveAndHalfMb = 'A'.repeat(Math.ceil((5.5 * 1024 * 1024) / 3) * 4);
    expect(
      parsePublishBody({
        files: [
          { path: 'index.html', contentBase64: fiveAndHalfMb, size: 1 },
          { path: 'big.txt', contentBase64: fiveAndHalfMb, size: 1 },
        ],
      }),
    ).toMatchObject({ code: 'too_large' });

    expect(
      parsePublishBody({
        files: [
          { path: 'index.html', contentBase64: b64('x') },
          { path: 'INDEX.html', contentBase64: b64('y') },
        ],
      }),
    ).toMatchObject({ code: 'bad_path' });
  });

  it("uses Cloudflare's hash: SHA-256 of base64 + extension, 32 hex characters", async () => {
    const { createHash } = await import('node:crypto');

    const expected = createHash('sha256')
      .update(`${b64('<h1>Hi</h1>')}html`)
      .digest('hex')
      .slice(0, 32);

    expect(await assetHash(b64('<h1>Hi</h1>'), 'html')).toBe(expected);
  });
});

describe('POST /api/publish', () => {
  it('publishes a new site: upload session, upload, deploy, workers.dev on; saves the row; returns the link', async () => {
    const { deps, tables, cloudflare } = setup();
    const response = await publishSite(request('POST', site({ projectId: 'chat-1' })), deps);
    const json = (await response.json()) as any;

    expect(response.status).toBe(200);
    expect(json.site).toMatchObject({
      slug: 'abcd1234',
      link: 'https://s-abcd1234.crp831035.workers.dev',
      title: 'My b shop /b',
      status: 'live',
      fileCount: 2,
      totalBytes: 25,
      projectId: 'chat-1',
    });
    expect(tables.published_sites).toHaveLength(1);
    expect(tables.publish_events).toHaveLength(1);

    expect(cloudflare.calls.map((call) => `${call.method} ${call.path}`)).toEqual([
      'POST /scripts/s-abcd1234/assets-upload-session',
      'POST /assets/upload',
      'PUT /scripts/s-abcd1234',
      'POST /scripts/s-abcd1234/subdomain',
    ]);

    // the manifest has every file with its real size; uploads use the upload jwt, not the API token
    const session = cloudflare.calls[0].body as { manifest: Record<string, { size: number }> };
    expect(Object.keys(session.manifest)).toEqual(['/index.html', '/assets/app.js']);
    expect(session.manifest['/index.html'].size).toBe(11);
    expect(cloudflare.calls[0].auth).toBe('Bearer cf-token-secret');
    expect(cloudflare.calls[1].auth).toBe('Bearer upload-jwt');

    // the deploy: completion token, SPA fallback, the _headers file, and only our fixed module
    const form = cloudflare.calls[2].body as FormData;
    const metadata = JSON.parse(form.get('metadata') as string);
    expect(metadata.assets).toEqual({
      jwt: 'completion-jwt',
      config: {
        html_handling: 'auto-trailing-slash',
        not_found_handling: 'single-page-application',
        _headers: SITE_HEADERS,
      },
    });
    expect(SITE_HEADERS).toContain('X-Content-Type-Options: nosniff');
    expect(SITE_HEADERS).toContain('Referrer-Policy: strict-origin-when-cross-origin');
    expect([...form.keys()]).toEqual(['metadata', 'site.mjs']);
    expect(cloudflare.calls[3].body).toEqual({ enabled: true, previews_enabled: false });
  });

  it('never puts the API token in the response', async () => {
    const { deps } = setup();
    const text = await (await publishSite(request('POST', site()), deps)).text();

    expect(text).not.toContain('cf-token-secret');
    expect(text).not.toContain('upload-jwt');
  });

  it('needs sign-in and an active paid plan', async () => {
    expect((await publishSite(request('POST', site(), ''), setup().deps)).status).toBe(401);
    expect((await publishSite(request('POST', site(), 'bad-token'), setup().deps)).status).toBe(401);

    for (const options of [{ plan: null }, { plan: 'pro', planUntil: '2026-11-01T00:00:00Z' }, { plan: 'basic' }]) {
      const { deps, cloudflare } = setup(options);
      const response = await publishSite(request('POST', site()), deps);

      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ code: 'plan_required' });
      expect(cloudflare.calls).toHaveLength(0);
    }
  });

  it('answers 503 and changes nothing when a secret is missing', async () => {
    for (const name of Object.keys(ENV)) {
      const env: Record<string, string> = { ...ENV };
      delete env[name];

      // VITE_SUPABASE_URL may also come from the build: only the runtime secrets are tested here
      if (name === 'VITE_SUPABASE_URL') {
        continue;
      }

      const { deps, cloudflare } = setup({ env });
      const response = await publishSite(request('POST', site()), deps);

      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({ code: 'publish_unavailable' });
      expect(cloudflare.calls).toHaveLength(0);
    }

    const { deps } = setup({ env: { ...ENV, CF_SITES_SUBDOMAIN: 'crp831035.workers.dev' } });
    expect((await publishSite(request('POST', site()), deps)).status).toBe(503);
  });

  it('keeps to the per-plan limit (Pro 5) and the global cap (90)', async () => {
    const five = ['aaaa0001', 'aaaa0002', 'aaaa0003', 'aaaa0004', 'aaaa0005'].map((slug) => liveSite(slug));
    const full = setup({ sites: five });
    const response = await publishSite(request('POST', site()), full.deps);

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: 'site_limit', used: 5, limit: 5 });
    expect(full.cloudflare.calls).toHaveLength(0);

    // removed sites do not count
    const removed = setup({ sites: five.map((row) => ({ ...row, status: 'removed', removed_at: NOW.toISOString() })) });
    expect((await publishSite(request('POST', site()), removed.deps)).status).toBe(200);

    const others = Array.from({ length: GLOBAL_LIVE_SITES_CAP }, (_, i) =>
      liveSite(`bbbb${String(i).padStart(4, '0')}`, 'u9'),
    );

    const global = setup({ sites: others });
    const capped = await publishSite(request('POST', site()), global.deps);

    expect(capped.status).toBe(503);
    expect(await capped.json()).toMatchObject({ code: 'global_limit' });
    expect(global.cloudflare.calls).toHaveLength(0);
  });

  it('allows 10 publish actions per hour, then refuses (failed deploys count too)', async () => {
    const recent = Array.from({ length: MAX_PUBLISHES_PER_HOUR }, () => ({
      user_id: 'u1',
      action: 'publish',
      created_at: new Date(NOW.getTime() - 10 * 60 * 1000).toISOString(),
    }));

    const limited = setup({ events: recent });
    const response = await publishSite(request('POST', site()), limited.deps);

    expect(response.status).toBe(429);

    // one hour after the oldest try in the window
    expect(await response.json()).toMatchObject({ code: 'rate_limited', retryAt: '2026-12-01T12:50:00.000Z' });

    // older than an hour: does not count
    const old = recent.map((event) => ({ ...event, created_at: '2026-12-01T10:00:00Z' }));
    expect((await publishSite(request('POST', site()), setup({ events: old }).deps)).status).toBe(200);

    // a request refused before any Cloudflare work (bad file) is not counted ...
    const counted = setup();
    await publishSite(request('POST', { files: [{ path: 'index.php', contentBase64: b64('x') }] }), counted.deps);
    expect(counted.tables.publish_events).toHaveLength(0);

    // ... but a try that reached Cloudflare is, even when the deploy failed
    const failed = setup({ failAt: 'deploy' });
    await publishSite(request('POST', site()), failed.deps);
    expect(failed.tables.publish_events).toHaveLength(1);
  });

  it('refuses bad paths and file types with a code and the path', async () => {
    const { deps, cloudflare } = setup();

    const php = await publishSite(
      request(
        'POST',
        site({
          files: [
            { path: 'index.html', contentBase64: b64('x') },
            { path: 'x.php', contentBase64: b64('x') },
          ],
        }),
      ),
      deps,
    );
    expect(php.status).toBe(400);
    expect(await php.json()).toMatchObject({ code: 'bad_file_type', path: 'x.php' });

    const escape = await publishSite(
      request('POST', site({ files: [{ path: '../index.html', contentBase64: b64('x') }] })),
      deps,
    );
    expect(await escape.json()).toMatchObject({ code: 'bad_path' });

    const empty = await publishSite(request('POST', site({ files: [] })), deps);
    expect(await empty.json()).toMatchObject({ code: 'empty_site' });

    expect(cloudflare.calls).toHaveLength(0);
  });

  it.each(['deploy', 'subdomain'] as const)(
    'deletes the new Worker when the %s step fails, and saves no row',
    async (failAt) => {
      const { deps, tables, cloudflare } = setup({ failAt });
      const response = await publishSite(request('POST', site()), deps);

      expect(response.status).toBe(502);
      expect(await response.json()).toMatchObject({ code: 'deploy_failed' });
      expect(cloudflare.calls.at(-1)).toMatchObject({ method: 'DELETE', path: '/scripts/s-abcd1234' });
      expect(cloudflare.workers.size).toBe(0);
      expect(tables.published_sites).toHaveLength(0);
    },
  );

  it('deletes nothing when the upload fails before any Worker exists', async () => {
    const { deps, cloudflare } = setup({ failAt: 'upload' });

    expect((await publishSite(request('POST', site()), deps)).status).toBe(502);
    expect(cloudflare.calls.some((call) => call.method === 'DELETE')).toBe(false);
  });

  it('picks another slug when the first one is taken', async () => {
    const { deps } = setup({ sites: [liveSite('abcd1234', 'u2')] });
    const json = (await (await publishSite(request('POST', site()), deps)).json()) as any;

    expect(json.site.slug).toBe('efgh5678');
  });

  it('updates an existing site of the same user, without counting toward the limits', async () => {
    const five = ['abcd1234', 'aaaa0002', 'aaaa0003', 'aaaa0004', 'aaaa0005'].map((slug) => liveSite(slug));
    const { deps, tables, cloudflare } = setup({ sites: five });
    const response = await publishSite(request('POST', site({ slug: 'abcd1234', title: 'New title' })), deps);
    const json = (await response.json()) as any;

    expect(response.status).toBe(200);
    expect(json).toMatchObject({ updated: true, site: { slug: 'abcd1234', title: 'New title', fileCount: 2 } });
    expect(tables.published_sites).toHaveLength(5);
    expect(cloudflare.calls[2]).toMatchObject({ method: 'PUT', path: '/scripts/s-abcd1234' });
    expect(tables.publish_events[0]).toMatchObject({ action: 'update' });
  });

  it("cannot update another user's site, and a failed update keeps the live site", async () => {
    const other = setup({ sites: [liveSite('abcd1234', 'u2')] });
    const response = await publishSite(request('POST', site({ slug: 'abcd1234' })), other.deps);

    expect(response.status).toBe(404);
    expect(other.cloudflare.calls).toHaveLength(0);

    const failing = setup({ sites: [liveSite('abcd1234')], failAt: 'deploy' });
    expect((await publishSite(request('POST', site({ slug: 'abcd1234' })), failing.deps)).status).toBe(502);
    expect(failing.cloudflare.calls.some((call) => call.method === 'DELETE')).toBe(false);
    expect(failing.tables.published_sites[0].status).toBe('live');
  });
});

describe('DELETE and GET /api/publish', () => {
  it('lets only the owner remove a site: deletes the Worker and marks the row removed', async () => {
    const { deps, tables, cloudflare } = setup({ sites: [liveSite('abcd1234')] });
    cloudflare.workers.add('s-abcd1234');

    const stranger = await unpublishSite(request('DELETE', { slug: 'abcd1234' }, 'token-2'), deps);
    expect(stranger.status).toBe(404);
    expect(cloudflare.calls).toHaveLength(0);

    const owner = await unpublishSite(request('DELETE', { slug: 'abcd1234' }), deps);
    expect(owner.status).toBe(200);
    expect(cloudflare.calls).toEqual([expect.objectContaining({ method: 'DELETE', path: '/scripts/s-abcd1234' })]);
    expect(tables.published_sites[0]).toMatchObject({
      status: 'removed',
      removed_reason: 'owner',
      removed_at: NOW.toISOString(),
    });

    // a second remove: already gone
    expect((await unpublishSite(request('DELETE', { slug: 'abcd1234' }), deps)).status).toBe(404);
  });

  it('keeps the row live when Cloudflare cannot delete the Worker', async () => {
    const { deps, tables } = setup({ sites: [liveSite('abcd1234')], failAt: 'delete' });
    const response = await unpublishSite(request('DELETE', { slug: 'abcd1234' }), deps);

    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({ code: 'remove_failed' });
    expect(tables.published_sites[0].status).toBe('live');
  });

  it('lists only your own sites with their links', async () => {
    const { deps } = setup({ sites: [liveSite('abcd1234'), liveSite('efgh5678', 'u2')] });
    const json = (await (await listSites(request('GET'), deps)).json()) as any;

    expect(json.sites).toEqual([
      expect.objectContaining({ slug: 'abcd1234', link: 'https://s-abcd1234.crp831035.workers.dev' }),
    ]);
    expect(json).toMatchObject({ used: 1, limit: 5 });
    expect((await listSites(request('GET', undefined, ''), deps)).status).toBe(401);
  });
});

describe('unexpected failures: JSON with the step name and one safe log line (Task 10E-fix2)', () => {
  /** A Supabase client whose `table` answers with a database error; other calls work as in setup(). */
  function failingTable(table: string, error: Record<string, unknown>) {
    const { deps } = setup();
    const real = deps.createSupabase!;

    const createSupabase = ((...args: Parameters<typeof real>) => {
      const client = real(...args) as any;

      return {
        ...client,
        from: (name: string) => {
          if (name !== table) {
            return client.from(name);
          }

          const failing: any = new Proxy(
            {},
            {
              get: (_target, key) =>
                key === 'then'
                  ? (resolve: (value: unknown) => unknown) => resolve({ data: null, count: null, error })
                  : key === 'maybeSingle' || key === 'single'
                    ? async () => ({ data: null, error })
                    : () => failing,
            },
          );

          return failing;
        },
      };
    }) as unknown as typeof real;

    return { ...deps, createSupabase };
  }

  it('a missing table (migration not run) gives 500 JSON with the step, and one JSON log line without secrets', async () => {
    const logs = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const deps = failingTable('publish_events', {
      code: 'PGRST205',
      message: "Could not find the table 'public.publish_events' in the schema cache",
    });

    const response = await publishSite(request('POST', site()), deps);

    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({
      error: 'server_error',
      code: 'server_error',
      step: 'check_rate_limit',
    });

    const lines = logs.mock.calls.map(([line]) => String(line)).filter((line) => line.includes('publish_failed'));
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0])).toEqual({
      event: 'publish_failed',
      action: 'publish',
      step: 'check_rate_limit',
      name: 'DatabaseError',
      db: 'PGRST205',
      message: "Could not find the table 'public.publish_events' in the schema cache",
    });

    for (const secret of ['cf-token-secret', 'sb_secret_x', 'token-1', 'contentBase64']) {
      expect(lines[0]).not.toContain(secret);
    }

    logs.mockRestore();
  });

  it('the live bug: no grant for the server on published_sites (42501) at list_sites, with the db code', async () => {
    const logs = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const deps = failingTable('published_sites', {
      code: '42501',
      message: 'permission denied for table published_sites',
    });

    const response = await listSites(request('GET'), deps);
    const json = await response.json();

    expect(response.status).toBe(500);
    expect(json).toMatchObject({
      error: 'server_error',
      step: 'list_sites',
      db: '42501',
      detail: 'permission denied for table published_sites',
    });

    const line = JSON.parse(String(logs.mock.calls.find(([text]) => String(text).includes('publish_failed'))?.[0]));
    expect(line).toEqual({
      event: 'publish_failed',
      action: 'list',
      step: 'list_sites',
      name: 'DatabaseError',
      db: '42501',
      message: 'permission denied for table published_sites',
    });
    logs.mockRestore();
  });

  it('cuts the database message to 120 characters, removes key-like text, and drops an odd db code', async () => {
    const logs = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const long = `failed for key=sb_secret_abcdefghijklmnop ${'x'.repeat(300)}`;

    const response = await listSites(
      request('GET'),
      failingTable('published_sites', { code: 'bad code!', message: long }),
    );

    const json = (await response.json()) as Record<string, string>;

    expect(json.db).toBeUndefined();
    expect(json.detail.length).toBeLessThanOrEqual(120);
    expect(json.detail).not.toContain('sb_secret');
    expect(String(logs.mock.calls.at(-1)?.[0])).not.toContain('sb_secret');
    logs.mockRestore();
  });

  it('names the step for each kind of failure: plan, saving the site, listing, unpublishing', async () => {
    const logs = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const dbError = { code: '42501', message: 'permission denied for table profiles' };

    const plan = await publishSite(request('POST', site()), failingTable('profiles', dbError));
    expect(await plan.json()).toMatchObject({ step: 'read_plan' });

    const list = await listSites(request('GET'), failingTable('published_sites', dbError));
    expect(list.status).toBe(500);
    expect(await list.json()).toMatchObject({ step: 'list_sites' });

    const remove = await unpublishSite(
      request('DELETE', { slug: 'abcd1234' }),
      failingTable('published_sites', dbError),
    );
    expect(await remove.json()).toMatchObject({ step: 'read_site' });

    logs.mockRestore();
  });

  it('a bad Supabase URL (the client cannot be made) is a JSON error, not a crash', async () => {
    const logs = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { deps } = setup();

    const response = await publishSite(request('POST', site()), {
      ...deps,
      createSupabase: (() => {
        throw new Error('Invalid supabaseUrl: Must be a valid HTTP or HTTPS URL.');
      }) as never,
    });

    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({ code: 'server_error', step: 'connect_database' });
    logs.mockRestore();
  });

  it('a missing setting answers 503 JSON with step load_settings', async () => {
    const env: Record<string, string> = { ...ENV };
    delete env.SUPABASE_SECRET_KEY;

    for (const call of [
      () => publishSite(request('POST', site()), setup({ env }).deps),
      () => listSites(request('GET'), setup({ env }).deps),
      () => unpublishSite(request('DELETE', { slug: 'abcd1234' }), setup({ env }).deps),
    ]) {
      const response = await call();

      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({ code: 'publish_unavailable', step: 'load_settings' });
    }
  });
});

describe('Cloudflare failures name their step and Cloudflare code (Task 10E-fix3)', () => {
  it.each([
    ['session', 'cloudflare_session'],
    ['upload', 'cloudflare_upload'],
    ['deploy', 'cloudflare_deploy'],
    ['subdomain', 'cloudflare_subdomain'],
  ] as const)('a failed %s step answers deploy_failed with step %s and cf "500:10000"', async (failAt, step) => {
    const logs = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { deps } = setup({ failAt });
    const response = await publishSite(request('POST', site()), deps);

    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({ code: 'deploy_failed', step, cf: '500:10000' });

    const line = String(logs.mock.calls.find(([text]) => String(text).includes('publish_failed'))?.[0]);
    expect(JSON.parse(line)).toMatchObject({ event: 'publish_failed', step, cf: '500:10000' });
    expect(line).not.toContain('cf-token-secret');
    logs.mockRestore();
  });

  it('a failed delete answers remove_failed with step cloudflare_delete', async () => {
    const logs = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { deps } = setup({ sites: [liveSite('abcd1234')], failAt: 'delete' });

    expect(await (await unpublishSite(request('DELETE', { slug: 'abcd1234' }), deps)).json()).toMatchObject({
      code: 'remove_failed',
      step: 'cloudflare_delete',
      cf: '500:10000',
    });
    logs.mockRestore();
  });

  it('sends metadata as a plain form field, as in the official curl example', async () => {
    const { deps, cloudflare } = setup();
    await publishSite(request('POST', site()), deps);

    const form = cloudflare.calls.find((call) => call.method === 'PUT')?.body as FormData;
    expect(typeof form.get('metadata')).toBe('string');
    expect((form.get('site.mjs') as File).type).toBe('application/javascript+module');
  });
});

import { createRequestHandler, RouterContextProvider, type ServerBuild } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import routes from '~/routes';

/**
 * Task 10F through React Router's real request handler, built from the real
 * route list in app/routes.ts: POST /api/report, the admin routes (not admin ->
 * 403, admin -> ok), and a blocked user who cannot publish. Supabase is an
 * in-memory fake; there is no network.
 */

type Row = Record<string, any>;

const db = vi.hoisted(() => ({
  tables: {} as Record<string, Row[]>,
  users: {} as Record<string, { id: string; email: string }>,
}));

vi.mock('@supabase/supabase-js', () => {
  class Query {
    private _filters: Array<(row: Row) => boolean> = [];
    private _mode: 'select' | 'insert' | 'update' | 'upsert' | 'delete' = 'select';
    private _head = false;
    private _patch: Row = {};
    private _rows: Row[] = [];
    private _limit = Infinity;

    constructor(private _table: string) {
      db.tables[_table] ??= [];
    }

    select(_columns?: string, options?: { head?: boolean }) {
      this._head = options?.head === true;
      return this;
    }

    insert(row: Row) {
      this._mode = 'insert';
      this._rows = [{ id: crypto.randomUUID(), created_at: new Date().toISOString(), ...row }];
      db.tables[this._table].push(...this._rows);

      return this;
    }

    upsert(row: Row) {
      this._mode = 'upsert';
      db.tables[this._table] = db.tables[this._table].filter((item) => item.user_id !== row.user_id);
      db.tables[this._table].push(row);
      this._rows = [row];

      return this;
    }

    update(patch: Row) {
      this._mode = 'update';
      this._patch = patch;

      return this;
    }

    delete() {
      this._mode = 'delete';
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

    limit(count: number) {
      this._limit = count;
      return this;
    }

    private _result(): Row[] {
      if (this._mode === 'insert' || this._mode === 'upsert') {
        return this._rows;
      }

      const matching = db.tables[this._table].filter((row) => this._filters.every((filter) => filter(row)));

      if (this._mode === 'update') {
        matching.forEach((row) => Object.assign(row, this._patch));
      }

      if (this._mode === 'delete') {
        db.tables[this._table] = db.tables[this._table].filter((row) => !matching.includes(row));
      }

      return matching.slice(0, this._limit);
    }

    async maybeSingle() {
      return { data: this._result()[0] ?? null, error: null };
    }

    async single() {
      const [row] = this._result();
      return row ? { data: row, error: null } : { data: null, error: { message: 'no rows' } };
    }

    then(resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) {
      const rows = this._result();

      return Promise.resolve(
        this._head ? { count: rows.length, data: null, error: null } : { data: rows, error: null },
      ).then(resolve, reject);
    }
  }

  return {
    createClient: () => ({
      from: (table: string) => new Query(table),
      auth: {
        getUser: async (token: string) =>
          db.users[token] ? { data: { user: db.users[token] }, error: null } : { data: { user: null }, error: {} },
      },
    }),
  };
});

const ENV = {
  CF_SITES_API_TOKEN: 'cf-token-secret',
  CF_SITES_ACCOUNT_ID: 'acc123',
  CF_SITES_SUBDOMAIN: 'crp831035',
  SUPABASE_SECRET_KEY: 'sb_secret_x',
  VITE_SUPABASE_URL: 'https://example.supabase.co',
  ADMIN_EMAILS: ' Owner@Example.com , second@example.com',
};

const ADMIN = { id: '11111111-1111-4111-8111-111111111111', email: 'owner@example.com' };
const USER = { id: '22222222-2222-4222-8222-222222222222', email: 'user@example.com' };

const routeModules = import.meta.glob('./*.{ts,tsx}');

async function handler() {
  const manifest: ServerBuild['routes'] = { root: { id: 'root', path: '', module: { default: () => null } as never } };

  for (const entry of routes as Array<{ file: string; path?: string }>) {
    if (entry.path?.startsWith('/api/')) {
      const id = entry.file.replace(/\.tsx?$/, '');
      const module = await routeModules[`./${entry.file.replace(/^routes\//, '')}`]();
      manifest[id] = { id, parentId: 'root', path: entry.path.replace(/^\//, ''), module: module as never };
    }
  }

  return createRequestHandler(
    {
      entry: { module: { default: () => new Response('DOCUMENT', { status: 299 }) } },
      routes: manifest,
      assets: { entry: { module: '/entry.js', imports: [] }, routes: {}, url: '/m.js', version: 't' } as never,
      publicPath: '/',
      assetsBuildDirectory: 'build/client',
      future: {} as never,
      ssr: true,
      isSpaMode: false,
      prerender: [],
      routeDiscovery: { mode: 'lazy', manifestPath: '/__manifest' },
    },
    'production',
  );
}

async function send(path: string, method: string, options: { body?: unknown; token?: string; ip?: string } = {}) {
  const context = new RouterContextProvider() as RouterContextProvider & { cloudflare: unknown };
  context.cloudflare = { env: ENV as never, ctx: { waitUntil: () => undefined } as never };

  return (await handler())(
    new Request(`https://codeapp.example${path}`, {
      method,
      headers: {
        'cf-connecting-ip': options.ip ?? '203.0.113.7',
        ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
        ...(options.body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    }),
    context,
  );
}

const liveSite = (slug: string, userId: string): Row => ({
  id: crypto.randomUUID(),
  slug,
  user_id: userId,
  title: `Site ${slug}`,
  status: 'live',
  file_count: 1,
  total_bytes: 10,
  project_id: null,
  created_at: '2026-11-01T00:00:00Z',
  updated_at: '2026-11-01T00:00:00Z',
  removed_at: null,
});

beforeEach(() => {
  db.tables = { abuse_reports: [], published_sites: [], publish_events: [], publish_blocks: [], profiles: [] };
  db.users = { 'admin-token': ADMIN, 'user-token': USER };
});

afterEach(() => vi.unstubAllGlobals());

describe('POST /api/report (Task 10F)', () => {
  it('anyone can report a site: saved with a hash of the visitor, never the IP address', async () => {
    const response = await send('/api/report', 'POST', {
      body: {
        site: 'https://s-ab12cd34.crp831035.workers.dev/shop',
        reason: 'phishing',
        details: 'Asks for bank passwords',
      },
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(db.tables.abuse_reports).toHaveLength(1);
    expect(db.tables.abuse_reports[0]).toMatchObject({
      site_slug: 'ab12cd34',
      reason: 'phishing',
      details: 'Asks for bank passwords',
      reporter_email: null,
      status: 'open',
    });
    expect(db.tables.abuse_reports[0].reporter_key).toMatch(/^[0-9a-f]{32}$/);
    expect(JSON.stringify(db.tables.abuse_reports)).not.toContain('203.0.113.7');
  });

  it.each([
    [{ site: 'https://example.com', reason: 'phishing' }, 'report_bad_site'],
    [{ site: 's-ab12cd34', reason: 'spam' }, 'report_bad_reason'],
    [{ site: 's-ab12cd34', reason: 'other', details: 'x'.repeat(501) }, 'report_too_long'],
    [{ site: 's-ab12cd34', reason: 'other', email: 'not an email' }, 'report_bad_email'],
  ])('refuses %o with %s', async (body, code) => {
    const response = await send('/api/report', 'POST', { body });

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code });
    expect(db.tables.abuse_reports).toHaveLength(0);
  });

  it('allows 5 reports per visitor per hour, then a plain 429; another visitor can still report', async () => {
    for (let i = 0; i < 5; i++) {
      expect((await send('/api/report', 'POST', { body: { site: 's-ab12cd34', reason: 'other' } })).status).toBe(200);
    }

    const sixth = await send('/api/report', 'POST', { body: { site: 's-ab12cd34', reason: 'other' } });
    expect(sixth.status).toBe(429);
    expect(await sixth.json()).toMatchObject({ code: 'report_rate_limited' });

    const other = await send('/api/report', 'POST', {
      body: { site: 's-ab12cd34', reason: 'other' },
      ip: '198.51.100.9',
    });
    expect(other.status).toBe(200);
  });
});

describe('/api/admin/sites: checked on the server for every request (Task 10F)', () => {
  it('not signed in -> 401, not an admin -> 403, an admin (any letter case) -> the reports and sites', async () => {
    db.tables.published_sites.push(liveSite('ab12cd34', USER.id));
    db.tables.abuse_reports.push({
      id: crypto.randomUUID(),
      site_slug: 'ab12cd34',
      reason: 'adult',
      details: '',
      status: 'open',
      created_at: '2026-12-01T00:00:00Z',
    });

    expect((await send('/api/admin/sites', 'GET')).status).toBe(401);

    const user = await send('/api/admin/sites', 'GET', { token: 'user-token' });
    expect(user.status).toBe(403);
    expect(await user.json()).toMatchObject({ code: 'admin_only' });

    const admin = await send('/api/admin/sites', 'GET', { token: 'admin-token' });
    const json = (await admin.json()) as any;
    expect(admin.status).toBe(200);
    expect(json.reports).toHaveLength(1);
    expect(json.sites[0]).toMatchObject({
      slug: 'ab12cd34',
      userId: USER.id,
      link: 'https://s-ab12cd34.crp831035.workers.dev',
    });
  });

  it('a non-admin POST is refused and changes nothing', async () => {
    db.tables.published_sites.push(liveSite('ab12cd34', USER.id));

    const response = await send('/api/admin/sites', 'POST', {
      token: 'user-token',
      body: { action: 'block', userId: USER.id },
    });

    expect(response.status).toBe(403);
    expect(db.tables.publish_blocks).toHaveLength(0);
  });

  it('admin Unpublish takes the Worker down, marks the site removed and logs the admin id', async () => {
    db.tables.published_sites.push(liveSite('ab12cd34', USER.id));

    const fetchMock = vi.fn(async () => new Response(null, { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const response = await send('/api/admin/sites', 'POST', {
      token: 'admin-token',
      body: { action: 'unpublish', slug: 'ab12cd34' },
    });

    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.cloudflare.com/client/v4/accounts/acc123/workers/scripts/s-ab12cd34',
      expect.objectContaining({ method: 'DELETE' }),
    );
    expect(db.tables.published_sites[0]).toMatchObject({ status: 'removed', removed_reason: 'admin' });
    expect(db.tables.publish_events).toEqual([
      expect.objectContaining({ action: 'admin_unpublish', user_id: USER.id, admin_id: ADMIN.id }),
    ]);
  });

  it('Close report closes it and logs the admin', async () => {
    const reportId = crypto.randomUUID();
    db.tables.abuse_reports.push({ id: reportId, site_slug: 'ab12cd34', reason: 'other', details: '', status: 'open' });

    const response = await send('/api/admin/sites', 'POST', {
      token: 'admin-token',
      body: { action: 'close', reportId },
    });

    expect(response.status).toBe(200);
    expect(db.tables.abuse_reports[0].status).toBe('closed');
    expect(db.tables.publish_events[0]).toMatchObject({ action: 'admin_close_report', admin_id: ADMIN.id });
  });
});

describe('a blocked user cannot publish (Task 10F)', () => {
  it('admin blocks the user -> POST /api/publish answers publish_blocked; unblock allows it again', async () => {
    db.tables.profiles.push({ id: USER.id, plan: 'pro', plan_until: '2099-01-01T00:00:00Z' });

    const block = await send('/api/admin/sites', 'POST', {
      token: 'admin-token',
      body: { action: 'block', userId: USER.id },
    });
    expect(block.status).toBe(200);
    expect(db.tables.publish_blocks[0]).toMatchObject({ user_id: USER.id, blocked_by: ADMIN.id });
    expect(db.tables.publish_events[0]).toMatchObject({ action: 'admin_block', user_id: USER.id, admin_id: ADMIN.id });

    const refused = await send('/api/publish', 'POST', {
      token: 'user-token',
      body: { title: 'x', files: [{ path: 'index.html', contentBase64: btoa('<h1>x</h1>') }] },
    });
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ code: 'publish_blocked' });

    await send('/api/admin/sites', 'POST', { token: 'admin-token', body: { action: 'unblock', userId: USER.id } });
    expect(db.tables.publish_blocks).toHaveLength(0);

    // no longer blocked: it gets past the block and the plan check (to the Cloudflare step, which fails here)
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ success: false }, { status: 500 })),
    );

    const allowed = await send('/api/publish', 'POST', {
      token: 'user-token',
      body: { title: 'x', files: [{ path: 'index.html', contentBase64: btoa('<h1>x</h1>') }] },
    });
    expect(await allowed.json()).toMatchObject({ code: 'deploy_failed' });
  });
});

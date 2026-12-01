import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  PublishError,
  friendlyPublishError,
  listMySites,
  rememberSite,
  siteForProject,
  unpublishSite,
  type PublishedSite,
} from './client';
import { firstErrorLine, type BuildRuntime } from './collect';
import { publishProject } from './flow';

const token = vi.hoisted(() => ({ value: 'access-token' as string | undefined }));

vi.mock('~/lib/supabase/credits', () => ({ getAccessToken: async () => token.value }));

/* ---------------------------------------------------------------- fakes */

const site = (extra: Partial<PublishedSite> = {}): PublishedSite => ({
  slug: 'abcd1234',
  title: 'Shop',
  link: 'https://s-abcd1234.crp831035.workers.dev',
  status: 'live',
  fileCount: 2,
  totalBytes: 100,
  projectId: 'chat-1',
  createdAt: '2026-12-01T10:00:00Z',
  updatedAt: '2026-12-01T10:00:00Z',
  removedAt: null,
  ...extra,
});

/** A fake /api/publish: answers with `answer` and records each call. */
function fakeFetch(answer: (method: string, body: any) => { status: number; json: unknown }) {
  const calls: Array<{ method: string; body: any; auth: string | null }> = [];

  const fetchFn = vi.fn(async (_url: RequestInfo | URL, init: RequestInit = {}) => {
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
    const method = init.method ?? 'GET';
    calls.push({ method, body, auth: new Headers(init.headers).get('authorization') });

    const { status, json } = answer(method, body);

    return Response.json(json, { status });
  });

  return { fetchFn: fetchFn as unknown as typeof fetch, calls };
}

/** A fake preview runtime: `npm run build` exits with `exitCode` and `output`; files live in `files`. */
function fakeRuntime(files: Record<string, string | Uint8Array>, exitCode = 0, output = 'dist/index.html  1.0 kB\n') {
  const encoder = new TextEncoder();

  const spawn = vi.fn(async () => ({
    exit: Promise.resolve(exitCode),
    output: new ReadableStream<string>({
      start(controller) {
        controller.enqueue(output);
        controller.close();
      },
    }),
    input: new WritableStream<string>(),
    kill: () => undefined,
    resize: () => undefined,
  }));

  const readdir = vi.fn(async (dir: string) => {
    const prefix = `${dir}/`;
    const names = new Map<string, boolean>();

    for (const path of Object.keys(files)) {
      if (path.startsWith(prefix)) {
        const rest = path.slice(prefix.length);
        names.set(rest.split('/')[0], rest.includes('/'));
      }
    }

    if (names.size === 0) {
      throw new Error('ENOENT');
    }

    return [...names].map(([name, isDir]) => ({ name, isFile: () => !isDir, isDirectory: () => isDir }));
  });

  const readFile = vi.fn(async (path: string) => {
    const value = files[path];
    return typeof value === 'string' ? encoder.encode(value) : value;
  });

  return { spawn, fs: { readdir, readFile } } as unknown as BuildRuntime & { spawn: typeof spawn };
}

beforeEach(() => {
  token.value = 'access-token';
  localStorage.clear();
});

/* ---------------------------------------------------------------- tests */

describe('publishing from the browser (Task 10E)', () => {
  it('builds, reads dist and public, uploads, remembers the site and returns the link', async () => {
    const runtime = fakeRuntime({
      'dist/index.html': '<h1>Shop</h1>',
      'public/logo.png': new Uint8Array([137, 80, 78, 71]),
      'public/index.html': 'the dist copy wins',
      'public/clip.mp4': 'video',
    });

    const { fetchFn, calls } = fakeFetch(() => ({ status: 200, json: { ok: true, updated: false, site: site() } }));
    const steps: string[] = [];

    const outcome = await publishProject({
      runtime,
      title: 'Shop',
      projectId: 'chat-1',
      onStep: (step) => steps.push(step),
      fetchFn,
    });

    expect(runtime.spawn).toHaveBeenCalledWith('npm', ['run', 'build']);
    expect(steps).toEqual(['building', 'uploading']);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ method: 'POST', auth: 'Bearer access-token' });
    expect(calls[0].body).toEqual({
      title: 'Shop',
      projectId: 'chat-1',
      files: [
        { path: 'index.html', contentBase64: btoa('<h1>Shop</h1>') },
        { path: 'logo.png', contentBase64: btoa(String.fromCharCode(137, 80, 78, 71)) },
      ],
    });
    expect(outcome.skipped).toEqual(['clip.mp4']);
    expect(outcome.site.link).toBe('https://s-abcd1234.crp831035.workers.dev');

    // remembered with the project: the next publish is an update
    expect(siteForProject('chat-1', undefined)).toBe('abcd1234');
  });

  it('updates: sends the slug the project already has (also known from the online list)', async () => {
    const { fetchFn, calls } = fakeFetch(() => ({ status: 200, json: { ok: true, updated: true, site: site() } }));

    // another device: nothing in this browser, but the server lists a live site for this project
    expect(siteForProject('chat-1', [site()])).toBe('abcd1234');
    expect(siteForProject('chat-2', [site()])).toBeUndefined();

    // a site the server lists as removed is not reused
    rememberSite('chat-3', 'gone1234');
    expect(
      siteForProject('chat-3', [site({ slug: 'gone1234', status: 'removed', projectId: 'chat-3' })]),
    ).toBeUndefined();

    const outcome = await publishProject({
      runtime: fakeRuntime({ 'dist/index.html': 'v2' }),
      title: 'Shop',
      projectId: 'chat-1',
      slug: 'abcd1234',
      onStep: () => undefined,
      fetchFn,
    });

    expect(calls[0].body.slug).toBe('abcd1234');
    expect(outcome.updated).toBe(true);
  });

  it('a failed build shows its first error line and uploads nothing', async () => {
    const output =
      '\u001b[36mBuilding for production (esbuild)...\u001b[0m\n\u001b[31mBuild failed:\u001b[0m\nsrc/App.tsx:3:7: ERROR: Expected ";" but found "x"\nmore detail\n';

    const { fetchFn, calls } = fakeFetch(() => ({ status: 200, json: {} }));

    const failure = await publishProject({
      runtime: fakeRuntime({}, 1, output),
      title: 'x',
      onStep: () => undefined,
      fetchFn,
    }).catch((error) => error);

    expect(failure).toBeInstanceOf(PublishError);
    expect(friendlyPublishError(failure)).toEqual({
      title: 'The build failed',
      message: 'src/App.tsx:3:7: ERROR: Expected ";" but found "x"',
      code: 'Error: build_failed',
    });
    expect(calls).toHaveLength(0);
    expect(firstErrorLine('Build failed: Could not resolve "react-dom"\n')).toBe('Could not resolve "react-dom"');
  });

  it('a site over 10 MB is refused before uploading, and the message says its size', async () => {
    const { fetchFn, calls } = fakeFetch(() => ({ status: 200, json: {} }));
    const big = new Uint8Array(11 * 1024 * 1024);

    const failure = await publishProject({
      runtime: fakeRuntime({ 'dist/index.html': '<h1>x</h1>', 'public/photo.jpg': big }),
      title: 'x',
      onStep: () => undefined,
      fetchFn,
    }).catch((error) => error);

    expect(calls).toHaveLength(0);
    expect(friendlyPublishError(failure).message).toBe(
      'This site is 11.0 MB. The limit is 10.0 MB. Use smaller images and try again.',
    );
  });

  it.each([
    [401, { code: 'login_required' }, { title: 'Sign in to publish', action: 'sign-in' }],
    [403, { code: 'plan_required' }, { title: 'Publishing needs a plan', action: 'buy' }],
    [
      403,
      { code: 'site_limit', used: 5, limit: 5 },
      { message: 'You have used all 5 sites of your plan. Unpublish a site in My sites to free a place.' },
    ],
    [503, { code: 'publish_unavailable' }, { message: 'Publishing is not set up yet.' }],
    [503, { code: 'global_limit' }, { title: 'Publishing is full' }],
    [413, { code: 'too_large' }, { message: expect.stringContaining('This site is 1 KB') }],
    [400, { code: 'bad_file_type', path: 'x.php' }, { message: expect.stringContaining('x.php cannot be published') }],
    [502, { code: 'deploy_failed' }, { title: 'Publishing failed' }],
  ])('server %i %o becomes a plain message', async (status, json, expected) => {
    const { fetchFn } = fakeFetch(() => ({ status, json: { error: true, message: 'x', ...json } }));

    const failure = await publishProject({
      runtime: fakeRuntime({ 'dist/index.html': '<h1>x</h1>' }),
      title: 'x',
      onStep: () => undefined,
      fetchFn,
    }).catch((error) => error);

    expect(friendlyPublishError(failure)).toMatchObject(expected);
  });

  it('the rate limit says when to try again', () => {
    const now = Date.parse('2026-12-01T12:00:00Z');
    const error = new PublishError('rate_limited', 'x', { retryAt: '2026-12-01T12:12:00Z' });
    const { message } = friendlyPublishError(error, { now });

    expect(message).toMatch(/^You can publish 10 times per hour\. Try again at .+ \(in about 12 minutes\)\.$/);
  });

  it('not signed in: nothing is sent and the Sign in button is offered', async () => {
    token.value = undefined;

    const { fetchFn, calls } = fakeFetch(() => ({ status: 200, json: {} }));
    const failure = await listMySites(fetchFn).catch((error) => error);

    expect(calls).toHaveLength(0);
    expect(friendlyPublishError(failure).action).toBe('sign-in');
  });

  it('no connection: a plain message', async () => {
    const failure = await listMySites((async () => {
      throw new TypeError('Failed to fetch');
    }) as unknown as typeof fetch).catch((error) => error);

    expect(friendlyPublishError(failure).title).toBe('No connection');
  });

  it('unpublish sends the slug with DELETE and forgets the site in this browser', async () => {
    rememberSite('chat-1', 'abcd1234');

    const { fetchFn, calls } = fakeFetch(() => ({
      status: 200,
      json: { ok: true, site: site({ status: 'removed' }) },
    }));

    const removed = await unpublishSite('abcd1234', fetchFn);

    expect(calls[0]).toMatchObject({ method: 'DELETE', body: { slug: 'abcd1234' } });
    expect(removed.status).toBe('removed');
  });
});

describe('a short safe error code (Task 10E-fix)', () => {
  it('shows the server code and HTTP status, and never anything from a non-JSON page', async () => {
    const server = fakeFetch(() => ({ status: 502, json: { error: true, code: 'deploy_failed', message: 'x' } }));
    const failure = await listMySites(server.fetchFn).catch((error) => error);
    expect(friendlyPublishError(failure).code).toBe('Error: deploy_failed (502)');

    // a failure inside the route names its step
    const failed = fakeFetch(() => ({
      status: 500,
      json: { error: 'server_error', code: 'server_error', step: 'read_plan', message: 'x' },
    }));

    const stepFailure = await listMySites(failed.fetchFn).catch((error) => error);
    expect(friendlyPublishError(stepFailure)).toMatchObject({
      title: 'Something went wrong',
      code: 'Error: server_error (500) · step: read_plan',
    });

    // a database failure also shows the database code
    const denied = fakeFetch(() => ({
      status: 500,
      json: { error: 'server_error', code: 'server_error', step: 'list_sites', db: '42501', message: 'x' },
    }));
    expect(friendlyPublishError(await listMySites(denied.fetchFn).catch((error) => error)).code).toBe(
      'Error: server_error (500) · step: list_sites · db: 42501',
    );

    const cloudflare = fakeFetch(() => ({
      status: 502,
      json: { error: true, code: 'deploy_failed', step: 'cloudflare_deploy', cf: '403:10000', message: 'x' },
    }));
    expect(friendlyPublishError(await listMySites(cloudflare.fetchFn).catch((error) => error)).code).toBe(
      'Error: deploy_failed (502) · step: cloudflare_deploy · cf: 403:10000',
    );

    // the live bug: an HTML router error page instead of the route's JSON
    const html = (async () =>
      new Response('<html>Unexpected Server Error secret-looking-text</html>', {
        status: 405,
      })) as unknown as typeof fetch;

    const page = await listMySites(html).catch((error) => error);
    expect(friendlyPublishError(page)).toMatchObject({
      title: 'Something went wrong',
      code: 'Error: unexpected_response (405)',
    });

    // a code that is not a plain word is not shown as is
    const odd = fakeFetch(() => ({ status: 500, json: { error: true, code: 'Bearer abc.def', message: 'x' } }));
    expect(friendlyPublishError(await listMySites(odd.fetchFn).catch((error) => error)).code).toBe(
      'Error: unexpected_response (500)',
    );
  });
});

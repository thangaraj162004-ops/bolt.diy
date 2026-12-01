import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createRequestHandler, RouterContextProvider, type ServerBuild } from 'react-router';
import { describe, expect, it } from 'vitest';
import routes from '~/routes';

/**
 * /api/publish through React Router's real request handler (the same
 * createRequestHandler the Worker uses in workers/app.ts), built from the real
 * route list in app/routes.ts. Task 10E-fix: the route file existed but was
 * missing from app/routes.ts, so on the live Worker a POST fell through to the
 * page renderer (handleDocumentRequest) and failed.
 */

type RouteEntry = { file: string; path?: string; index?: boolean; children?: RouteEntry[] };

const routeModules = import.meta.glob('./*.{ts,tsx}');

async function serverBuild(): Promise<ServerBuild> {
  const manifest: ServerBuild['routes'] = {
    root: { id: 'root', path: '', module: { default: () => null } as never },
  };

  // only the top-level API routes (no page layouts): enough to check the routing of /api/*
  for (const entry of routes as RouteEntry[]) {
    if (!entry.path?.startsWith('/api/')) {
      continue;
    }

    const id = entry.file.replace(/\.tsx?$/, '');
    const module = await routeModules[`./${entry.file.replace(/^routes\//, '')}`]();

    manifest[id] = { id, parentId: 'root', path: entry.path.replace(/^\//, ''), module: module as never };
  }

  return {
    entry: {
      module: {
        // a request that is not an API route renders a page: marked so the test can tell
        default: () => new Response('DOCUMENT', { status: 299 }),
      },
    },
    routes: manifest,
    assets: { entry: { module: '/entry.js', imports: [] }, routes: {}, url: '/manifest.js', version: 'test' } as never,
    publicPath: '/',
    assetsBuildDirectory: 'build/client',
    future: {} as never,
    ssr: true,
    isSpaMode: false,
    prerender: [],
    routeDiscovery: { mode: 'lazy', manifestPath: '/__manifest' },
  };
}

/** The same context as the Worker: cloudflare.env (no publish secrets here) and ctx.waitUntil. */
function workerContext() {
  const context = new RouterContextProvider() as RouterContextProvider & {
    cloudflare: { env: Record<string, string>; ctx: { waitUntil: () => void } };
  };
  context.cloudflare = { env: {} as never, ctx: { waitUntil: () => undefined } as never };

  return context;
}

async function send(method: string, body?: unknown) {
  const handler = createRequestHandler(await serverBuild(), 'production');

  return handler(
    new Request('https://codeapp.example/api/publish', {
      method,
      headers: {
        'cf-connecting-ip': '203.0.113.7',
        authorization: 'Bearer test-token',
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    workerContext(),
  );
}

describe('/api/publish through the real request handler (Task 10E-fix)', () => {
  it.each(['POST', 'GET', 'DELETE'])('%s reaches the publish route and answers JSON (not a page)', async (method) => {
    const response = await send(method, method === 'GET' ? undefined : { slug: 'abcd1234' });

    expect(await response.clone().text()).not.toBe('DOCUMENT');
    expect(response.headers.get('content-type')).toContain('application/json');

    // no publish secrets in this test: the route itself answers its clear 503
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: true, code: 'publish_unavailable' });
  });

  it('PUT is refused by the route (405), not by a missing route', async () => {
    const response = await send('PUT', {});

    expect(response.status).toBe(405);
  });

  it('every API route file is registered in app/routes.ts', () => {
    const folder = fileURLToPath(new URL('.', import.meta.url));
    const registered = new Set((routes as RouteEntry[]).map((entry) => entry.file));

    // known before Task 10E-fix and not used by the app; left as it was
    const notUsed = new Set(['routes/api.supabase-user.ts']);

    const missing = readdirSync(folder)
      .filter((name) => name.startsWith('api.') && /\.tsx?$/.test(name) && !name.includes('.spec.'))
      .map((name) => `routes/${name}`)
      .filter((file) => !registered.has(file) && !notUsed.has(file));

    expect(missing).toEqual([]);
  });
});

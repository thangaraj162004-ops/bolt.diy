import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MySitesPage } from './MySitesPage';
import { PublishDialog } from './PublishDialog';
import type { PublishedSite } from '~/lib/publish/client';
import type { BuildRuntime } from '~/lib/publish/collect';

vi.mock('~/lib/supabase/credits', () => ({ getAccessToken: async () => 'access-token' }));
vi.mock('react-toastify', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const site = (extra: Partial<PublishedSite> = {}): PublishedSite => ({
  slug: 'abcd1234',
  title: 'Silver shop',
  link: 'https://s-abcd1234.crp831035.workers.dev',
  status: 'live',
  fileCount: 1,
  totalBytes: 2048,
  projectId: 'chat-1',
  createdAt: '2026-12-01T10:00:00Z',
  updatedAt: '2026-12-01T10:00:00Z',
  removedAt: null,
  ...extra,
});

function fakeFetch(routes: Record<string, (body: any) => { status: number; json: unknown }>) {
  const calls: Array<{ method: string; body: any }> = [];

  const fetchFn = vi.fn(async (_url: RequestInfo | URL, init: RequestInit = {}) => {
    const method = init.method ?? 'GET';
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
    calls.push({ method, body });

    const { status, json } = routes[method](body);

    return Response.json(json, { status });
  });

  return { fetchFn: fetchFn as unknown as typeof fetch, calls };
}

const runtime = {
  spawn: async () => ({
    exit: Promise.resolve(0),
    output: new ReadableStream<string>({ start: (controller) => controller.close() }),
    input: new WritableStream<string>(),
    kill: () => undefined,
    resize: () => undefined,
  }),
  fs: {
    readdir: async (dir: string) => {
      if (dir !== 'dist') {
        throw new Error('ENOENT');
      }

      return [{ name: 'index.html', isFile: () => true, isDirectory: () => false }];
    },
    readFile: async () => new TextEncoder().encode('<h1>Silver</h1>'),
  },
} as unknown as BuildRuntime;

beforeEach(() => localStorage.clear());

function renderDialog(fetchFn: typeof fetch, extra: Partial<Parameters<typeof PublishDialog>[0]> = {}) {
  const onSignIn = vi.fn();
  const onBuy = vi.fn();

  render(
    <PublishDialog
      open
      onClose={vi.fn()}
      projectId="chat-1"
      defaultTitle="Silver shop"
      plan="pro"
      getRuntime={async () => runtime}
      onSignIn={onSignIn}
      onBuy={onBuy}
      fetchFn={fetchFn}
      {...extra}
    />,
  );

  return { onSignIn, onBuy };
}

describe('Publish dialog (Task 10E)', () => {
  it('shows the title, "x of y sites used" and the plan, then publishes and shows the link with Copy, Open', async () => {
    const { fetchFn, calls } = fakeFetch({
      GET: () => ({ status: 200, json: { ok: true, sites: [], used: 2, limit: 5 } }),
      POST: () => ({ status: 200, json: { ok: true, updated: false, site: site() } }),
    });

    renderDialog(fetchFn);

    expect(screen.getByLabelText('Site title')).toHaveProperty('value', 'Silver shop');
    expect(await screen.findByText('2 of 5 sites used · Pro plan')).toBeTruthy();

    const button = screen.getByTestId('publish-submit');
    expect(button.textContent).toBe('Publish');
    expect(button.className).toContain('min-h-11');

    fireEvent.click(button);

    const live = await screen.findByTestId('publish-live');
    expect(within(live).getByText('Live! Your site is published.')).toBeTruthy();
    expect(screen.getByTestId('publish-link').getAttribute('href')).toBe('https://s-abcd1234.crp831035.workers.dev');
    expect(within(live).getByText('Copy')).toBeTruthy();
    expect(within(live).getByText('Open').closest('a')?.getAttribute('rel')).toBe('noopener noreferrer');

    expect(calls.find((call) => call.method === 'POST')?.body).toMatchObject({
      title: 'Silver shop',
      projectId: 'chat-1',
    });
    expect(localStorage.getItem('ca_published_sites')).toBe(JSON.stringify({ 'chat-1': 'abcd1234' }));
  });

  it('a project that already has a site says "Update site" and sends its slug', async () => {
    const { fetchFn, calls } = fakeFetch({
      GET: () => ({ status: 200, json: { ok: true, sites: [site()], used: 1, limit: 5 } }),
      POST: () => ({ status: 200, json: { ok: true, updated: true, site: site() } }),
    });

    renderDialog(fetchFn);

    await waitFor(() => expect(screen.getByTestId('publish-submit').textContent).toBe('Update site'));
    expect(screen.getByTestId('publish-current-link').textContent).toContain('s-abcd1234');

    fireEvent.click(screen.getByTestId('publish-submit'));

    expect(await screen.findByText('Updated! Your site is live.')).toBeTruthy();
    expect(calls.find((call) => call.method === 'POST')?.body.slug).toBe('abcd1234');
  });

  it('no plan: a plain message with a Buy credits button', async () => {
    const { fetchFn } = fakeFetch({
      GET: () => ({ status: 200, json: { ok: true, sites: [], used: 0, limit: 0 } }),
      POST: () => ({ status: 403, json: { error: true, code: 'plan_required', message: 'x' } }),
    });

    const { onBuy } = renderDialog(fetchFn, { plan: undefined });

    await screen.findByText('0 of 0 sites used · No plan');
    fireEvent.click(screen.getByTestId('publish-submit'));

    const alert = await screen.findByTestId('publish-error');
    expect(alert.textContent).toContain('Publishing needs a plan');
    fireEvent.click(within(alert).getByText('Buy credits'));
    expect(onBuy).toHaveBeenCalled();
  });

  it('signed out: the Sign in button', async () => {
    const { fetchFn } = fakeFetch({
      GET: () => ({ status: 401, json: { error: true, code: 'login_required', message: 'x' } }),
    });

    const { onSignIn } = renderDialog(fetchFn);

    const alert = await screen.findByTestId('publish-error');
    fireEvent.click(within(alert).getByText('Sign in'));
    expect(onSignIn).toHaveBeenCalled();
  });

  it('a 503 says "Publishing is not set up yet"', async () => {
    const { fetchFn } = fakeFetch({
      GET: () => ({ status: 503, json: { error: true, code: 'publish_unavailable', message: 'x' } }),
    });

    renderDialog(fetchFn);

    expect((await screen.findByTestId('publish-error')).textContent).toContain('Publishing is not set up yet.');
    expect(screen.getByTestId('publish-error-code').textContent).toBe('Error: publish_unavailable (503)');
  });
});

describe('My sites page (Task 10E)', () => {
  it('lists sites with title, link, status and date; "..." > Unpublish asks first, then removes it', async () => {
    const { fetchFn, calls } = fakeFetch({
      GET: () => ({
        status: 200,
        json: {
          ok: true,
          used: 1,
          limit: 5,
          sites: [
            site(),
            site({ slug: 'old12345', title: 'Old site', status: 'removed', removedAt: '2026-11-20T10:00:00Z' }),
          ],
        },
      }),
      DELETE: () => ({
        status: 200,
        json: { ok: true, site: site({ status: 'removed', removedAt: '2026-12-01T11:00:00Z' }) },
      }),
    });

    render(
      <MySitesPage
        open
        onClose={vi.fn()}
        onSignIn={vi.fn()}
        onBuy={vi.fn()}
        fetchFn={fetchFn}
        now={Date.parse('2026-12-01T12:00:00Z')}
      />,
    );

    const cards = await screen.findAllByTestId('site-card');
    expect(cards).toHaveLength(2);
    expect(cards[0].textContent).toContain('Silver shop');
    expect(cards[0].textContent).toContain('s-abcd1234.crp831035.workers.dev');
    expect(within(cards[0]).getByTestId('site-status').textContent).toBe('Live');
    expect(within(cards[0]).getByTestId('site-date').textContent).toContain('Updated 2 hours ago');
    expect(within(cards[1]).getByTestId('site-status').textContent).toBe('Removed');
    expect(screen.getByTestId('my-sites-usage').textContent).toBe('1 of 5 used');

    // only live sites have the "..." menu
    expect(within(cards[1]).queryByTestId('site-more')).toBeNull();

    fireEvent.click(within(cards[0]).getByTestId('site-more'));

    const sheet = await screen.findByTestId('site-sheet');
    expect(within(sheet).getByText('Open')).toBeTruthy();
    expect(within(sheet).getByText('Copy link')).toBeTruthy();
    fireEvent.click(within(sheet).getByText('Unpublish'));

    const confirm = await screen.findByRole('button', { name: 'Unpublish' });
    expect(screen.getByText('Unpublish this site?')).toBeTruthy();
    expect(calls.some((call) => call.method === 'DELETE')).toBe(false);

    await act(async () => fireEvent.click(confirm));

    await waitFor(() => expect(calls.find((call) => call.method === 'DELETE')?.body).toEqual({ slug: 'abcd1234' }));
    await waitFor(() =>
      expect(within(screen.getAllByTestId('site-card')[0]).getByTestId('site-status').textContent).toBe('Removed'),
    );
    expect(screen.getByTestId('my-sites-usage').textContent).toBe('0 of 5 used');
  });

  it('no sites yet: a short hint', async () => {
    const { fetchFn } = fakeFetch({ GET: () => ({ status: 200, json: { ok: true, sites: [], used: 0, limit: 5 } }) });

    render(<MySitesPage open onClose={vi.fn()} onSignIn={vi.fn()} onBuy={vi.fn()} fetchFn={fetchFn} />);

    expect((await screen.findByTestId('my-sites-empty')).textContent).toContain('No sites yet');
  });
});

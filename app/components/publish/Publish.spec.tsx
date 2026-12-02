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

describe('the same project is recognised again (Task 10E-fix4)', () => {
  it('publish, reload (the project now also has its online id), open again: "Update site" with the same slug', async () => {
    let published: PublishedSite | undefined;

    const first = fakeFetch({
      GET: () => ({
        status: 200,
        json: { ok: true, sites: published ? [published] : [], used: published ? 1 : 0, limit: 20 },
      }),
      POST: () => {
        // the server saves the id the browser sent: the chat id (the project was not saved online yet)
        published = site({
          slug: '52p9ea9l01',
          projectId: 'chat-1',
          link: 'https://s-52p9ea9l01.crp831035.workers.dev',
        });
        return { status: 200, json: { ok: true, updated: false, site: published } };
      },
    });

    const { unmount } = render(
      <PublishDialog
        open
        onClose={vi.fn()}
        projectId="chat-1"
        projectIds={['chat-1']}
        defaultTitle="Silver shop"
        plan="ultra"
        getRuntime={async () => runtime}
        onSignIn={vi.fn()}
        onBuy={vi.fn()}
        fetchFn={first.fetchFn}
      />,
    );

    await screen.findByText('0 of 20 sites used · Ultra plan');
    fireEvent.click(screen.getByTestId('publish-submit'));
    await screen.findByTestId('publish-live');
    unmount();

    // "reload": the project was saved online meanwhile, so its first id is now the online id
    for (const keepBrowserMemory of [true, false]) {
      if (!keepBrowserMemory) {
        localStorage.clear();
      }

      const again = fakeFetch({
        GET: () => ({ status: 200, json: { ok: true, sites: [published], used: 1, limit: 20 } }),
        POST: () => ({ status: 200, json: { ok: true, updated: true, site: published } }),
      });

      const view = render(
        <PublishDialog
          open
          onClose={vi.fn()}
          projectId="cloud-7f3a"
          projectIds={['cloud-7f3a', 'chat-1']}
          defaultTitle="Silver shop"
          plan="ultra"
          getRuntime={async () => runtime}
          onSignIn={vi.fn()}
          onBuy={vi.fn()}
          fetchFn={again.fetchFn}
        />,
      );

      await waitFor(() => expect(screen.getByTestId('publish-submit').textContent).toBe('Update site'));
      expect(screen.queryByTestId('publish-choice')).toBeNull();
      expect(screen.getByTestId('publish-current-link').textContent).toContain('s-52p9ea9l01');

      fireEvent.click(screen.getByTestId('publish-submit'));
      await screen.findByText('Updated! Your site is live.');

      // the same slug, and the online id from now on
      expect(again.calls.find((call) => call.method === 'POST')?.body).toMatchObject({
        slug: '52p9ea9l01',
        projectId: 'cloud-7f3a',
      });
      expect(JSON.parse(localStorage.getItem('ca_published_sites')!)).toMatchObject({
        'cloud-7f3a': '52p9ea9l01',
        'chat-1': '52p9ea9l01',
      });

      view.unmount();
    }
  });

  const twoSites = () =>
    fakeFetch({
      GET: () => ({
        status: 200,
        json: {
          ok: true,
          used: 2,
          limit: 20,
          sites: [
            site({
              slug: 'aaaa1111',
              title: 'Shop',
              projectId: 'other-1',
              link: 'https://s-aaaa1111.crp831035.workers.dev',
            }),
            site({
              slug: 'bbbb2222',
              title: 'Blog',
              projectId: 'other-2',
              link: 'https://s-bbbb2222.crp831035.workers.dev',
            }),
          ],
        },
      }),
      POST: (body) => ({
        status: 200,
        json: { ok: true, updated: Boolean(body.slug), site: site({ slug: body.slug ?? 'new99999' }) },
      }),
    });

  it('no remembered site but other sites: a short choice; "Update an existing site" sends that slug', async () => {
    const { fetchFn, calls } = twoSites();

    renderDialog(fetchFn, { projectId: 'chat-9', projectIds: ['chat-9'] });

    const choice = await screen.findByTestId('publish-choice');
    expect(screen.queryByTestId('publish-submit')).toBeNull();
    expect(choice.textContent).toContain('Update an existing site');

    const options = within(choice).getAllByTestId('publish-choice-site');
    expect(options.map((option) => option.textContent)).toEqual([
      'Shops-aaaa1111.crp831035.workers.dev',
      'Blogs-bbbb2222.crp831035.workers.dev',
    ]);
    options.forEach((option) => expect(option.className).toContain('min-h-11'));
    expect(within(choice).getByTestId('publish-choice-new').className).toContain('min-h-11');

    fireEvent.click(options[1]);

    expect(screen.getByTestId('publish-submit').textContent).toBe('Update site');
    fireEvent.click(screen.getByTestId('publish-submit'));
    await screen.findByText('Updated! Your site is live.');

    expect(calls.find((call) => call.method === 'POST')?.body.slug).toBe('bbbb2222');
    expect(JSON.parse(localStorage.getItem('ca_published_sites')!)).toMatchObject({ 'chat-9': 'bbbb2222' });
  });

  it('"Publish as a new site" publishes without a slug', async () => {
    const { fetchFn, calls } = twoSites();

    renderDialog(fetchFn, { projectId: 'chat-9', projectIds: ['chat-9'] });

    fireEvent.click(await screen.findByTestId('publish-choice-new'));
    expect(screen.getByTestId('publish-submit').textContent).toBe('Publish');

    fireEvent.click(screen.getByTestId('publish-submit'));
    await screen.findByTestId('publish-live');
    expect(calls.find((call) => call.method === 'POST')?.body.slug).toBeUndefined();
  });
});

describe('My sites when the plan ended (Task 10G)', () => {
  it('a live site says when it goes offline, with Buy credits; a removed one says "Offline: plan ended"', async () => {
    const onBuy = vi.fn();

    const { fetchFn } = fakeFetch({
      GET: () => ({
        status: 200,
        json: {
          ok: true,
          used: 1,
          limit: 0,
          planEnded: { endedAt: '2026-12-01T00:00:00Z', offlineOn: '2026-12-15T00:00:00Z' },
          sites: [
            site(),
            site({
              slug: 'gone0001',
              title: 'Old shop',
              status: 'removed',
              removedAt: '2026-11-30T00:00:00Z',
              removedReason: 'plan_ended',
            }),
          ],
        },
      }),
    });

    render(<MySitesPage open onClose={vi.fn()} onSignIn={vi.fn()} onBuy={onBuy} fetchFn={fetchFn} />);

    const notice = await screen.findByTestId('site-plan-ended');
    expect(notice.textContent).toContain('Your plan ended. This site goes offline on');
    expect(notice.textContent).toContain('2026');
    expect(screen.getAllByTestId('site-plan-ended')).toHaveLength(1);

    const buy = within(notice).getByText('Buy credits');
    expect(buy.className).toContain('min-h-11');
    fireEvent.click(buy);
    expect(onBuy).toHaveBeenCalled();

    expect(within(screen.getAllByTestId('site-card')[1]).getByTestId('site-status').textContent).toBe(
      'Offline: plan ended',
    );
  });
});

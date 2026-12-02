import { useCallback, useEffect, useState } from 'react';
import { PLAIN_LETTERS } from '~/components/publish/PublishDialog';
import { ConfirmationDialog } from '~/components/ui/Dialog';
import { PRODUCT_NAME } from '~/lib/brand';
import type { PublishedSite } from '~/lib/publish/client';
import { reasonLabel } from '~/lib/publish/safety';
import { getAccessToken } from '~/lib/supabase/credits';
import { classNames } from '~/utils/classNames';

/**
 * /admin/sites: open abuse reports and all published sites, with Unpublish,
 * Block / Unblock user and Close report. The server checks for every request
 * that the signed-in user is an admin (ADMIN_EMAILS); this page only shows what
 * the server allows.
 */

interface Report {
  id: string;
  site_slug: string;
  reason: string;
  details: string;
  reporter_email: string | null;
  created_at: string;
}

interface AdminData {
  reports: Report[];
  sites: Array<PublishedSite & { userId: string }>;
  blockedUserIds: string[];
}

type Action =
  | { action: 'unpublish'; slug: string; label: string }
  | { action: 'block' | 'unblock'; userId: string; label: string }
  | { action: 'close'; reportId: string; label: string };

const button =
  'flex min-h-11 items-center justify-center rounded-xl px-3 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-60';

const quiet = `${button} border border-ca-elements-borderColor bg-transparent text-ca-elements-textPrimary hover:bg-ca-elements-item-backgroundActive`;
const danger = `${button} bg-red-600 text-white hover:bg-red-700`;

async function call(fetchFn: typeof fetch, init?: RequestInit, path = '/api/admin/sites') {
  const token = await getAccessToken();

  if (!token) {
    return { status: 401, json: { message: 'Please sign in first.' } as Record<string, unknown> };
  }

  const response = await fetchFn(path, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, ...(init?.body ? { 'Content-Type': 'application/json' } : {}) },
  });

  return { status: response.status, json: (await response.json().catch(() => ({}))) as Record<string, unknown> };
}

export function AdminSitesPage({ fetchFn = fetch }: { fetchFn?: typeof fetch }) {
  const [data, setData] = useState<AdminData | undefined>();
  const [problem, setProblem] = useState<{ status: number; message: string } | undefined>();
  const [confirming, setConfirming] = useState<Action | null>(null);
  const [notice, setNotice] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const { status, json } = await call(fetchFn);

      if (status !== 200) {
        setProblem({ status, message: typeof json.message === 'string' ? json.message : 'Something went wrong.' });
        return;
      }

      setProblem(undefined);
      setData(json as unknown as AdminData);
    } catch {
      setProblem({ status: 0, message: 'Could not reach the server.' });
    }
  }, [fetchFn]);

  useEffect(() => {
    void load();
  }, [load]);

  const run = async (action: Action) => {
    setBusy(true);
    setNotice(undefined);

    try {
      const { label: _label, ...body } = action;
      const { status, json } = await call(fetchFn, { method: 'POST', body: JSON.stringify(body) });

      setNotice(
        status === 200
          ? 'Done.'
          : `${typeof json.message === 'string' ? json.message : 'Something went wrong.'} (Error: ${String(json.code ?? 'unknown')} (${status}))`,
      );
      await load();
    } catch {
      setNotice('Could not reach the server.');
    } finally {
      setBusy(false);
    }
  };

  const runCleanupNow = async () => {
    setBusy(true);
    setNotice(undefined);

    try {
      const { status, json } = await call(fetchFn, { method: 'POST', body: '{}' }, '/api/admin/cleanup');
      const removed = Array.isArray(json.removed) ? json.removed.length : 0;
      const failed = Array.isArray(json.failed) ? json.failed.length : 0;

      setNotice(
        status === 200 && json.ok === true
          ? `Cleanup done: ${removed} removed, ${failed} failed, ${Number(json.waiting ?? 0)} waiting for the next run.`
          : `Cleanup did not run. (Error: ${String(json.code ?? json.reason ?? 'unknown')} (${status}))`,
      );
      await load();
    } catch {
      setNotice('Could not reach the server.');
    } finally {
      setBusy(false);
    }
  };

  const liveSlugs = new Set(data?.sites.filter((site) => site.status === 'live').map((site) => site.slug));
  const blocked = new Set(data?.blockedUserIds);

  return (
    <main className="min-h-full w-full overflow-y-auto bg-ca-elements-background-depth-1 text-ca-elements-textPrimary">
      <article className="mx-auto max-w-3xl px-4 py-6">
        <a href="/" className="text-sm text-ca-elements-textSecondary underline">
          Back to {PRODUCT_NAME}
        </a>
        <h1 className="mt-4 text-2xl font-semibold">Published sites (admin)</h1>

        {problem ? (
          <div
            role="alert"
            data-testid="admin-problem"
            className="mt-4 rounded-xl border border-red-500/40 bg-red-500/10 p-3"
          >
            <p className="font-semibold">{problem.message}</p>
            {problem.status === 401 && (
              <p className="mt-1 text-sm text-ca-elements-textSecondary">
                Sign in on the{' '}
                <a href="/" className="underline">
                  main page
                </a>{' '}
                first, then open this page again.
              </p>
            )}
          </div>
        ) : !data ? (
          <p className="mt-6 text-ca-elements-textSecondary">Loading...</p>
        ) : (
          <>
            {notice && (
              <p
                role="status"
                data-testid="admin-notice"
                className="mt-4 rounded-xl bg-ca-elements-background-depth-2 p-3 text-sm"
              >
                {notice}
              </p>
            )}

            <button
              type="button"
              data-testid="admin-cleanup"
              disabled={busy}
              onClick={() => void runCleanupNow()}
              className={`${quiet} mt-4 w-full`}
            >
              Run cleanup now
            </button>
            <p className="mt-1 text-xs text-ca-elements-textSecondary">
              Unpublishes sites whose plan ended more than 14 days ago (at most 20 per run). It also runs once a day.
            </p>

            <h2 className="mt-6 text-lg font-semibold">Open reports ({data.reports.length})</h2>
            {data.reports.length === 0 && (
              <p className="mt-2 text-sm text-ca-elements-textSecondary">No open reports.</p>
            )}
            <ul className="mt-2 space-y-2" data-testid="admin-reports">
              {data.reports.map((report) => (
                <li
                  key={report.id}
                  className="rounded-xl border border-ca-elements-borderColor bg-ca-elements-background-depth-2 p-3"
                >
                  <p className="font-semibold">{reasonLabel(report.reason)}</p>
                  <p className="break-all text-sm" style={PLAIN_LETTERS}>
                    Site: s-{report.site_slug} {liveSlugs.has(report.site_slug) ? '(live)' : '(not live)'}
                  </p>
                  {report.details && <p className="mt-1 whitespace-pre-wrap break-words text-sm">{report.details}</p>}
                  <p className="mt-1 text-xs text-ca-elements-textSecondary">
                    {new Date(report.created_at).toLocaleString()}
                    {report.reporter_email ? ` · reply to ${report.reporter_email}` : ''}
                  </p>
                  <div className="mt-2 grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      className={danger}
                      disabled={busy || !liveSlugs.has(report.site_slug)}
                      onClick={() =>
                        setConfirming({
                          action: 'unpublish',
                          slug: report.site_slug,
                          label: `Unpublish s-${report.site_slug}?`,
                        })
                      }
                    >
                      Unpublish
                    </button>
                    <button
                      type="button"
                      className={quiet}
                      disabled={busy}
                      onClick={() =>
                        setConfirming({ action: 'close', reportId: report.id, label: 'Close this report?' })
                      }
                    >
                      Close report
                    </button>
                  </div>
                </li>
              ))}
            </ul>

            <h2 className="mt-8 text-lg font-semibold">All published sites ({data.sites.length})</h2>
            <ul className="mt-2 space-y-2" data-testid="admin-sites">
              {data.sites.map((site) => (
                <li
                  key={site.slug}
                  className={classNames(
                    'rounded-xl border border-ca-elements-borderColor bg-ca-elements-background-depth-2 p-3',
                    site.status === 'removed' && 'opacity-70',
                  )}
                >
                  <p className="font-semibold break-words">
                    {site.title}{' '}
                    <span className="text-xs font-normal text-ca-elements-textSecondary">
                      {site.status === 'live' ? 'Live' : 'Removed'}
                      {blocked.has(site.userId) ? ' · user blocked' : ''}
                    </span>
                  </p>
                  <a
                    href={site.link}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="block break-all text-sm underline"
                    style={PLAIN_LETTERS}
                  >
                    {site.link}
                  </a>
                  <p className="text-xs text-ca-elements-textSecondary">User {site.userId.slice(0, 8)}</p>
                  <div className="mt-2 grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      className={danger}
                      disabled={busy || site.status !== 'live'}
                      onClick={() =>
                        setConfirming({ action: 'unpublish', slug: site.slug, label: `Unpublish “${site.title}”?` })
                      }
                    >
                      Unpublish
                    </button>
                    {blocked.has(site.userId) ? (
                      <button
                        type="button"
                        className={quiet}
                        disabled={busy}
                        onClick={() =>
                          setConfirming({
                            action: 'unblock',
                            userId: site.userId,
                            label: 'Allow this user to publish again?',
                          })
                        }
                      >
                        Unblock user
                      </button>
                    ) : (
                      <button
                        type="button"
                        className={quiet}
                        disabled={busy}
                        onClick={() =>
                          setConfirming({
                            action: 'block',
                            userId: site.userId,
                            label: 'Block this user from publishing?',
                          })
                        }
                      >
                        Block this user
                      </button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          </>
        )}
      </article>

      <ConfirmationDialog
        isOpen={confirming !== null}
        onClose={() => setConfirming(null)}
        title={confirming?.label ?? ''}
        description="This is saved in the log with your admin account."
        confirmLabel="Yes"
        variant={confirming?.action === 'close' || confirming?.action === 'unblock' ? 'default' : 'destructive'}
        onConfirm={() => {
          const action = confirming;
          setConfirming(null);

          if (action) {
            void run(action);
          }
        }}
      />
    </main>
  );
}

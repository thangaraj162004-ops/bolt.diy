import * as RadixDialog from '@radix-ui/react-dialog';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { toast } from 'react-toastify';
import { PLAIN_LETTERS } from './PublishDialog';
import { timeAgo } from '~/components/projects/ProjectsPage';
import { ConfirmationDialog } from '~/components/ui/Dialog';
import { useBackToClose } from '~/lib/hooks/useBackToClose';
import {
  forgetSite,
  formatDay,
  formatSize,
  friendlyPublishError,
  listMySites,
  unpublishSite,
  type FriendlyError,
  type PublishedSite,
  type SitesList,
} from '~/lib/publish/client';
import { classNames } from '~/utils/classNames';

export interface MySitesPageProps {
  open: boolean;
  onClose: () => void;
  onSignIn: () => void;
  onBuy: () => void;
  fetchFn?: typeof fetch;

  /** For tests: the current time. */
  now?: number;
}

/**
 * "My sites": the user's published sites (from GET /api/publish) with a "..."
 * sheet per site: Open, Copy link, Unpublish (asks first). Full screen on
 * phones; a centered column on wider screens.
 */
export function MySitesPage({ open, onClose, onSignIn, onBuy, fetchFn, now }: MySitesPageProps) {
  const [list, setList] = useState<SitesList | undefined>();
  const [error, setError] = useState<FriendlyError | undefined>();
  const [actionsFor, setActionsFor] = useState<PublishedSite | null>(null);
  const [removing, setRemoving] = useState<PublishedSite | null>(null);
  const [busySlug, setBusySlug] = useState<string | undefined>();

  useBackToClose(open, onClose);
  useBackToClose(open && actionsFor !== null, () => setActionsFor(null));

  const load = useCallback(() => {
    setError(undefined);
    listMySites(fetchFn)
      .then(setList)
      .catch((loadError) => setError(friendlyPublishError(loadError)));
  }, [fetchFn]);

  useEffect(() => {
    if (open) {
      setList(undefined);
      setActionsFor(null);
      setRemoving(null);
      load();
    }
  }, [open, load]);

  if (!open) {
    return null;
  }

  const fromSheet = (action: (site: PublishedSite) => void) => () => {
    const site = actionsFor;
    setActionsFor(null);

    if (site) {
      action(site);
    }
  };

  const copyLink = async (site: PublishedSite) => {
    try {
      await navigator.clipboard.writeText(site.link);
      toast.success('Link copied');
    } catch {
      toast.error('Could not copy the link');
    }
  };

  const unpublish = async (site: PublishedSite) => {
    setBusySlug(site.slug);

    try {
      const removed = await unpublishSite(site.slug, fetchFn);
      forgetSite(site.slug);
      setList(
        (current) =>
          current && {
            ...current,
            used: Math.max(0, current.used - 1),
            sites: current.sites.map((item) => (item.slug === removed.slug ? removed : item)),
          },
      );
      toast.success('Site unpublished');
    } catch (unpublishError) {
      const friendly = friendlyPublishError(unpublishError);
      toast.error(`${friendly.message} ${friendly.code ?? ''}`.trim());
    } finally {
      setBusySlug(undefined);
    }
  };

  const sites = list?.sites ?? [];

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="My sites"
      data-testid="my-sites-page"
      className="fixed inset-0 z-[1000] flex flex-col bg-ca-elements-background-depth-1 text-ca-elements-textPrimary"
    >
      <div className="flex h-14 shrink-0 items-center gap-1 border-b border-ca-elements-borderColor px-1">
        <button
          type="button"
          aria-label="Back"
          onClick={onClose}
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg bg-transparent"
        >
          <span className="i-ph:arrow-left text-xl" aria-hidden="true" />
        </button>
        <h2 className="min-w-0 flex-1 truncate text-base font-semibold">My sites</h2>
        {list && (
          <span className="pr-3 text-sm text-ca-elements-textSecondary" data-testid="my-sites-usage">
            {list.limit > 0 ? `${list.used} of ${list.limit} used` : `${list.used} live`}
          </span>
        )}
      </div>

      <div className="flex-1 overflow-y-auto overflow-x-hidden">
        <div className="mx-auto w-full max-w-2xl px-4 pt-3 pb-8">
          {error ? (
            <div
              role="alert"
              className="rounded-xl border border-red-500/40 bg-red-500/10 p-3 text-sm"
              data-testid="my-sites-error"
            >
              <p className="font-semibold">{error.title}</p>
              <p className="mt-1 text-ca-elements-textSecondary">{error.message}</p>
              {error.code && (
                <p className="mt-1 font-mono text-xs text-ca-elements-textTertiary" data-testid="publish-error-code">
                  {error.code}
                </p>
              )}
              <button
                type="button"
                className="mt-3 flex min-h-11 w-full items-center justify-center rounded-xl bg-accent-700 px-4 text-base font-medium text-white"
                onClick={error.action === 'sign-in' ? onSignIn : error.action === 'buy' ? onBuy : load}
              >
                {error.action === 'sign-in' ? 'Sign in' : error.action === 'buy' ? 'Buy credits' : 'Try again'}
              </button>
            </div>
          ) : !list ? (
            <p className="py-10 text-center text-ca-elements-textSecondary">Loading your sites...</p>
          ) : sites.length === 0 ? (
            <div className="flex flex-col items-center gap-3 py-12 text-center" data-testid="my-sites-empty">
              <span className="flex h-14 w-14 items-center justify-center rounded-2xl bg-ca-elements-background-depth-3 text-ca-elements-textSecondary">
                <span className="i-ph:globe-simple text-2xl" aria-hidden="true" />
              </span>
              <p className="text-lg font-semibold">No sites yet</p>
              <p className="max-w-xs text-sm text-ca-elements-textSecondary">
                Open a project and choose Deploy, then Publish, to get a live link.
              </p>
            </div>
          ) : (
            <ul className="space-y-2" data-testid="my-sites-list">
              {sites.map((site) => (
                <li
                  key={site.slug}
                  data-testid="site-card"
                  className={classNames(
                    'flex min-h-[72px] items-center rounded-xl border border-ca-elements-borderColor bg-ca-elements-background-depth-2',
                    site.status === 'removed' && 'opacity-70',
                  )}
                >
                  <div className="min-w-0 flex-1 py-3 pl-3">
                    <div className="flex items-center gap-2">
                      <span className="line-clamp-2 min-w-0 break-words text-base font-medium">{site.title}</span>
                      <span
                        data-testid="site-status"
                        className={classNames(
                          'shrink-0 rounded-full px-2 py-0.5 text-xs font-medium',
                          site.status === 'live'
                            ? 'bg-green-500/15 text-green-700 dark:text-green-300'
                            : 'bg-ca-elements-background-depth-3 text-ca-elements-textSecondary',
                        )}
                      >
                        {busySlug === site.slug
                          ? 'Removing...'
                          : site.status === 'live'
                            ? 'Live'
                            : site.removedReason === 'plan_ended'
                              ? 'Offline: plan ended'
                              : 'Removed'}
                      </span>
                    </div>
                    {site.status === 'live' ? (
                      <a
                        href={site.link}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="block break-all text-sm text-ca-elements-item-contentAccent"
                        style={PLAIN_LETTERS}
                      >
                        {site.link.replace(/^https:\/\//, '')}
                      </a>
                    ) : (
                      <span
                        className="block break-all text-sm text-ca-elements-textTertiary line-through"
                        style={PLAIN_LETTERS}
                      >
                        {site.link.replace(/^https:\/\//, '')}
                      </span>
                    )}
                    <span className="text-sm text-ca-elements-textSecondary" data-testid="site-date">
                      {site.status === 'live' ? 'Updated' : 'Removed'}{' '}
                      {timeAgo(site.status === 'live' ? site.updatedAt : (site.removedAt ?? site.updatedAt), now)} ·{' '}
                      {formatSize(site.totalBytes)}
                    </span>
                    {site.status === 'live' && list?.planEnded && (
                      <div
                        className="mt-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-2"
                        data-testid="site-plan-ended"
                      >
                        <p className="text-sm">
                          Your plan ended. This site goes offline on {formatDay(list.planEnded.offlineOn)}.
                        </p>
                        <button
                          type="button"
                          onClick={onBuy}
                          className="mt-2 flex min-h-11 w-full items-center justify-center rounded-xl bg-accent-700 px-4 text-base font-medium text-white hover:bg-accent-800"
                        >
                          Buy credits
                        </button>
                      </div>
                    )}
                  </div>
                  {site.status === 'live' && (
                    <button
                      type="button"
                      aria-label={`More actions for ${site.title}`}
                      data-testid="site-more"
                      disabled={busySlug === site.slug}
                      onClick={() => setActionsFor(site)}
                      className="mr-1 flex h-11 w-11 shrink-0 items-center justify-center rounded-lg bg-transparent text-ca-elements-textSecondary"
                    >
                      <span className="i-ph:dots-three-bold text-xl" aria-hidden="true" />
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
          <p className="mt-6 text-center text-sm text-ca-elements-textSecondary" data-testid="my-sites-terms">
            <a href="/terms-sites" className="underline">
              Terms for published sites
            </a>
            {' · '}
            <a href="/report" className="underline">
              Report abuse
            </a>
          </p>
        </div>
      </div>

      {/* "..." actions: a bottom sheet on phones, a small centered card on wider screens */}
      <RadixDialog.Root open={actionsFor !== null} onOpenChange={(value) => !value && setActionsFor(null)}>
        <RadixDialog.Portal>
          <RadixDialog.Overlay className="fixed inset-0 z-[9998] bg-black/50" />
          <RadixDialog.Content
            data-testid="site-sheet"
            className={classNames(
              'fixed z-[9999] overflow-y-auto border-ca-elements-borderColor bg-ca-elements-background-depth-1 text-ca-elements-textPrimary shadow-2xl focus:outline-none',
              'touch:inset-x-0 touch:bottom-0 touch:max-h-[85dvh] touch:rounded-t-2xl touch:border-t touch:px-3 touch:pt-2 touch:pb-[calc(0.75rem+env(safe-area-inset-bottom))]',
              'mouse:left-1/2 mouse:top-1/2 mouse:w-[min(360px,calc(100vw-32px))] mouse:-translate-x-1/2 mouse:-translate-y-1/2 mouse:rounded-2xl mouse:border mouse:p-2',
            )}
          >
            <div
              className="mx-auto mb-2 h-1 w-10 rounded-full bg-ca-elements-borderColor mouse:hidden"
              aria-hidden="true"
            />
            <RadixDialog.Title className="truncate px-3 pb-1 text-sm font-medium text-ca-elements-textSecondary">
              {actionsFor?.title}
            </RadixDialog.Title>
            <RadixDialog.Description className="sr-only">Actions for this site.</RadixDialog.Description>
            <SheetRow
              icon="i-ph:arrow-square-out"
              onClick={fromSheet((site) => window.open(site.link, '_blank', 'noopener,noreferrer'))}
            >
              Open
            </SheetRow>
            <SheetRow icon="i-ph:copy" onClick={fromSheet((site) => void copyLink(site))}>
              Copy link
            </SheetRow>
            <SheetRow icon="i-ph:trash" danger onClick={fromSheet(setRemoving)}>
              Unpublish
            </SheetRow>
          </RadixDialog.Content>
        </RadixDialog.Portal>
      </RadixDialog.Root>

      <ConfirmationDialog
        isOpen={removing !== null}
        onClose={() => setRemoving(null)}
        title="Unpublish this site?"
        description={`“${removing?.title ?? ''}” will go offline and its link will stop working. You can publish the project again later as a new site.`}
        confirmLabel="Unpublish"
        variant="destructive"
        onConfirm={() => {
          const site = removing;
          setRemoving(null);

          if (site) {
            void unpublish(site);
          }
        }}
      />
    </div>
  );
}

function SheetRow({
  icon,
  danger,
  onClick,
  children,
}: {
  icon: string;
  danger?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={classNames(
        'flex min-h-[52px] w-full items-center gap-3 rounded-xl bg-transparent px-3 text-left text-base hover:bg-ca-elements-item-backgroundActive',
        danger ? 'text-red-500' : 'text-ca-elements-textPrimary',
      )}
    >
      <span className={`${icon} shrink-0 text-xl`} aria-hidden="true" />
      {children}
    </button>
  );
}

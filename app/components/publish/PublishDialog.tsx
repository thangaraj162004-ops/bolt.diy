import * as RadixDialog from '@radix-ui/react-dialog';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'react-toastify';
import { useBackToClose } from '~/lib/hooks/useBackToClose';
import { planName } from '~/lib/payments/packs';
import {
  friendlyPublishError,
  listMySites,
  siteForProject,
  type FriendlyError,
  type PublishedSite,
  type SitesList,
} from '~/lib/publish/client';
import type { BuildRuntime } from '~/lib/publish/collect';
import { publishProject, type PublishStep } from '~/lib/publish/flow';
import { MAX_TITLE_LENGTH } from '~/lib/publish/limits';
import { classNames } from '~/utils/classNames';

export interface PublishDialogProps {
  open: boolean;
  onClose: () => void;

  /** The project's id (its online id when it is saved online); sent with the site. */
  projectId?: string;

  /** Every id the project has (online id and browser chat id); a remembered site is found by any of them. */
  projectIds?: string[];
  defaultTitle?: string;

  /** The active plan id ('pro', 'ultra'), for the "x of y sites" line. */
  plan?: string;

  /** The preview runtime that builds the project. */
  getRuntime: () => Promise<BuildRuntime>;
  onSignIn: () => void;
  onBuy: () => void;
  fetchFn?: typeof fetch;
}

type Status =
  | { kind: 'idle' }
  | { kind: 'working'; step: PublishStep }
  | { kind: 'live'; site: PublishedSite; updated: boolean; skipped: string[] }
  | { kind: 'error'; error: FriendlyError };

/** Links read letter by letter: the font must not turn "3x9" into "3×9". */
export const PLAIN_LETTERS = { fontFeatureSettings: '"calt" 0' };

const STEP_TEXT: Record<PublishStep, string> = { building: 'Building...', uploading: 'Uploading...' };

const buttonBase =
  'flex min-h-11 items-center justify-center gap-2 rounded-xl px-4 text-base font-medium disabled:cursor-not-allowed disabled:opacity-60';

const primaryButton = `${buttonBase} bg-accent-700 text-white hover:bg-accent-800`;
const secondaryButton = `${buttonBase} border border-ca-elements-borderColor bg-transparent text-ca-elements-textPrimary hover:bg-ca-elements-item-backgroundActive`;

/**
 * Deploy menu > Publish: builds the project, uploads it and shows the live link.
 * Phones: a bottom sheet; wider screens: a centered dialog. Buttons are 44 px high.
 */
export function PublishDialog({
  open,
  onClose,
  projectId,
  projectIds,
  defaultTitle,
  plan,
  getRuntime,
  onSignIn,
  onBuy,
  fetchFn,
}: PublishDialogProps) {
  const [title, setTitle] = useState(defaultTitle ?? '');
  const [sites, setSites] = useState<SitesList | undefined>();
  const [listError, setListError] = useState<FriendlyError | undefined>();
  const [status, setStatus] = useState<Status>({ kind: 'idle' });

  // no remembered site but the user has sites: update one of them (its slug) or publish a 'new' one
  const [choice, setChoice] = useState<string | undefined>();
  const working = status.kind === 'working';
  const workingRef = useRef(false);

  useBackToClose(open, onClose);

  // fresh state each time it opens (unless a publish is still running)
  useEffect(() => {
    if (!open || workingRef.current) {
      return undefined;
    }

    let current = true;
    setTitle((defaultTitle ?? '').slice(0, MAX_TITLE_LENGTH));
    setStatus({ kind: 'idle' });
    setSites(undefined);
    setListError(undefined);
    setChoice(undefined);

    listMySites(fetchFn)
      .then((list) => current && setSites(list))
      .catch((error) => current && setListError(friendlyPublishError(error)));

    return () => {
      current = false;
    };
  }, [open]);

  const ids = projectIds?.length ? projectIds : projectId ? [projectId] : [];
  const remembered = ids.length ? siteForProject(ids, sites?.sites) : undefined;
  const liveSites = sites?.sites.filter((site) => site.status === 'live') ?? [];
  const slug = remembered ?? (choice && choice !== 'new' ? choice : undefined);
  const isUpdate = Boolean(slug);

  // the short choice: only once the list is known, before anything else happened
  const needsChoice = !remembered && choice === undefined && liveSites.length > 0 && status.kind === 'idle';
  const existing = sites?.sites.find((site) => site.slug === slug);

  const publish = async () => {
    workingRef.current = true;

    try {
      const runtime = await getRuntime();

      const outcome = await publishProject({
        runtime,
        title: title.trim() || 'My site',
        projectId,
        projectIds: ids,
        slug,
        fetchFn,
        onStep: (step) => setStatus({ kind: 'working', step }),
      });

      setStatus({ kind: 'live', ...outcome });

      // the new count of sites used
      listMySites(fetchFn)
        .then(setSites)
        .catch(() => undefined);
    } catch (error) {
      setStatus({ kind: 'error', error: friendlyPublishError(error) });
    } finally {
      workingRef.current = false;
    }
  };

  const error = status.kind === 'error' ? status.error : listError;
  const planLabel = planName(plan);

  return (
    <RadixDialog.Root open={open} onOpenChange={(value) => !value && onClose()}>
      <RadixDialog.Portal>
        <RadixDialog.Overlay className="fixed inset-0 z-[9998] bg-black/50" />
        <RadixDialog.Content
          data-testid="publish-dialog"
          aria-describedby={undefined}
          className={classNames(
            'fixed z-[9999] flex flex-col overflow-y-auto border-ca-elements-borderColor bg-ca-elements-background-depth-1 text-ca-elements-textPrimary shadow-2xl focus:outline-none',

            // phone: a bottom sheet that fits the screen
            'touch:inset-x-0 touch:bottom-0 touch:max-h-[90dvh] touch:rounded-t-2xl touch:border-t touch:px-4 touch:pt-2 touch:pb-[calc(1rem+env(safe-area-inset-bottom))]',

            // wider: a centered dialog
            'mouse:left-1/2 mouse:top-1/2 mouse:max-h-[calc(100dvh-32px)] mouse:w-[min(440px,calc(100vw-32px))] mouse:-translate-x-1/2 mouse:-translate-y-1/2 mouse:rounded-2xl mouse:border mouse:p-5',
          )}
        >
          <div
            className="mx-auto mb-2 h-1 w-10 rounded-full bg-ca-elements-borderColor mouse:hidden"
            aria-hidden="true"
          />

          <div className="flex items-center gap-2">
            <RadixDialog.Title className="min-w-0 flex-1 text-lg font-semibold">
              {status.kind === 'live'
                ? status.updated
                  ? 'Site updated'
                  : 'Site published'
                : isUpdate
                  ? 'Update site'
                  : 'Publish site'}
            </RadixDialog.Title>
            <button
              type="button"
              aria-label="Close"
              onClick={onClose}
              className="-mr-2 flex h-11 w-11 shrink-0 items-center justify-center rounded-lg bg-transparent text-ca-elements-textSecondary"
            >
              <span className="i-ph:x text-xl" aria-hidden="true" />
            </button>
          </div>

          {status.kind === 'live' ? (
            <LiveSite site={status.site} updated={status.updated} skipped={status.skipped} />
          ) : (
            <>
              <label className="mt-3 block text-sm font-medium text-ca-elements-textSecondary" htmlFor="publish-title">
                Site title
              </label>
              <input
                id="publish-title"
                value={title}
                maxLength={MAX_TITLE_LENGTH}
                disabled={working}
                onChange={(event) => setTitle(event.target.value)}
                className="mt-1 h-11 w-full rounded-xl border border-ca-elements-borderColor bg-ca-elements-background-depth-2 px-3 text-base text-ca-elements-textPrimary focus:outline-none focus:ring-1 focus:ring-ca-elements-borderColorActive"
              />

              <p className="mt-3 text-sm text-ca-elements-textSecondary" data-testid="publish-usage">
                {sites
                  ? `${sites.used} of ${sites.limit} sites used${planLabel ? ` · ${planLabel} plan` : ' · No plan'}`
                  : listError
                    ? ''
                    : 'Checking your plan...'}
              </p>

              <p className="mt-1 text-sm text-ca-elements-textSecondary" data-testid="publish-terms">
                By publishing you agree to the{' '}
                <a href="/terms-sites" target="_blank" rel="noopener noreferrer" className="underline">
                  Terms for published sites
                </a>
                .
              </p>

              {existing && (
                <p
                  className="mt-1 break-all text-sm text-ca-elements-textSecondary"
                  data-testid="publish-current-link"
                  style={PLAIN_LETTERS}
                >
                  Live at {existing.link}
                </p>
              )}

              {working && (
                <p
                  className="mt-4 flex items-center gap-2 text-base font-medium"
                  role="status"
                  data-testid="publish-progress"
                >
                  <span className="i-svg-spinners:90-ring-with-bg text-lg" aria-hidden="true" />
                  {STEP_TEXT[status.step]}
                </p>
              )}

              {error && !working && (
                <div
                  role="alert"
                  data-testid="publish-error"
                  className="mt-4 rounded-xl border border-red-500/40 bg-red-500/10 p-3 text-sm"
                >
                  <p className="font-semibold text-ca-elements-textPrimary">{error.title}</p>
                  <p className="mt-1 break-words text-ca-elements-textSecondary">{error.message}</p>
                  {error.code && (
                    <p
                      className="mt-1 font-mono text-xs text-ca-elements-textTertiary"
                      data-testid="publish-error-code"
                    >
                      {error.code}
                    </p>
                  )}
                  {error.action === 'sign-in' && (
                    <button type="button" className={`${primaryButton} mt-3 w-full`} onClick={onSignIn}>
                      Sign in
                    </button>
                  )}
                  {error.action === 'buy' && (
                    <button type="button" className={`${primaryButton} mt-3 w-full`} onClick={onBuy}>
                      Buy credits
                    </button>
                  )}
                </div>
              )}

              {needsChoice ? (
                <div className="mt-4" data-testid="publish-choice">
                  <p className="text-sm text-ca-elements-textSecondary">
                    Update one of your sites with this project, or publish it as a new site.
                  </p>
                  <p className="mt-3 text-sm font-medium">Update an existing site</p>
                  <ul className="mt-1 space-y-2">
                    {liveSites.map((site) => (
                      <li key={site.slug}>
                        <button
                          type="button"
                          data-testid="publish-choice-site"
                          onClick={() => setChoice(site.slug)}
                          className={`${secondaryButton} w-full flex-col !items-start !gap-0 py-2 text-left`}
                        >
                          <span className="w-full truncate">{site.title}</span>
                          <span
                            className="w-full break-all text-sm font-normal text-ca-elements-textSecondary"
                            style={PLAIN_LETTERS}
                          >
                            {site.link.replace(/^https:\/\//, '')}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                  <button
                    type="button"
                    data-testid="publish-choice-new"
                    className={`${primaryButton} mt-3 w-full`}
                    onClick={() => setChoice('new')}
                  >
                    Publish as a new site
                  </button>
                </div>
              ) : (
                <>
                  <button
                    type="button"
                    data-testid="publish-submit"
                    className={`${primaryButton} mt-4 w-full`}
                    disabled={working || error?.action !== undefined}
                    onClick={() => void publish()}
                  >
                    {working
                      ? STEP_TEXT[status.step]
                      : status.kind === 'error'
                        ? 'Try again'
                        : isUpdate
                          ? 'Update site'
                          : 'Publish'}
                  </button>
                  {choice !== undefined && !remembered && !working && (
                    <button
                      type="button"
                      data-testid="publish-choice-again"
                      className={`${secondaryButton} mt-2 w-full`}
                      onClick={() => setChoice(undefined)}
                    >
                      Choose another site
                    </button>
                  )}
                </>
              )}
            </>
          )}
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
}

function LiveSite({ site, updated, skipped }: { site: PublishedSite; updated: boolean; skipped: string[] }) {
  const canShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function';

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(site.link);
      toast.success('Link copied');
    } catch {
      toast.error('Could not copy the link');
    }
  };

  return (
    <div className="mt-3" data-testid="publish-live">
      <p className="flex items-center gap-2 text-base font-semibold text-green-600 dark:text-green-400" role="status">
        <span className="i-ph:check-circle-fill text-xl" aria-hidden="true" />
        {updated ? 'Updated! Your site is live.' : 'Live! Your site is published.'}
      </p>
      <a
        href={site.link}
        target="_blank"
        rel="noopener noreferrer"
        data-testid="publish-link"
        style={PLAIN_LETTERS}
        className="mt-3 block break-all rounded-xl border border-ca-elements-borderColor bg-ca-elements-background-depth-2 px-3 py-3 text-base text-ca-elements-item-contentAccent"
      >
        {site.link}
      </a>
      <p className="mt-2 text-sm text-ca-elements-textSecondary">
        A new link can take up to a minute to start working.
      </p>
      {skipped.length > 0 && (
        <p className="mt-2 break-words text-sm text-ca-elements-textSecondary" data-testid="publish-skipped">
          Left out (this file type cannot be published): {skipped.slice(0, 5).join(', ')}
          {skipped.length > 5 ? ` and ${skipped.length - 5} more` : ''}
        </p>
      )}
      <div className={classNames('mt-4 grid gap-2', canShare ? 'grid-cols-3' : 'grid-cols-2')}>
        <button type="button" className={secondaryButton} onClick={() => void copy()}>
          <span className="i-ph:copy text-lg" aria-hidden="true" />
          Copy
        </button>
        <a href={site.link} target="_blank" rel="noopener noreferrer" className={secondaryButton}>
          <span className="i-ph:arrow-square-out text-lg" aria-hidden="true" />
          Open
        </a>
        {canShare && (
          <button
            type="button"
            className={secondaryButton}
            onClick={() => void navigator.share({ title: site.title, url: site.link }).catch(() => undefined)}
          >
            <span className="i-ph:share-network text-lg" aria-hidden="true" />
            Share
          </button>
        )}
      </div>
    </div>
  );
}

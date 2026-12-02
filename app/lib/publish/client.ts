import { MAX_PUBLISHES_PER_HOUR, MAX_SITE_BYTES, MAX_SITE_FILES } from './limits';
import { getAccessToken } from '~/lib/supabase/credits';

/**
 * Browser side of Publish: calls /api/publish with the user's Supabase access
 * token (never a key), turns its answers into plain words, and remembers which
 * site belongs to which project.
 */

export interface PublishedSite {
  slug: string;
  title: string;
  link: string;
  status: 'live' | 'removed';
  fileCount: number;
  totalBytes: number;
  projectId: string | null;
  createdAt: string;
  updatedAt: string;
  removedAt: string | null;

  /** Why it was removed: 'owner', 'admin' or 'plan_ended'. */
  removedReason?: string | null;
}

export interface SitesList {
  sites: PublishedSite[];
  used: number;
  limit: number;

  /** The plan ended: live sites go offline on `offlineOn` (14 days after the end). */
  planEnded?: { endedAt: string; offlineOn: string } | null;
}

/** "14 December 2026", in the user's language. */
export function formatDay(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' });
}

export interface UploadFile {
  path: string;
  contentBase64: string;
}

/** A refused or failed publish call, with the server's code (or our own: network, build_failed). */
export class PublishError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = 'PublishError';
  }
}

const SAFE_CODE = /^[a-z0-9_]{1,40}$/;

async function call<T>(method: 'GET' | 'POST' | 'DELETE', body?: unknown, fetchFn: typeof fetch = fetch): Promise<T> {
  const token = await getAccessToken();

  if (!token) {
    throw new PublishError('login_required', 'Please log in to publish.');
  }

  let response: Response;

  try {
    response = await fetchFn('/api/publish', {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new PublishError('network', 'Could not reach the server.');
  }

  let json: Record<string, unknown> = {};

  try {
    json = (await response.json()) as Record<string, unknown>;
  } catch {
    // an empty or non-JSON answer (for example a 413 from the network): handled below
  }

  if (!response.ok || json.error === true) {
    // only a plain code from our server; anything else (an HTML error page, a proxy error) is "unexpected_response"
    const code =
      typeof json.code === 'string' && SAFE_CODE.test(json.code)
        ? json.code
        : response.status === 413
          ? 'too_large'
          : 'unexpected_response';

    const message = typeof json.message === 'string' ? json.message : 'Something went wrong.';

    throw new PublishError(code, message, { ...json, httpStatus: response.status });
  }

  return json as T;
}

export function listMySites(fetchFn?: typeof fetch): Promise<SitesList> {
  return call<SitesList>('GET', undefined, fetchFn);
}

export async function publishFiles(
  input: { title: string; projectId?: string; slug?: string; files: UploadFile[] },
  fetchFn?: typeof fetch,
): Promise<{ site: PublishedSite; updated: boolean }> {
  return call('POST', input, fetchFn);
}

export async function unpublishSite(slug: string, fetchFn?: typeof fetch): Promise<PublishedSite> {
  return (await call<{ site: PublishedSite }>('DELETE', { slug }, fetchFn)).site;
}

/* ---------------------------------------------------------------- plain words */

/** "1.2 MB", "340 KB". */
export function formatSize(bytes: number): string {
  return bytes >= 1024 * 1024
    ? `${(bytes / (1024 * 1024)).toFixed(1)} MB`
    : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/** "14:35" in the user's own time. */
function clockTime(iso: string): string {
  return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export interface FriendlyError {
  title: string;
  message: string;

  /** The button to show with it, if any. */
  action?: 'sign-in' | 'buy';

  /** A short safe code to tell causes apart, for example "Error: deploy_failed (502)". Never a secret. */
  code?: string;
}

/** "Error: server_error (500) · step: list_sites · db: 42501": code, HTTP status, step and database code only. */
export function errorCodeLabel(error: unknown): string {
  const code = error instanceof PublishError && SAFE_CODE.test(error.code) ? error.code : 'unknown';
  const status = error instanceof PublishError ? error.details.httpStatus : undefined;
  const step = error instanceof PublishError ? error.details.step : undefined;
  const db = error instanceof PublishError ? error.details.db : undefined;
  const cf = error instanceof PublishError ? error.details.cf : undefined;

  return `Error: ${code}${typeof status === 'number' ? ` (${status})` : ''}${
    typeof step === 'string' && SAFE_CODE.test(step) ? ` · step: ${step}` : ''
  }${typeof db === 'string' && /^[A-Z0-9]{2,10}$/.test(db) ? ` · db: ${db}` : ''}${
    typeof cf === 'string' && /^[0-9]{3}(?::[0-9,]{1,40})?$/.test(cf) ? ` · cf: ${cf}` : ''
  }`;
}

/** A plain-language error for the dialog. `siteBytes` and `fileCount` are what the browser tried to send. */
export function friendlyPublishError(
  error: unknown,
  context: { siteBytes?: number; fileCount?: number; now?: number } = {},
): FriendlyError {
  return { ...plainWords(error, context), code: errorCodeLabel(error) };
}

function plainWords(error: unknown, context: { siteBytes?: number; fileCount?: number; now?: number }): FriendlyError {
  const code = error instanceof PublishError ? error.code : 'unknown';
  const details = error instanceof PublishError ? error.details : {};
  const siteBytes = typeof details.siteBytes === 'number' ? details.siteBytes : context.siteBytes;
  const fileCount = typeof details.fileCount === 'number' ? details.fileCount : context.fileCount;

  switch (code) {
    case 'login_required':
      return { title: 'Sign in to publish', message: 'Publishing needs an account.', action: 'sign-in' };
    case 'plan_required':
      return {
        title: 'Publishing needs a plan',
        message: 'Publishing is part of the Pro and Ultra plans. Buy a plan to publish your site.',
        action: 'buy',
      };
    case 'site_limit': {
      const limit = typeof details.limit === 'number' ? details.limit : undefined;
      return {
        title: 'Site limit reached',
        message: `You have used ${limit ? `all ${limit}` : 'all the'} sites of your plan. Unpublish a site in My sites to free a place.`,
      };
    }
    case 'global_limit':
      return { title: 'Publishing is full', message: 'Publishing is full right now. Please try again later.' };
    case 'too_large':
      return {
        title: 'Site too big',
        message: `This site is ${siteBytes ? formatSize(siteBytes) : 'too big'}. The limit is ${formatSize(MAX_SITE_BYTES)}. Use smaller images and try again.`,
      };
    case 'file_too_large':
      return { title: 'File too big', message: 'One file is bigger than 25 MB. Use a smaller file and try again.' };
    case 'too_many_files':
      return {
        title: 'Too many files',
        message: `This site has ${fileCount ?? 'too many'} files. The limit is ${MAX_SITE_FILES}.`,
      };
    case 'rate_limited': {
      const retryAt = typeof details.retryAt === 'string' ? details.retryAt : undefined;

      const minutes = retryAt
        ? Math.max(1, Math.ceil((Date.parse(retryAt) - (context.now ?? Date.now())) / 60_000))
        : 0;

      return {
        title: 'Please wait a bit',
        message: retryAt
          ? `You can publish ${MAX_PUBLISHES_PER_HOUR} times per hour. Try again at ${clockTime(retryAt)} (in about ${minutes} minute${minutes === 1 ? '' : 's'}).`
          : `You can publish ${MAX_PUBLISHES_PER_HOUR} times per hour. Try again later.`,
      };
    }
    case 'build_failed':
      return {
        title: 'The build failed',
        message: error instanceof Error && error.message ? error.message : 'The site could not be built.',
      };
    case 'publish_unavailable':
      return { title: 'Not available', message: 'Publishing is not set up yet.' };
    case 'no_index':
      return { title: 'No start page', message: 'The built site has no index.html, so it cannot be published.' };
    case 'empty_site':
      return { title: 'Nothing to publish', message: 'The build made no files to publish.' };
    case 'bad_path':
    case 'bad_file_type':
      return {
        title: 'A file cannot be published',
        message: `${typeof details.path === 'string' ? details.path : 'A file'} cannot be published. Rename or remove it and try again.`,
      };
    case 'site_not_found':
      return { title: 'Site not found', message: 'This site was removed. Publish it again as a new site.' };
    case 'network':
      return { title: 'No connection', message: 'Could not reach the server. Check your connection and try again.' };
    case 'deploy_failed':
      return { title: 'Publishing failed', message: 'Could not publish the site. Please try again in a minute.' };
    default:
      return { title: 'Something went wrong', message: 'Something went wrong. Please try again.' };
  }
}

/* ---------------------------------------------------------------- which site belongs to which project */

const STORAGE_KEY = 'ca_published_sites';

function readLinks(): Record<string, string> {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, string>) : {};
  } catch {
    return {};
  }
}

function writeLinks(links: Record<string, string>) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(links));
  } catch {
    // private mode: the server's list still knows (published_sites.project_id)
  }
}

/**
 * Remembers in this browser that the project is published as `slug`, under
 * every id it has (its browser chat id and, once saved online, its online id).
 */
export function rememberSite(projectIds: string | string[], slug: string) {
  const ids = (Array.isArray(projectIds) ? projectIds : [projectIds]).filter(Boolean);
  writeLinks({ ...readLinks(), ...Object.fromEntries(ids.map((id) => [id, slug])) });
}

/** Forgets a site (after Unpublish). */
export function forgetSite(slug: string) {
  writeLinks(Object.fromEntries(Object.entries(readLinks()).filter(([, value]) => value !== slug)));
}

/**
 * The live site of a project, looked up by every id the project has: a project
 * gets its online id only when it is first saved online, so a site published
 * before that is stored under the browser chat id (Task 10E-fix4). The server's
 * list wins: it is saved online, so it is also known on another device.
 */
export function siteForProject(
  projectIds: string | string[] | undefined,
  sites: PublishedSite[] | undefined,
): string | undefined {
  const ids = (Array.isArray(projectIds) ? projectIds : [projectIds]).filter((id): id is string => Boolean(id));

  const online = sites?.find(
    (site) => site.projectId !== null && ids.includes(site.projectId) && site.status === 'live',
  );

  if (online) {
    return online.slug;
  }

  const links = readLinks();

  for (const id of ids) {
    const local = links[id];

    // a site the server lists as removed (or not at all, once the list has loaded) is not used again
    if (local && (!sites || sites.some((site) => site.slug === local && site.status === 'live'))) {
      return local;
    }
  }

  return undefined;
}

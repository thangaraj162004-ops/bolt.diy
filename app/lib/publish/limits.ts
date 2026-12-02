/**
 * Publish limits (Task 10D, design B in docs/publish-plan-b.md: one Cloudflare
 * Worker per published site). The server enforces every one of them; the
 * migration supabase/migrations/0006_published_sites.sql uses the same size
 * numbers: keep both in step.
 *
 * No secrets here: this file may be imported by the browser for messages.
 */

/** Live sites one user may have, by plan. No plan (or an expired one): none. */
export const SITES_PER_PLAN: Record<string, number> = { pro: 5, ultra: 20, enterprise: 20 };

/** Live sites in total. The free Cloudflare account has 100 Workers; the test Worker uses one. */
export const GLOBAL_LIVE_SITES_CAP = 90;

/** Per site. */
export const MAX_SITE_BYTES = 10 * 1024 * 1024;
export const MAX_SITE_FILES = 500;
export const MAX_FILE_BYTES = 25 * 1024 * 1024;

/** Publish and update actions per user per hour (a try that reached Cloudflare counts, even if it failed). */
export const MAX_PUBLISHES_PER_HOUR = 10;

export const MAX_PATH_LENGTH = 200;
export const MAX_TITLE_LENGTH = 80;
export const DEFAULT_TITLE = 'My site';

/** The only file types a site may contain, with the Content-Type each is served with. */
export const ALLOWED_FILE_TYPES: Readonly<Record<string, string>> = {
  html: 'text/html; charset=utf-8',
  css: 'text/css; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  mjs: 'text/javascript; charset=utf-8',
  json: 'application/json; charset=utf-8',
  txt: 'text/plain; charset=utf-8',
  svg: 'image/svg+xml',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  ico: 'image/x-icon',
  woff: 'font/woff',
  woff2: 'font/woff2',
};

/** A site's slug: 8 to 10 lowercase letters and digits. Its Worker is `s-<slug>`. */
export const SLUG_PATTERN = /^[a-z0-9]{8,10}$/;

export function workerName(slug: string): string {
  return `s-${slug}`;
}

/** The live link, for example https://s-ab12cd34.crp831035.workers.dev */
export function siteLink(slug: string, subdomain: string): string {
  return `https://${workerName(slug)}.${subdomain}.workers.dev`;
}

/** The lowercase extension of a path ("css" for "styles/site.css"), or "" without one. */
export function fileExtension(path: string): string {
  const name = path.slice(path.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');

  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

/** Letters, digits and . _ - ~ in each part; parts separated by single "/". */
const SAFE_SEGMENT = /^[A-Za-z0-9_~-][A-Za-z0-9._~-]*$/;

/**
 * Why a file path may not be published, or undefined when it is fine.
 * Relative only (no leading "/"), no "..", no empty parts, no hidden files,
 * no backslashes or odd characters, at most MAX_PATH_LENGTH characters.
 */
export function pathProblem(path: unknown): 'bad_path' | 'bad_file_type' | undefined {
  if (typeof path !== 'string' || path.length === 0 || path.length > MAX_PATH_LENGTH) {
    return 'bad_path';
  }

  const segments = path.split('/');

  if (
    segments.some((segment) => segment === '' || segment === '.' || segment === '..' || !SAFE_SEGMENT.test(segment))
  ) {
    return 'bad_path';
  }

  return fileExtension(path) in ALLOWED_FILE_TYPES ? undefined : 'bad_file_type';
}

/** A plain one-line title: no control characters or angle brackets, at most 80 characters. */
export function sanitizeTitle(title: unknown): string {
  if (typeof title !== 'string') {
    return DEFAULT_TITLE;
  }

  const clean = title
    .replace(/[\u0000-\u001f\u007f-\u009f<>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_TITLE_LENGTH)
    .trim();

  return clean || DEFAULT_TITLE;
}

/** After a plan ends, its published sites stay live this many days, then they are unpublished (Task 10G). */
export const PLAN_GRACE_DAYS = 14;

/** The most sites one cleanup run unpublishes; the rest wait for the next run. */
export const CLEANUP_BATCH = 20;

/** `removed_reason` of a site unpublished because its owner's plan ended. */
export const REMOVED_PLAN_ENDED = 'plan_ended';

/** The day a site of a plan that ended at `planUntil` goes offline (planUntil + 14 days), or undefined. */
export function offlineDate(planUntil: string | null | undefined): Date | undefined {
  const until = planUntil ? Date.parse(planUntil) : NaN;

  return Number.isNaN(until) ? undefined : new Date(until + PLAN_GRACE_DAYS * 24 * 60 * 60 * 1000);
}

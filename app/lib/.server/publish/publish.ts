import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { CloudflareError, deleteSiteWorker, deploySite, type SiteFile, type SitesConfig } from './cloudflare';
import { sanitizeProviderMessage } from '~/lib/.server/api/provider-errors';
import { readBodyText } from '~/lib/.server/api/read-body';
import { getBearerToken } from '~/lib/.server/credits';
import {
  ALLOWED_FILE_TYPES,
  GLOBAL_LIVE_SITES_CAP,
  MAX_FILE_BYTES,
  MAX_PUBLISHES_PER_HOUR,
  MAX_SITE_BYTES,
  MAX_SITE_FILES,
  REMOVED_PLAN_ENDED,
  offlineDate,
  SITES_PER_PLAN,
  SLUG_PATTERN,
  fileExtension,
  pathProblem,
  sanitizeTitle,
  siteLink,
  workerName,
} from '~/lib/publish/limits';
import { createScopedLogger } from '~/utils/logger';

/**
 * Publish (server only), design B of docs/publish-plan-b.md: each published
 * site is one Cloudflare Worker `s-<slug>` with static files only, in the
 * separate "sites" Cloudflare account.
 *
 *   POST   /api/publish  publish a new site, or update one of your own (slug)
 *   DELETE /api/publish  remove one of your own sites
 *   GET    /api/publish  list your own sites
 *
 * Secrets (CF_SITES_API_TOKEN, CF_SITES_ACCOUNT_ID, CF_SITES_SUBDOMAIN,
 * SUPABASE_SECRET_KEY) come only from the Worker's runtime env, are never sent
 * to the browser and are never logged. Request bodies are never logged.
 */

const logger = createScopedLogger('publish');

/** 10 MB of files is about 13.4 MB as base64, plus JSON and paths. */
const MAX_BODY_BYTES = 15 * 1024 * 1024;
const MAX_SMALL_BODY_BYTES = 16 * 1024;

const SLUG_ATTEMPTS = 5;
const PROJECT_ID = /^[A-Za-z0-9_-]{1,100}$/;
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

export interface PublishDeps {
  /** The Worker env (context.cloudflare.env). */
  env: unknown;
  fetch?: typeof fetch;
  createSupabase?: typeof createClient;
  now?: () => Date;
  randomSlug?: () => string;
}

/* ---------------------------------------------------------------- responses */

export type PublishErrorCode =
  | 'publish_unavailable'
  | 'login_required'
  | 'plan_required'
  | 'site_limit'
  | 'global_limit'
  | 'rate_limited'
  | 'bad_request'
  | 'empty_site'
  | 'no_index'
  | 'too_many_files'
  | 'too_large'
  | 'file_too_large'
  | 'bad_path'
  | 'bad_file_type'
  | 'site_not_found'
  | 'publish_blocked'
  | 'deploy_failed'
  | 'remove_failed'
  | 'server_error';

const ERRORS: Record<PublishErrorCode, { status: number; message: string }> = {
  publish_unavailable: { status: 503, message: 'Publishing is not set up on this server yet.' },
  login_required: { status: 401, message: 'Please log in to publish.' },
  plan_required: { status: 403, message: 'Publishing needs an active Pro or Ultra plan.' },
  site_limit: { status: 403, message: 'You have reached the number of sites your plan allows.' },
  global_limit: { status: 503, message: 'Publishing is full right now. Please try again later.' },
  rate_limited: {
    status: 429,
    message: `You can publish ${MAX_PUBLISHES_PER_HOUR} times per hour. Please wait a bit.`,
  },
  bad_request: { status: 400, message: 'The publish request is not valid.' },
  empty_site: { status: 400, message: 'There are no files to publish.' },
  no_index: { status: 400, message: 'The site needs an index.html file.' },
  too_many_files: { status: 413, message: `A site can have at most ${MAX_SITE_FILES} files.` },
  too_large: { status: 413, message: 'A site can be at most 10 MB.' },
  file_too_large: { status: 413, message: 'A file can be at most 25 MB.' },
  bad_path: { status: 400, message: 'A file name is not allowed.' },
  bad_file_type: { status: 400, message: 'This file type cannot be published.' },
  site_not_found: { status: 404, message: 'This site was not found.' },
  publish_blocked: {
    status: 403,
    message: 'This account can no longer publish sites. If you think this is a mistake, contact support.',
  },
  deploy_failed: { status: 502, message: 'Could not publish the site. Please try again.' },
  remove_failed: { status: 502, message: 'Could not remove the site. Please try again.' },
  server_error: { status: 500, message: 'Something went wrong. Please try again.' },
};

export function publishError(code: PublishErrorCode, extra: Record<string, unknown> = {}): Response {
  const { status, message } = ERRORS[code];
  return Response.json({ error: true, code, message, statusCode: status, ...extra }, { status });
}

/* ---------------------------------------------------------------- configuration */

type SecretName = 'CF_SITES_API_TOKEN' | 'CF_SITES_ACCOUNT_ID' | 'CF_SITES_SUBDOMAIN' | 'SUPABASE_SECRET_KEY';

const SECRET_NAMES: SecretName[] = [
  'CF_SITES_API_TOKEN',
  'CF_SITES_ACCOUNT_ID',
  'CF_SITES_SUBDOMAIN',
  'SUPABASE_SECRET_KEY',
];

/** A runtime variable: the Worker env first, then process.env (local dev). Never import.meta.env. */
function readRuntime(name: SecretName, env: unknown): string | undefined {
  const fromEnv = typeof env === 'object' && env ? (env as Record<string, unknown>)[name] : undefined;
  const value = fromEnv ?? (typeof process === 'undefined' ? undefined : process.env[name]);

  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function readSupabaseUrl(env: unknown): string | undefined {
  const fromEnv = typeof env === 'object' && env ? (env as Record<string, unknown>).VITE_SUPABASE_URL : undefined;

  const value =
    import.meta.env.VITE_SUPABASE_URL ||
    fromEnv ||
    (typeof process === 'undefined' ? undefined : process.env.VITE_SUPABASE_URL);

  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

export interface PublishConfig {
  sites: SitesConfig;
  subdomain: string;
  supabaseUrl: string;
  secretKey: string;
}

/** The configuration, or undefined (the names of missing values are logged, never the values). */
export function readConfig(env: unknown): PublishConfig | undefined {
  const values = Object.fromEntries(SECRET_NAMES.map((name) => [name, readRuntime(name, env)])) as Record<
    SecretName,
    string | undefined
  >;

  const supabaseUrl = readSupabaseUrl(env);
  const missing = [...SECRET_NAMES.filter((name) => !values[name]), ...(supabaseUrl ? [] : ['VITE_SUPABASE_URL'])];

  // only "crp831035"-style names: a value with ".workers.dev" or a dot is a mistake
  const subdomain = values.CF_SITES_SUBDOMAIN;

  if (subdomain && !/^[a-z0-9-]{1,63}$/i.test(subdomain)) {
    missing.push('CF_SITES_SUBDOMAIN (only the name, without .workers.dev)');
  }

  if (missing.length) {
    logger.warn(`Publishing is off: missing ${missing.join(', ')}`);
    return undefined;
  }

  return {
    sites: { accountId: values.CF_SITES_ACCOUNT_ID!, apiToken: values.CF_SITES_API_TOKEN! },
    subdomain: subdomain!.toLowerCase(),
    supabaseUrl: supabaseUrl!,
    secretKey: values.SUPABASE_SECRET_KEY!,
  };
}

export function adminClient(deps: PublishDeps, config: PublishConfig): SupabaseClient {
  return (deps.createSupabase ?? createClient)(config.supabaseUrl, config.secretKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}

/** The signed-in user (Supabase access token in the Authorization header), checked with Supabase Auth. */
export async function requireUser(
  request: Request,
  admin: SupabaseClient,
): Promise<{ id: string; email?: string } | undefined> {
  const token = getBearerToken(request);

  if (!token) {
    return undefined;
  }

  try {
    const { data, error } = await admin.auth.getUser(token);
    return error || !data.user ? undefined : { id: data.user.id, email: data.user.email ?? undefined };
  } catch {
    return undefined;
  }
}

/* ---------------------------------------------------------------- the request body */

interface PublishBody {
  title: string;
  projectId: string | null;
  slug?: string;
  files: SiteFile[];
}

type Parsed = { ok: true; body: PublishBody } | { ok: false; code: PublishErrorCode; path?: string };

/** The real size of base64 data, from its length (no loop over the bytes). */
function base64Bytes(base64: string): number {
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
  return (base64.length / 4) * 3 - padding;
}

/** Checks the whole body: paths, types, sizes (counted from the data, never from the client). */
export function parsePublishBody(value: unknown): Parsed {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { ok: false, code: 'bad_request' };
  }

  const raw = value as Record<string, unknown>;

  if (raw.slug !== undefined && raw.slug !== null && (typeof raw.slug !== 'string' || !SLUG_PATTERN.test(raw.slug))) {
    return { ok: false, code: 'bad_request' };
  }

  const projectId = raw.projectId ?? raw.project_id ?? null;

  if (projectId !== null && (typeof projectId !== 'string' || !PROJECT_ID.test(projectId))) {
    return { ok: false, code: 'bad_request' };
  }

  if (!Array.isArray(raw.files)) {
    return { ok: false, code: 'bad_request' };
  }

  if (raw.files.length === 0) {
    return { ok: false, code: 'empty_site' };
  }

  if (raw.files.length > MAX_SITE_FILES) {
    return { ok: false, code: 'too_many_files' };
  }

  const files: SiteFile[] = [];
  const seen = new Set<string>();

  let total = 0;

  for (const entry of raw.files as unknown[]) {
    const file = entry && typeof entry === 'object' ? (entry as Record<string, unknown>) : {};
    const { path, contentBase64 } = file;
    const problem = pathProblem(path);

    if (problem) {
      return { ok: false, code: problem, path: typeof path === 'string' ? path.slice(0, 100) : undefined };
    }

    const filePath = path as string;

    if (seen.has(filePath.toLowerCase())) {
      return { ok: false, code: 'bad_path', path: filePath };
    }

    seen.add(filePath.toLowerCase());

    if (typeof contentBase64 !== 'string' || contentBase64.length % 4 !== 0 || !BASE64.test(contentBase64)) {
      return { ok: false, code: 'bad_request', path: filePath };
    }

    const bytes = base64Bytes(contentBase64);

    if (bytes > MAX_FILE_BYTES) {
      return { ok: false, code: 'file_too_large', path: filePath };
    }

    total += bytes;

    if (total > MAX_SITE_BYTES) {
      return { ok: false, code: 'too_large' };
    }

    const extension = fileExtension(filePath);
    files.push({ path: filePath, base64: contentBase64, bytes, extension, contentType: ALLOWED_FILE_TYPES[extension] });
  }

  if (total === 0) {
    return { ok: false, code: 'empty_site' };
  }

  if (!files.some((file) => file.path === 'index.html')) {
    return { ok: false, code: 'no_index' };
  }

  return {
    ok: true,
    body: {
      title: sanitizeTitle(raw.title),
      projectId: projectId as string | null,
      slug: (raw.slug as string | undefined) ?? undefined,
      files,
    },
  };
}

async function readJson(request: Request, maxBytes: number): Promise<{ value?: unknown; tooLarge?: boolean }> {
  try {
    return { value: JSON.parse(await readBodyText(request, { maxBytes, timeoutMs: 60_000 })) as unknown };
  } catch (error) {
    return { tooLarge: error instanceof Error && error.name === 'PayloadTooLargeError' };
  }
}

/* ---------------------------------------------------------------- helpers */

const SLUG_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';

/** 8 to 10 random lowercase letters and digits (native crypto). */
export function randomSlug(): string {
  const random = crypto.getRandomValues(new Uint8Array(11));
  const length = 8 + (random[0] % 3);

  return Array.from(random.subarray(1, 1 + length), (value) => SLUG_ALPHABET[value % SLUG_ALPHABET.length]).join('');
}

/** True when an admin has blocked this user from publishing (publish_blocks, 0008). */
export async function isBlocked(admin: SupabaseClient, userId: string): Promise<boolean> {
  const { data, error } = await admin.from('publish_blocks').select('user_id').eq('user_id', userId).maybeSingle();

  if (error) {
    throw databaseError(error);
  }

  return Boolean(data);
}

export interface Profile {
  plan: string | null;
  plan_until: string | null;
}

/** The user's plan row (profiles.plan, profiles.plan_until), as payments set it. */
export async function readProfile(admin: SupabaseClient, userId: string): Promise<Profile | null> {
  const { data, error } = await admin.from('profiles').select('plan, plan_until').eq('id', userId).maybeSingle();

  if (error) {
    throw databaseError(error);
  }

  return data as Profile | null;
}

/** The plan from a profile row while it is active (plan_until in the future), else undefined. */
export function planIfActive(profile: Profile | null, now: Date): string | undefined {
  const until = profile?.plan_until ? Date.parse(profile.plan_until) : NaN;

  return profile?.plan && profile.plan in SITES_PER_PLAN && until > now.getTime() ? profile.plan : undefined;
}

/** The user's active plan, or undefined when there is none (or it has ended). */
async function activePlan(admin: SupabaseClient, userId: string, now: Date): Promise<string | undefined> {
  const profile = await readProfile(admin, userId);
  const until = profile?.plan_until ? Date.parse(profile.plan_until) : NaN;

  return profile?.plan && profile.plan in SITES_PER_PLAN && until > now.getTime() ? profile.plan : undefined;
}

async function countRows(query: PromiseLike<{ count: number | null; error: unknown }>): Promise<number> {
  const { count, error } = await query;

  if (error) {
    throw databaseError(error);
  }

  return count ?? 0;
}

export interface SiteRow {
  slug: string;
  title: string;
  status: 'live' | 'removed';
  file_count: number;
  total_bytes: number;
  project_id: string | null;
  created_at: string;
  updated_at: string;
  removed_at: string | null;
  removed_reason?: string | null;
}

export const SITE_COLUMNS =
  'slug, title, status, file_count, total_bytes, project_id, created_at, updated_at, removed_at, removed_reason';

export function siteView(row: SiteRow, subdomain: string) {
  return {
    slug: row.slug,
    title: row.title,
    link: siteLink(row.slug, subdomain),
    status: row.status,
    fileCount: row.file_count,
    totalBytes: row.total_bytes,
    projectId: row.project_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    removedAt: row.removed_at,
    removedReason: row.removed_reason ?? null,
  };
}

function logFailure(action: string, error: unknown) {
  if (error instanceof CloudflareError) {
    logger.error(`${action}: ${error.message}`);
  } else {
    logger.error(`${action} failed: ${error instanceof Error ? error.name : 'unknown error'}`);
  }
}

/* ---------------------------------------------------------------- failures with a step name */

/** Where a request failed. Sent back (and logged) so the cause can be told apart; never a secret. */
export type FailStep =
  | 'load_settings'
  | 'connect_database'
  | 'check_login'
  | 'read_plan'
  | 'check_rate_limit'
  | 'read_body'
  | 'log_attempt'
  | 'read_site'
  | 'count_sites'
  | 'pick_slug'
  | 'deploy'
  | 'save_site'
  | 'remove_site'
  | 'list_sites'
  | 'check_block'
  | 'check_admin'
  | 'save_report'
  | 'admin_action';

export type FailAction = 'publish' | 'unpublish' | 'list' | 'report' | 'admin';

export interface StepTracker {
  step: FailStep;
}

/** A Supabase (PostgREST) error as an Error with its code and message, for the log line. */
/** A database error: Supabase's short code (for example "42501") and message, cut and cleaned. */
class DatabaseError extends Error {
  constructor(
    readonly dbCode: string | undefined,
    message: string,
  ) {
    super(message);
    this.name = 'DatabaseError';
  }
}

const DB_CODE = /^[A-Z0-9]{2,10}$/;

/** A Supabase (PostgREST) error as a DatabaseError with its safe code and message. */
export function databaseError(error: unknown): DatabaseError {
  const record = (error && typeof error === 'object' ? error : {}) as { code?: unknown; message?: unknown };
  const code = typeof record.code === 'string' && DB_CODE.test(record.code) ? record.code : undefined;

  return new DatabaseError(code, typeof record.message === 'string' ? record.message : 'database request failed');
}

/**
 * An unexpected failure: ONE JSON log line (event, action, step, error name,
 * db code, and a message cut to 120 characters with keys, tokens and links
 * removed; never headers or the request body), and a 500 JSON answer with the
 * same step, db code and short message.
 */
export function stepFailure(action: FailAction, step: FailStep, error: unknown): Response {
  const name = error instanceof Error ? error.name : typeof error;
  const raw = error instanceof Error ? error.message : String(error);
  const message = sanitizeProviderMessage(raw, 120);
  const db = error instanceof DatabaseError ? error.dbCode : undefined;

  console.error(JSON.stringify({ event: 'publish_failed', action, step, name, ...(db ? { db } : {}), message }));

  return Response.json(
    {
      error: 'server_error',
      code: 'server_error',
      step,
      ...(db ? { db } : {}),
      ...(error instanceof DatabaseError ? { detail: message } : {}),
      message: ERRORS.server_error.message,
      statusCode: 500,
    },
    { status: 500 },
  );
}

/**
 * A failed Cloudflare call: the same ONE JSON log line, and the plain
 * deploy_failed / remove_failed answer with the Cloudflare step and its HTTP
 * status and error codes (for example step "cloudflare_deploy", cf "403:10000").
 */
export function cloudflareFailure(
  action: 'publish' | 'unpublish' | 'admin',
  code: 'deploy_failed' | 'remove_failed',
  error: unknown,
): Response {
  const step = error instanceof CloudflareError ? `cloudflare_${error.step}` : 'cloudflare';

  const cf =
    error instanceof CloudflareError
      ? `${error.status}${error.codes.length ? `:${error.codes.slice(0, 3).join(',')}` : ''}`
      : undefined;

  const name = error instanceof Error ? error.name : typeof error;
  const message = sanitizeProviderMessage(error instanceof Error ? error.message : String(error), 120);

  console.error(JSON.stringify({ event: 'publish_failed', action, step, name, ...(cf ? { cf } : {}), message }));

  return publishError(code, { step, ...(cf ? { cf } : {}) });
}

/** Runs a handler; anything it throws becomes stepFailure with the step it had reached. */
export async function withSteps(action: FailAction, run: (at: StepTracker) => Promise<Response>): Promise<Response> {
  const at: StepTracker = { step: 'load_settings' };

  try {
    return await run(at);
  } catch (error) {
    return stepFailure(action, at.step, error);
  }
}

/* ---------------------------------------------------------------- POST /api/publish */

export function publishSite(request: Request, deps: PublishDeps): Promise<Response> {
  return withSteps('publish', (at) => publishSteps(request, deps, at));
}

async function publishSteps(request: Request, deps: PublishDeps, at: StepTracker): Promise<Response> {
  const config = readConfig(deps.env);

  if (!config) {
    return publishError('publish_unavailable', { step: 'load_settings' });
  }

  at.step = 'connect_database';

  const admin = adminClient(deps, config);

  at.step = 'check_login';

  const user = await requireUser(request, admin);

  if (!user) {
    return publishError('login_required');
  }

  const now = deps.now?.() ?? new Date();
  const fetchFn = deps.fetch ?? fetch;

  {
    // an admin can take publishing away from an account (Task 10F)
    at.step = 'check_block';

    if (await isBlocked(admin, user.id)) {
      return publishError('publish_blocked');
    }

    at.step = 'read_plan';

    const plan = await activePlan(admin, user.id, now);

    if (!plan) {
      return publishError('plan_required');
    }

    // rate limit before reading the big body: failed tries count too
    at.step = 'check_rate_limit';

    const hourAgo = new Date(now.getTime() - 60 * 60 * 1000).toISOString();

    const recent = await countRows(
      admin
        .from('publish_events')
        .select('id', { count: 'exact', head: true })
        .eq('user_id', user.id)
        .in('action', ['publish', 'update'])
        .gte('created_at', hourAgo),
    );

    if (recent >= MAX_PUBLISHES_PER_HOUR) {
      // the oldest try in the window: one hour after it, a try is free again
      const { data: oldest } = await admin
        .from('publish_events')
        .select('created_at')
        .eq('user_id', user.id)
        .in('action', ['publish', 'update'])
        .gte('created_at', hourAgo)
        .order('created_at', { ascending: true })
        .limit(1)
        .maybeSingle();

      const oldestAt = Date.parse((oldest as { created_at?: string } | null)?.created_at ?? '');
      const retryAt = new Date((Number.isNaN(oldestAt) ? now.getTime() : oldestAt) + 60 * 60 * 1000);

      return publishError('rate_limited', { retryAt: retryAt.toISOString() });
    }

    at.step = 'read_body';

    const { value, tooLarge } = await readJson(request, MAX_BODY_BYTES);

    if (tooLarge) {
      return publishError('too_large');
    }

    const parsed = parsePublishBody(value);

    if (!parsed.ok) {
      return publishError(parsed.code, parsed.path ? { path: parsed.path } : {});
    }

    const { body } = parsed;
    const action = body.slug ? 'update' : 'publish';

    at.step = 'log_attempt';

    const { error: eventError } = await admin.from('publish_events').insert({ user_id: user.id, action });

    if (eventError) {
      throw databaseError(eventError);
    }

    /* ------------------------------------------ update one of the user's own live sites */

    if (body.slug) {
      at.step = 'read_site';

      const { data: existing, error } = await admin
        .from('published_sites')
        .select(SITE_COLUMNS)
        .eq('slug', body.slug)
        .eq('user_id', user.id)
        .eq('status', 'live')
        .maybeSingle();

      if (error) {
        throw databaseError(error);
      }

      if (!existing) {
        return publishError('site_not_found');
      }

      try {
        // the old version stays live if this fails, so nothing is deleted
        await deploySite(config.sites, workerName(body.slug), body.files, fetchFn);
      } catch (deployError) {
        return cloudflareFailure('publish', 'deploy_failed', deployError);
      }

      at.step = 'save_site';

      const { data: row, error: updateError } = await admin
        .from('published_sites')
        .update({
          title: body.title,
          project_id: body.projectId ?? (existing as SiteRow).project_id,
          file_count: body.files.length,
          total_bytes: body.files.reduce((sum, file) => sum + file.bytes, 0),
          updated_at: now.toISOString(),
        })
        .eq('slug', body.slug)
        .eq('user_id', user.id)
        .select(SITE_COLUMNS)
        .single();

      if (updateError || !row) {
        throw databaseError(updateError ?? { message: 'no row returned' });
      }

      return Response.json({ ok: true, updated: true, site: siteView(row as SiteRow, config.subdomain) });
    }

    /* ------------------------------------------ a new site */

    at.step = 'count_sites';

    const own = await countRows(
      admin
        .from('published_sites')
        .select('id', { count: 'exact', head: true })
        .eq('user_id', user.id)
        .eq('status', 'live'),
    );

    const allowed = SITES_PER_PLAN[plan] ?? 0;

    if (own >= allowed) {
      return publishError('site_limit', { used: own, limit: allowed });
    }

    const live = await countRows(
      admin.from('published_sites').select('id', { count: 'exact', head: true }).eq('status', 'live'),
    );

    if (live >= GLOBAL_LIVE_SITES_CAP) {
      return publishError('global_limit');
    }

    at.step = 'pick_slug';

    /*
     * A site of this project that was unpublished because the plan ended keeps
     * its slug (its row stays, so nobody else can take it): publishing again
     * brings back the same link (Task 10G).
     */
    let revived: SiteRow | undefined;

    if (body.projectId) {
      const { data: previous, error: previousError } = await admin
        .from('published_sites')
        .select(SITE_COLUMNS)
        .eq('user_id', user.id)
        .eq('project_id', body.projectId)
        .eq('status', 'removed')
        .eq('removed_reason', REMOVED_PLAN_ENDED)
        .order('removed_at', { ascending: false })
        .limit(1)
        .maybeSingle();

      if (previousError) {
        throw databaseError(previousError);
      }

      revived = (previous as SiteRow | null) ?? undefined;
    }

    let slug: string | undefined = revived?.slug;

    for (let attempt = 0; attempt < SLUG_ATTEMPTS && !slug; attempt++) {
      const candidate = (deps.randomSlug ?? randomSlug)();

      const taken = await countRows(
        admin.from('published_sites').select('id', { count: 'exact', head: true }).eq('slug', candidate),
      );

      if (!taken && SLUG_PATTERN.test(candidate)) {
        slug = candidate;
      }
    }

    if (!slug) {
      throw new Error('no free slug');
    }

    let scriptMayExist = false;

    const cleanUp = async () => {
      if (!scriptMayExist) {
        return;
      }

      try {
        await deleteSiteWorker(config.sites, workerName(slug), fetchFn);
      } catch (cleanupError) {
        // the Worker stays: it must be deleted by hand (docs/publish-server.md)
        logFailure(`cleanup of ${workerName(slug)}`, cleanupError);
      }
    };

    try {
      await deploySite(config.sites, workerName(slug), body.files, fetchFn, () => {
        scriptMayExist = true;
      });
    } catch (deployError) {
      await cleanUp();

      return cloudflareFailure('publish', 'deploy_failed', deployError);
    }

    at.step = 'save_site';

    const fields = {
      title: body.title,
      status: 'live',
      file_count: body.files.length,
      total_bytes: body.files.reduce((sum, file) => sum + file.bytes, 0),
      updated_at: now.toISOString(),
    };

    const { data: row, error: insertError } = revived
      ? await admin
          .from('published_sites')
          .update({ ...fields, removed_at: null, removed_reason: null })
          .eq('slug', slug)
          .eq('user_id', user.id)
          .select(SITE_COLUMNS)
          .single()
      : await admin
          .from('published_sites')
          .insert({ ...fields, user_id: user.id, slug, project_id: body.projectId, created_at: now.toISOString() })
          .select(SITE_COLUMNS)
          .single();

    if (insertError || !row) {
      await cleanUp();
      throw databaseError(insertError ?? { message: 'no row returned' });
    }

    return Response.json({
      ok: true,
      updated: false,
      ...(revived ? { revived: true } : {}),
      site: siteView(row as SiteRow, config.subdomain),
    });
  }
}

/* ---------------------------------------------------------------- DELETE /api/publish */

export function unpublishSite(request: Request, deps: PublishDeps): Promise<Response> {
  return withSteps('unpublish', (at) => unpublishSteps(request, deps, at));
}

async function unpublishSteps(request: Request, deps: PublishDeps, at: StepTracker): Promise<Response> {
  const config = readConfig(deps.env);

  if (!config) {
    return publishError('publish_unavailable', { step: 'load_settings' });
  }

  at.step = 'connect_database';

  const admin = adminClient(deps, config);

  at.step = 'check_login';

  const user = await requireUser(request, admin);

  if (!user) {
    return publishError('login_required');
  }

  at.step = 'read_body';

  const { value } = await readJson(request, MAX_SMALL_BODY_BYTES);
  const slug = value && typeof value === 'object' ? (value as Record<string, unknown>).slug : undefined;

  if (typeof slug !== 'string' || !SLUG_PATTERN.test(slug)) {
    return publishError('bad_request');
  }

  const now = deps.now?.() ?? new Date();

  {
    // owner only: another user's site looks exactly like a missing one
    at.step = 'read_site';

    const { data: existing, error } = await admin
      .from('published_sites')
      .select(SITE_COLUMNS)
      .eq('slug', slug)
      .eq('user_id', user.id)
      .eq('status', 'live')
      .maybeSingle();

    if (error) {
      throw databaseError(error);
    }

    if (!existing) {
      return publishError('site_not_found');
    }

    try {
      await deleteSiteWorker(config.sites, workerName(slug), deps.fetch ?? fetch);
    } catch (deleteError) {
      return cloudflareFailure('unpublish', 'remove_failed', deleteError);
    }

    at.step = 'remove_site';

    const { data: row, error: updateError } = await admin
      .from('published_sites')
      .update({
        status: 'removed',
        removed_at: now.toISOString(),
        removed_reason: 'owner',
        updated_at: now.toISOString(),
      })
      .eq('slug', slug)
      .eq('user_id', user.id)
      .select(SITE_COLUMNS)
      .single();

    if (updateError || !row) {
      throw databaseError(updateError ?? { message: 'no row returned' });
    }

    return Response.json({ ok: true, site: siteView(row as SiteRow, config.subdomain) });
  }
}

/* ---------------------------------------------------------------- GET /api/publish */

export function listSites(request: Request, deps: PublishDeps): Promise<Response> {
  return withSteps('list', (at) => listSteps(request, deps, at));
}

async function listSteps(request: Request, deps: PublishDeps, at: StepTracker): Promise<Response> {
  const config = readConfig(deps.env);

  if (!config) {
    return publishError('publish_unavailable', { step: 'load_settings' });
  }

  at.step = 'connect_database';

  const admin = adminClient(deps, config);

  at.step = 'check_login';

  const user = await requireUser(request, admin);

  if (!user) {
    return publishError('login_required');
  }

  {
    at.step = 'list_sites';

    const { data, error } = await admin
      .from('published_sites')
      .select(SITE_COLUMNS)
      .eq('user_id', user.id)
      .order('created_at', { ascending: false })
      .limit(100);

    if (error) {
      throw databaseError(error);
    }

    at.step = 'read_plan';

    const now = deps.now?.() ?? new Date();
    const profile = await readProfile(admin, user.id);
    const plan = planIfActive(profile, now);
    const sites = ((data ?? []) as SiteRow[]).map((row) => siteView(row, config.subdomain));

    // a plan that ended: live sites go offline 14 days after its end (Task 10G)
    const offline = !plan ? offlineDate(profile?.plan_until) : undefined;

    return Response.json({
      ok: true,
      sites,
      used: sites.filter((site) => site.status === 'live').length,
      limit: plan ? (SITES_PER_PLAN[plan] ?? 0) : 0,
      planEnded: offline ? { endedAt: profile!.plan_until, offlineOn: offline.toISOString() } : null,
    });
  }
}

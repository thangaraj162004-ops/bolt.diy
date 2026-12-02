import type { SupabaseClient } from '@supabase/supabase-js';
import { runCleanup } from './cleanup';
import { deleteSiteWorker } from './cloudflare';
import {
  SITE_COLUMNS,
  adminClient,
  cloudflareFailure,
  databaseError,
  readConfig,
  requireUser,
  siteView,
  withSteps,
  type PublishDeps,
  type SiteRow,
  type StepTracker,
} from './publish';
import { readBodyText } from '~/lib/.server/api/read-body';
import { SLUG_PATTERN, workerName } from '~/lib/publish/limits';
import {
  MAX_REPORT_DETAILS,
  MAX_REPORTS_PER_HOUR,
  REPORT_REASONS,
  isReplyEmail,
  slugFromSiteLink,
} from '~/lib/publish/safety';

/**
 * Safety tools for published sites (Task 10F), server only.
 *
 *   POST /api/report        anyone (no sign-in) reports a published site
 *   GET  /api/admin/sites   admins: open reports, all sites, blocked users
 *   POST /api/admin/sites   admins: unpublish a site, block or unblock a user, close a report
 *
 * Admins are the emails in the ADMIN_EMAILS Worker secret (comma separated). It
 * is checked here, on the server, for every admin request. Secrets are never
 * sent to the browser or logged; request bodies are never logged.
 */

const MAX_REPORT_BODY_BYTES = 8 * 1024;
const MAX_ADMIN_BODY_BYTES = 4 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface SafetyDeps extends PublishDeps {
  /** The visitor's IP address (trusted, from Cloudflare), for the report limit. Never stored as is. */
  clientIp?: string;
}

type SafetyCode =
  | 'publish_unavailable'
  | 'bad_request'
  | 'report_bad_site'
  | 'report_bad_reason'
  | 'report_too_long'
  | 'report_bad_email'
  | 'report_rate_limited'
  | 'login_required'
  | 'admin_only'
  | 'site_not_found';

const ERRORS: Record<SafetyCode, { status: number; message: string }> = {
  publish_unavailable: { status: 503, message: 'Reporting is not set up on this server yet.' },
  bad_request: { status: 400, message: 'The request is not valid.' },
  report_bad_site: {
    status: 400,
    message: 'Please paste the link of a published site (it starts with https://s-).',
  },
  report_bad_reason: { status: 400, message: 'Please choose a reason.' },
  report_too_long: { status: 400, message: `Details can be at most ${MAX_REPORT_DETAILS} characters.` },
  report_bad_email: { status: 400, message: 'The reply email does not look right. Fix it or leave it empty.' },
  report_rate_limited: {
    status: 429,
    message: 'You have sent several reports. Please try again in an hour.',
  },
  login_required: { status: 401, message: 'Please sign in first.' },
  admin_only: { status: 403, message: 'This page is only for admins.' },
  site_not_found: { status: 404, message: 'This site or report was not found.' },
};

function safetyError(code: SafetyCode, extra: Record<string, unknown> = {}): Response {
  const { status, message } = ERRORS[code];
  return Response.json({ error: true, code, message, statusCode: status, ...extra }, { status });
}

async function readJson(request: Request, maxBytes: number): Promise<Record<string, unknown> | undefined> {
  try {
    const value = JSON.parse(await readBodyText(request, { maxBytes })) as unknown;
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/** A short one-way key for an IP address (SHA-256, native crypto): the address itself is never stored. */
async function visitorKey(ip: string | undefined): Promise<string | undefined> {
  if (!ip) {
    return undefined;
  }

  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`ca-report:${ip}`));

  return Array.from(new Uint8Array(digest, 0, 16), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/* ---------------------------------------------------------------- POST /api/report */

export function submitReport(request: Request, deps: SafetyDeps): Promise<Response> {
  return withSteps('report', (at) => reportSteps(request, deps, at));
}

async function reportSteps(request: Request, deps: SafetyDeps, at: StepTracker): Promise<Response> {
  const config = readConfig(deps.env);

  if (!config) {
    return safetyError('publish_unavailable', { step: 'load_settings' });
  }

  at.step = 'read_body';

  const body = await readJson(request, MAX_REPORT_BODY_BYTES);

  if (!body) {
    return safetyError('bad_request');
  }

  const slug = slugFromSiteLink(body.site);

  if (!slug) {
    return safetyError('report_bad_site');
  }

  const reason = body.reason;

  if (typeof reason !== 'string' || !REPORT_REASONS.some((item) => item.id === reason)) {
    return safetyError('report_bad_reason');
  }

  const details = typeof body.details === 'string' ? body.details.replace(/\u0000/g, '').trim() : '';

  if (details.length > MAX_REPORT_DETAILS) {
    return safetyError('report_too_long');
  }

  const email = typeof body.email === 'string' ? body.email.trim() : '';

  if (!isReplyEmail(email)) {
    return safetyError('report_bad_email');
  }

  at.step = 'connect_database';

  const admin = adminClient(deps, config);
  const key = await visitorKey(deps.clientIp);
  const now = deps.now?.() ?? new Date();

  // at most 5 reports per visitor per hour
  if (key) {
    at.step = 'check_rate_limit';

    const { count, error } = await admin
      .from('abuse_reports')
      .select('id', { count: 'exact', head: true })
      .eq('reporter_key', key)
      .gte('created_at', new Date(now.getTime() - 60 * 60 * 1000).toISOString());

    if (error) {
      throw databaseError(error);
    }

    if ((count ?? 0) >= MAX_REPORTS_PER_HOUR) {
      return safetyError('report_rate_limited');
    }
  }

  at.step = 'save_report';

  const { error } = await admin.from('abuse_reports').insert({
    site_slug: slug,
    reason,
    details,
    reporter_email: email || null,
    reporter_key: key ?? null,
    status: 'open',
    created_at: now.toISOString(),
  });

  if (error) {
    throw databaseError(error);
  }

  return Response.json({ ok: true });
}

/* ---------------------------------------------------------------- admins */

/** The admin emails from the ADMIN_EMAILS Worker secret (comma separated), lower case. */
export function adminEmails(env: unknown): string[] {
  const fromEnv = typeof env === 'object' && env ? (env as Record<string, unknown>).ADMIN_EMAILS : undefined;
  const value = fromEnv ?? (typeof process === 'undefined' ? undefined : process.env.ADMIN_EMAILS);

  return typeof value === 'string'
    ? value
        .split(',')
        .map((email) => email.trim().toLowerCase())
        .filter(Boolean)
    : [];
}

/** The signed-in admin, or the error answer (401 not signed in, 403 not an admin). */
export async function requireAdmin(
  request: Request,
  deps: SafetyDeps,
  at: StepTracker,
): Promise<
  | { ok: true; adminId: string; db: SupabaseClient; subdomain: string; deps: SafetyDeps }
  | { ok: false; response: Response }
> {
  const config = readConfig(deps.env);

  if (!config) {
    return { ok: false, response: safetyError('publish_unavailable', { step: 'load_settings' }) };
  }

  at.step = 'connect_database';

  const db = adminClient(deps, config);

  at.step = 'check_admin';

  const user = await requireUser(request, db);

  if (!user) {
    return { ok: false, response: safetyError('login_required') };
  }

  const admins = adminEmails(deps.env);

  // checked on the server for every admin request; no ADMIN_EMAILS means nobody is an admin
  if (!user.email || !admins.includes(user.email.toLowerCase())) {
    return { ok: false, response: safetyError('admin_only') };
  }

  return { ok: true, adminId: user.id, db, subdomain: config.subdomain, deps };
}

/* ---------------------------------------------------------------- GET /api/admin/sites */

export function adminList(request: Request, deps: SafetyDeps): Promise<Response> {
  return withSteps('admin', async (at) => {
    const auth = await requireAdmin(request, deps, at);

    if (!auth.ok) {
      return auth.response;
    }

    at.step = 'list_sites';

    const [reports, sites, blocks] = await Promise.all([
      auth.db
        .from('abuse_reports')
        .select('id, site_slug, reason, details, reporter_email, status, created_at')
        .eq('status', 'open')
        .order('created_at', { ascending: false })
        .limit(100),
      auth.db
        .from('published_sites')
        .select(`user_id, ${SITE_COLUMNS}`)
        .order('created_at', { ascending: false })
        .limit(300),
      auth.db.from('publish_blocks').select('user_id, reason, created_at').limit(500),
    ]);

    for (const result of [reports, sites, blocks]) {
      if (result.error) {
        throw databaseError(result.error);
      }
    }

    return Response.json({
      ok: true,
      reports: reports.data ?? [],
      sites: ((sites.data ?? []) as Array<SiteRow & { user_id: string }>).map((row) => ({
        ...siteView(row, auth.subdomain),
        userId: row.user_id,
      })),
      blockedUserIds: ((blocks.data ?? []) as Array<{ user_id: string }>).map((row) => row.user_id),
    });
  });
}

/* ---------------------------------------------------------------- POST /api/admin/sites */

async function logAdminAction(db: SupabaseClient, action: string, userId: string, adminId: string) {
  const { error } = await db.from('publish_events').insert({ user_id: userId, action, admin_id: adminId });

  if (error) {
    throw databaseError(error);
  }
}

export function adminAction(request: Request, deps: SafetyDeps): Promise<Response> {
  return withSteps('admin', async (at) => {
    const auth = await requireAdmin(request, deps, at);

    if (!auth.ok) {
      return auth.response;
    }

    at.step = 'read_body';

    const body = await readJson(request, MAX_ADMIN_BODY_BYTES);
    const action = body?.action;
    const now = (deps.now?.() ?? new Date()).toISOString();

    at.step = 'admin_action';

    if (action === 'unpublish') {
      const slug = body?.slug;

      if (typeof slug !== 'string' || !SLUG_PATTERN.test(slug)) {
        return safetyError('bad_request');
      }

      const { data: site, error } = await auth.db
        .from('published_sites')
        .select('user_id, slug, status')
        .eq('slug', slug)
        .eq('status', 'live')
        .maybeSingle();

      if (error) {
        throw databaseError(error);
      }

      if (!site) {
        return safetyError('site_not_found');
      }

      // the same Cloudflare call as the owner's Unpublish
      try {
        await deleteSiteWorker(readConfig(deps.env)!.sites, workerName(slug), deps.fetch ?? fetch);
      } catch (deleteError) {
        return cloudflareFailure('admin', 'remove_failed', deleteError);
      }

      const { error: updateError } = await auth.db
        .from('published_sites')
        .update({ status: 'removed', removed_at: now, removed_reason: 'admin', updated_at: now })
        .eq('slug', slug);

      if (updateError) {
        throw databaseError(updateError);
      }

      await logAdminAction(auth.db, 'admin_unpublish', (site as { user_id: string }).user_id, auth.adminId);

      return Response.json({ ok: true });
    }

    if (action === 'block' || action === 'unblock') {
      const userId = body?.userId;

      if (typeof userId !== 'string' || !UUID.test(userId)) {
        return safetyError('bad_request');
      }

      const { error } =
        action === 'block'
          ? await auth.db
              .from('publish_blocks')
              .upsert({ user_id: userId, reason: 'admin', blocked_by: auth.adminId, created_at: now })
          : await auth.db.from('publish_blocks').delete().eq('user_id', userId);

      if (error) {
        throw databaseError(error);
      }

      await logAdminAction(auth.db, action === 'block' ? 'admin_block' : 'admin_unblock', userId, auth.adminId);

      return Response.json({ ok: true });
    }

    if (action === 'close') {
      const reportId = body?.reportId;

      if (typeof reportId !== 'string' || !UUID.test(reportId)) {
        return safetyError('bad_request');
      }

      const { data, error } = await auth.db
        .from('abuse_reports')
        .update({ status: 'closed', closed_at: now })
        .eq('id', reportId)
        .select('id');

      if (error) {
        throw databaseError(error);
      }

      if (!data || (Array.isArray(data) && data.length === 0)) {
        return safetyError('site_not_found');
      }

      await logAdminAction(auth.db, 'admin_close_report', auth.adminId, auth.adminId);

      return Response.json({ ok: true });
    }

    return safetyError('bad_request');
  });
}

/* ---------------------------------------------------------------- POST /api/admin/cleanup */

/** Admins: "Run cleanup now" (the same cleanup as the daily cron, Task 10G). */
export function adminCleanup(request: Request, deps: SafetyDeps): Promise<Response> {
  return withSteps('admin', async (at) => {
    const auth = await requireAdmin(request, deps, at);

    if (!auth.ok) {
      return auth.response;
    }

    at.step = 'admin_action';

    const result = await runCleanup({ ...deps, adminId: auth.adminId, trigger: 'admin' });

    return Response.json(result);
  });
}

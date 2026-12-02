import { CloudflareError, deleteSiteWorker } from './cloudflare';
import { adminClient, databaseError, planIfActive, readConfig, type Profile, type PublishDeps } from './publish';
import { sanitizeProviderMessage } from '~/lib/.server/api/provider-errors';
import { CLEANUP_BATCH, REMOVED_PLAN_ENDED, offlineDate, workerName } from '~/lib/publish/limits';

/**
 * Task 10G: sites of a plan that ended go offline 14 days after the plan's end
 * (profiles.plan_until, set by payments; "active" means plan_until is in the
 * future, the same rule as publishing). Each run unpublishes at most 20 such
 * sites with the same Cloudflare call as Unpublish, marks them removed
 * ("plan_ended") and logs each one in publish_events. One failure does not
 * stop the rest. The project and its files are not touched.
 *
 * Runs once a day from the Worker's cron trigger (workers/app.ts) and from the
 * admin button "Run cleanup now" (POST /api/admin/cleanup).
 */

/** How many live sites one run looks at to find the ones to remove. */
const LIVE_SITES_SCAN = 1000;

export interface CleanupResult {
  ok: boolean;

  /** Live sites looked at. */
  checked: number;
  removed: string[];
  failed: Array<{ slug: string; step: string; cf?: string; db?: string }>;

  /** Sites past their date that wait for the next run (more than 20). */
  waiting: number;
  reason?: 'not_configured';
}

export async function runCleanup(
  deps: PublishDeps & { adminId?: string; trigger: 'cron' | 'admin' },
): Promise<CleanupResult> {
  const config = readConfig(deps.env);

  if (!config) {
    return { ok: false, checked: 0, removed: [], failed: [], waiting: 0, reason: 'not_configured' };
  }

  const db = adminClient(deps, config);
  const now = deps.now?.() ?? new Date();
  const fetchFn = deps.fetch ?? fetch;

  const { data: live, error } = await db
    .from('published_sites')
    .select('slug, user_id')
    .eq('status', 'live')
    .limit(LIVE_SITES_SCAN);

  if (error) {
    throw databaseError(error);
  }

  const sites = (live ?? []) as Array<{ slug: string; user_id: string }>;
  const userIds = [...new Set(sites.map((site) => site.user_id))];

  let profiles: Array<Profile & { id: string }> = [];

  if (userIds.length) {
    const result = await db.from('profiles').select('id, plan, plan_until').in('id', userIds);

    if (result.error) {
      throw databaseError(result.error);
    }

    profiles = (result.data ?? []) as Array<Profile & { id: string }>;
  }

  // only owners whose plan ended more than 14 days ago; no profile or no end date: never removed
  const expired = new Set(
    profiles
      .filter((profile) => {
        const offline = offlineDate(profile.plan_until);
        return !planIfActive(profile, now) && offline !== undefined && offline.getTime() <= now.getTime();
      })
      .map((profile) => profile.id),
  );

  const due = sites.filter((site) => expired.has(site.user_id));
  const batch = due.slice(0, CLEANUP_BATCH);

  const result: CleanupResult = {
    ok: true,
    checked: sites.length,
    removed: [],
    failed: [],
    waiting: due.length - batch.length,
  };

  for (const site of batch) {
    let step = 'cloudflare_delete';

    try {
      await deleteSiteWorker(config.sites, workerName(site.slug), fetchFn);

      step = 'save_site';

      // only a site that is still live (a second run never changes it again)
      const { error: updateError } = await db
        .from('published_sites')
        .update({
          status: 'removed',
          removed_at: now.toISOString(),
          removed_reason: REMOVED_PLAN_ENDED,
          updated_at: now.toISOString(),
        })
        .eq('slug', site.slug)
        .eq('status', 'live');

      if (updateError) {
        throw databaseError(updateError);
      }

      step = 'log_attempt';

      const { error: logError } = await db.from('publish_events').insert({
        user_id: site.user_id,
        action: 'cleanup_plan_ended',
        admin_id: deps.adminId ?? null,
      });

      if (logError) {
        throw databaseError(logError);
      }

      result.removed.push(site.slug);
    } catch (failure) {
      const cf =
        failure instanceof CloudflareError
          ? `${failure.status}${failure.codes.length ? `:${failure.codes.slice(0, 3).join(',')}` : ''}`
          : undefined;

      const dbCode = (failure as { dbCode?: string } | null)?.dbCode;

      result.failed.push({ slug: site.slug, step, ...(cf ? { cf } : {}), ...(dbCode ? { db: dbCode } : {}) });

      console.error(
        JSON.stringify({
          event: 'publish_cleanup_failed',
          slug: site.slug,
          step,
          ...(cf ? { cf } : {}),
          ...(dbCode ? { db: dbCode } : {}),
          message: sanitizeProviderMessage(failure instanceof Error ? failure.message : String(failure), 120),
        }),
      );
    }
  }

  console.log(
    JSON.stringify({
      event: 'publish_cleanup',
      trigger: deps.trigger,
      checked: result.checked,
      removed: result.removed.length,
      failed: result.failed.length,
      waiting: result.waiting,
    }),
  );

  return result;
}

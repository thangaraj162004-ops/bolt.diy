import { PublishError, forgetSite, publishFiles, rememberSite, type PublishedSite } from './client';
import { collectSiteFiles, runBuild, type BuildRuntime } from './collect';
import { MAX_SITE_BYTES, MAX_SITE_FILES } from './limits';

export type PublishStep = 'building' | 'uploading';

export interface PublishOutcome {
  site: PublishedSite;
  updated: boolean;

  /** Files left out because their type cannot be published. */
  skipped: string[];
}

/**
 * Publish (or update) the open project: build it in the browser preview, read
 * the built files, check the size, upload them, and remember the site with the
 * project. Errors are PublishErrors; their `details` carry `siteBytes` and
 * `fileCount` so the message can say the size.
 */
export async function publishProject(options: {
  runtime: BuildRuntime;
  title: string;
  projectId?: string;

  /** Every id of the project, to remember the site under (defaults to projectId). */
  projectIds?: string[];
  slug?: string;
  onStep: (step: PublishStep) => void;
  fetchFn?: typeof fetch;
}): Promise<PublishOutcome> {
  const { runtime, title, projectId, projectIds, slug, onStep, fetchFn } = options;

  onStep('building');
  await runBuild(runtime);

  const collected = await collectSiteFiles(runtime);
  const sizes = { siteBytes: collected.totalBytes, fileCount: collected.files.length };

  if (collected.files.length === 0) {
    throw new PublishError('empty_site', 'There are no files to publish.', sizes);
  }

  if (!collected.files.some((file) => file.path === 'index.html')) {
    throw new PublishError('no_index', 'The site needs an index.html file.', sizes);
  }

  // checked here first, so a big site is not uploaded only to be refused
  if (collected.totalBytes > MAX_SITE_BYTES) {
    throw new PublishError('too_large', 'The site is too big.', sizes);
  }

  if (collected.files.length > MAX_SITE_FILES) {
    throw new PublishError('too_many_files', 'The site has too many files.', sizes);
  }

  onStep('uploading');

  try {
    const result = await publishFiles({ title, projectId, slug, files: collected.files }, fetchFn);

    const rememberAs = projectIds?.length ? projectIds : projectId ? [projectId] : [];

    if (rememberAs.length) {
      rememberSite(rememberAs, result.site.slug);
    }

    return { ...result, skipped: collected.skipped };
  } catch (error) {
    if (error instanceof PublishError) {
      if (error.code === 'site_not_found' && slug) {
        forgetSite(slug);
      }

      throw new PublishError(error.code, error.message, { ...error.details, ...sizes });
    }

    throw error;
  }
}

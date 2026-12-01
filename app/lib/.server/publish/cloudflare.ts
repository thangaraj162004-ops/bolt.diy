/**
 * The Cloudflare side of Publish (server only): every Cloudflare API call is in
 * this one file.
 *
 * Checked against the official docs on 2026-12-01:
 *   - Direct Uploads: https://developers.cloudflare.com/workers/static-assets/direct-upload/
 *   - API: Create Worker Assets Upload Session, Upload Worker Assets, Update
 *     (PUT) Worker script, Update Worker Script Subdomain, Delete Worker
 *     (developers.cloudflare.com/api/resources/workers/...)
 *   - SPA routing: https://developers.cloudflare.com/workers/static-assets/routing/single-page-application/
 *
 * Steps (all with the sites account's API token, Workers Scripts: Edit):
 *   1. POST /accounts/{id}/workers/scripts/{name}/assets-upload-session
 *      body { manifest: { "/path": { hash, size } } } -> { jwt, buckets }.
 *      hash = first 32 hex characters of SHA-256 of (base64 content + extension),
 *      as in Cloudflare's own example.
 *   2. For each bucket: POST /accounts/{id}/workers/assets/upload?base64=true,
 *      multipart/form-data, Authorization: Bearer <upload jwt>; the last one
 *      returns the completion jwt. No buckets: the session jwt is the completion jwt.
 *   3. PUT /accounts/{id}/workers/scripts/{name}, multipart: a "metadata" JSON
 *      part (main_module, compatibility_date, assets { jwt, config }) and one
 *      module. The API needs at least one module, so every site gets the same
 *      tiny fixed module (404 for a missing file); there is never user server code.
 *   4. POST /accounts/{id}/workers/scripts/{name}/subdomain { enabled: true }.
 *   Delete: DELETE /accounts/{id}/workers/scripts/{name}.
 *
 * NOT confirmed by the docs (from Wrangler's behaviour): the multipart part
 * for each file is named by its hash (field name and file name). The docs only
 * say the body is form data, base64 encoded, with each part's Content-Type kept.
 *
 * The token and the upload jwts are never logged or returned.
 */

const API = 'https://api.cloudflare.com/client/v4';

/** At or after 2025-04-01, navigation requests are served index.html without running the module. */
const COMPATIBILITY_DATE = '2025-09-01';

const MODULE_NAME = 'site.mjs';

/** The only code a published site ever runs: our own fixed 404 for a missing non-page file. */
export const SITE_MODULE = `export default {
  async fetch() {
    return new Response("Not found", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
  },
};
`;

/** The "_headers" file of every site. */
export const SITE_HEADERS = `/*
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin
`;

/**
 * The free plan allows 50 outgoing requests per incoming request; publishing
 * also needs about 10 for Supabase and 3 for the other Cloudflare steps.
 */
export const MAX_UPLOAD_BATCHES = 30;

export interface SitesConfig {
  accountId: string;
  apiToken: string;
}

export interface SiteFile {
  /** Relative path, for example "assets/logo.png". */
  path: string;
  base64: string;
  bytes: number;
  extension: string;
  contentType: string;
}

export type CloudflareStep = 'session' | 'upload' | 'deploy' | 'subdomain' | 'delete';

/** A failed Cloudflare call: the step and HTTP status only (never the token or the body). */
export class CloudflareError extends Error {
  constructor(
    readonly step: CloudflareStep,
    readonly status: number,
    readonly codes: number[] = [],
  ) {
    super(`Cloudflare ${step} failed (HTTP ${status}${codes.length ? `, codes ${codes.join(',')}` : ''})`);
    this.name = 'CloudflareError';
  }
}

/** Cloudflare's manifest hash: SHA-256 (native crypto) of base64 content + extension, first 32 hex characters. */
export async function assetHash(base64: string, extension: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(base64 + extension));
  const bytes = new Uint8Array(digest, 0, 16);

  // 16 bytes only (32 hex characters)
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function call<T>(
  fetchFn: typeof fetch,
  step: CloudflareStep,
  url: string,
  init: RequestInit,
): Promise<T | undefined> {
  const response = await fetchFn(url, init);

  let json: { success?: boolean; result?: T; errors?: Array<{ code?: number }> } | undefined;

  try {
    json = (await response.json()) as typeof json;
  } catch {
    json = undefined;
  }

  if (!response.ok || json?.success === false) {
    const codes = (json?.errors ?? [])
      .map((error) => error.code)
      .filter((code): code is number => typeof code === 'number');
    throw new CloudflareError(step, response.status, codes);
  }

  return json?.result;
}

const scriptUrl = (config: SitesConfig, name: string) =>
  `${API}/accounts/${encodeURIComponent(config.accountId)}/workers/scripts/${encodeURIComponent(name)}`;

const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

/**
 * Uploads a site's files and deploys (or updates) its Worker with the workers.dev
 * link turned on. `onScriptCreated` is called once the Worker may exist, so the
 * caller can delete it after a later failure.
 */
export async function deploySite(
  config: SitesConfig,
  name: string,
  files: SiteFile[],
  fetchFn: typeof fetch = fetch,
  onScriptCreated: () => void = () => undefined,
): Promise<void> {
  const hashes = await Promise.all(files.map((file) => assetHash(file.base64, file.extension)));
  const byHash = new Map<string, SiteFile>();
  const manifest: Record<string, { hash: string; size: number }> = {};

  files.forEach((file, index) => {
    manifest[`/${file.path}`] = { hash: hashes[index], size: file.bytes };
    byHash.set(hashes[index], file);
  });

  // 1. upload session
  const session = await call<{ jwt?: string; buckets?: string[][] }>(
    fetchFn,
    'session',
    `${scriptUrl(config, name)}/assets-upload-session`,
    {
      method: 'POST',
      headers: { ...bearer(config.apiToken), 'Content-Type': 'application/json' },
      body: JSON.stringify({ manifest }),
    },
  );

  if (!session?.jwt) {
    throw new CloudflareError('session', 200);
  }

  const buckets = session.buckets ?? [];

  if (buckets.length > MAX_UPLOAD_BATCHES) {
    throw new CloudflareError('upload', 413);
  }

  // 2. upload the files Cloudflare does not have yet
  let completion = buckets.length === 0 ? session.jwt : undefined;

  for (const bucket of buckets) {
    const form = new FormData();

    for (const hash of bucket) {
      const file = byHash.get(hash);

      if (!file) {
        throw new CloudflareError('upload', 400);
      }

      form.append(hash, new File([file.base64], hash, { type: file.contentType }));
    }

    const uploaded = await call<{ jwt?: string }>(
      fetchFn,
      'upload',
      `${API}/accounts/${encodeURIComponent(config.accountId)}/workers/assets/upload?base64=true`,
      { method: 'POST', headers: bearer(session.jwt), body: form },
    );

    completion = uploaded?.jwt ?? completion;
  }

  if (!completion) {
    throw new CloudflareError('upload', 200);
  }

  // 3. deploy the Worker: static assets plus the fixed 404 module, no bindings
  const metadata = {
    main_module: MODULE_NAME,
    compatibility_date: COMPATIBILITY_DATE,
    assets: {
      jwt: completion,
      config: {
        html_handling: 'auto-trailing-slash',
        not_found_handling: 'single-page-application',
        _headers: SITE_HEADERS,
      },
    },
  };

  const script = new FormData();

  // a plain form field, as in Cloudflare's own curl example (-F "metadata={...}")
  script.append('metadata', JSON.stringify(metadata));
  script.append(MODULE_NAME, new File([SITE_MODULE], MODULE_NAME, { type: 'application/javascript+module' }));

  try {
    await call(fetchFn, 'deploy', scriptUrl(config, name), {
      method: 'PUT',
      headers: bearer(config.apiToken),
      body: script,
    });
  } finally {
    // even a failed PUT may have created the script: the caller cleans up either way
    onScriptCreated();
  }

  // 4. the workers.dev link
  await call(fetchFn, 'subdomain', `${scriptUrl(config, name)}/subdomain`, {
    method: 'POST',
    headers: { ...bearer(config.apiToken), 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled: true, previews_enabled: false }),
  });
}

/** Deletes a site's Worker. A Worker that is already gone (404) counts as deleted. */
export async function deleteSiteWorker(
  config: SitesConfig,
  name: string,
  fetchFn: typeof fetch = fetch,
): Promise<void> {
  try {
    await call(fetchFn, 'delete', scriptUrl(config, name), { method: 'DELETE', headers: bearer(config.apiToken) });
  } catch (error) {
    if (error instanceof CloudflareError && error.status === 404) {
      return;
    }

    throw error;
  }
}

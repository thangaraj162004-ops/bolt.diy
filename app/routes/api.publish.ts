import type { ActionFunctionArgs, LoaderFunctionArgs } from 'react-router';
import { listSites, publishSite, unpublishSite } from '~/lib/.server/publish/publish';
import { withSecurity } from '~/lib/security';

/**
 * POST /api/publish    publish a new site or update one of your own
 * DELETE /api/publish  remove one of your own sites
 * GET /api/publish     list your own sites
 * (see app/lib/.server/publish/publish.ts and docs/publish-server.md)
 */
export const action = withSecurity(
  async ({ request, context }: ActionFunctionArgs) => {
    const deps = { env: context.cloudflare?.env };

    return request.method === 'DELETE' ? unpublishSite(request, deps) : publishSite(request, deps);
  },
  { allowedMethods: ['POST', 'DELETE'] },
);

export const loader = withSecurity(
  async ({ request, context }: LoaderFunctionArgs) => listSites(request, { env: context.cloudflare?.env }),
  { allowedMethods: ['GET'] },
);

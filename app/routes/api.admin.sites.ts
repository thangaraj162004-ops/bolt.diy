import type { ActionFunctionArgs, LoaderFunctionArgs } from 'react-router';
import { adminAction, adminList } from '~/lib/.server/publish/safety';
import { withSecurity } from '~/lib/security';

/**
 * GET  /api/admin/sites  open reports, all published sites, blocked users
 * POST /api/admin/sites  unpublish a site, block or unblock a user, close a report
 * Admins only: checked on the server for every request (ADMIN_EMAILS secret).
 */
export const loader = withSecurity(
  async ({ request, context }: LoaderFunctionArgs) => adminList(request, { env: context.cloudflare?.env }),
  { allowedMethods: ['GET'] },
);

export const action = withSecurity(
  async ({ request, context }: ActionFunctionArgs) => adminAction(request, { env: context.cloudflare?.env }),
  { allowedMethods: ['POST'] },
);

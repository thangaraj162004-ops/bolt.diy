import type { ActionFunctionArgs } from 'react-router';
import { adminCleanup } from '~/lib/.server/publish/safety';
import { withSecurity } from '~/lib/security';

/** POST /api/admin/cleanup: admins run the plan-ended cleanup now (it also runs daily by cron). */
export const action = withSecurity(
  async ({ request, context }: ActionFunctionArgs) => adminCleanup(request, { env: context.cloudflare?.env }),
  { allowedMethods: ['POST'] },
);

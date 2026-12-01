import type { ActionFunctionArgs } from 'react-router';
import { submitReport } from '~/lib/.server/publish/safety';
import { getTrustedClientIP, withSecurity } from '~/lib/security';

/** POST /api/report: anyone reports a published site (see app/lib/.server/publish/safety.ts). */
export const action = withSecurity(
  async ({ request, context }: ActionFunctionArgs) =>
    submitReport(request, { env: context.cloudflare?.env, clientIp: getTrustedClientIP(request, context) }),
  { allowedMethods: ['POST'] },
);

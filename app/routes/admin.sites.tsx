import type { MetaFunction } from 'react-router';
import { ClientOnly } from 'remix-utils/client-only';
import { AdminSitesPage } from '~/components/safety/AdminSitesPage';
import { pageTitle } from '~/lib/brand';

/** /admin/sites: admins only; the server checks every request (ADMIN_EMAILS). */
export const meta: MetaFunction = () => [
  { title: pageTitle('Published sites (admin)') },
  { name: 'robots', content: 'noindex' },
];

export default function AdminSitesRoute() {
  return <ClientOnly>{() => <AdminSitesPage />}</ClientOnly>;
}

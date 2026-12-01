import type { MetaFunction } from 'react-router';
import { TermsSitesPage } from '~/components/safety/TermsSitesPage';
import { pageTitle } from '~/lib/brand';

/** /terms-sites: the (draft) terms for published sites. */
export const meta: MetaFunction = () => [{ title: pageTitle('Terms for published sites') }];

export default function TermsSitesRoute() {
  return <TermsSitesPage />;
}

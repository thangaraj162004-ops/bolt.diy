import type { MetaFunction } from 'react-router';
import { TermsPage } from '~/components/legal/LegalPages';
import { pageTitle } from '~/lib/brand';

/** /terms: public legal page (Task 13A, a draft for review with a lawyer). */
export const meta: MetaFunction = () => [{ title: pageTitle('Terms of Service') }];

export default function Route() {
  return <TermsPage />;
}

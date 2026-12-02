import type { MetaFunction } from 'react-router';
import { PrivacyPage } from '~/components/legal/LegalPages';
import { pageTitle } from '~/lib/brand';

/** /privacy: public legal page (Task 13A, a draft for review with a lawyer). */
export const meta: MetaFunction = () => [{ title: pageTitle('Privacy Policy') }];

export default function Route() {
  return <PrivacyPage />;
}

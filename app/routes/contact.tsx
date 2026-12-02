import type { MetaFunction } from 'react-router';
import { ContactPage } from '~/components/legal/LegalPages';
import { pageTitle } from '~/lib/brand';

/** /contact: public legal page (Task 13A, a draft for review with a lawyer). */
export const meta: MetaFunction = () => [{ title: pageTitle('Contact us') }];

export default function Route() {
  return <ContactPage />;
}

import type { MetaFunction } from 'react-router';
import { RefundPolicyPage } from '~/components/legal/LegalPages';
import { pageTitle } from '~/lib/brand';

/** /refund-policy: public legal page (Task 13A, a draft for review with a lawyer). */
export const meta: MetaFunction = () => [{ title: pageTitle('Refund and Cancellation Policy') }];

export default function Route() {
  return <RefundPolicyPage />;
}

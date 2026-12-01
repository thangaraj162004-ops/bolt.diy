import { useSearchParams, type MetaFunction } from 'react-router';
import { ReportPage } from '~/components/safety/ReportPage';
import { pageTitle } from '~/lib/brand';

/** /report: anyone can report a published site (?site= prefills the link). */
export const meta: MetaFunction = () => [{ title: pageTitle('Report a published site') }];

export default function ReportRoute() {
  const [params] = useSearchParams();

  return <ReportPage initialSite={(params.get('site') ?? '').slice(0, 300)} />;
}

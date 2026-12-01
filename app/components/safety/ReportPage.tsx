import { useState } from 'react';
import { PLAIN_LETTERS } from '~/components/publish/PublishDialog';
import { PRODUCT_NAME } from '~/lib/brand';
import {
  MAX_REPORT_DETAILS,
  MAX_REPORT_EMAIL,
  REPORT_REASONS,
  isReplyEmail,
  slugFromSiteLink,
  type ReportReason,
} from '~/lib/publish/safety';
import { classNames } from '~/utils/classNames';

export interface ReportPageProps {
  /** The site link from ?site= (prefilled). */
  initialSite?: string;
  fetchFn?: typeof fetch;
}

type Status = { kind: 'idle' } | { kind: 'sending' } | { kind: 'sent' } | { kind: 'error'; message: string };

const inputClass =
  'mt-1 w-full rounded-xl border border-ca-elements-borderColor bg-ca-elements-background-depth-2 px-3 text-base text-ca-elements-textPrimary focus:outline-none focus:ring-1 focus:ring-ca-elements-borderColorActive';

/** /report: anyone can report a published site. Phone first; every button is at least 44 px high. */
export function ReportPage({ initialSite = '', fetchFn = fetch }: ReportPageProps) {
  const [site, setSite] = useState(initialSite);
  const [reason, setReason] = useState<ReportReason | ''>('');
  const [details, setDetails] = useState('');
  const [email, setEmail] = useState('');
  const [status, setStatus] = useState<Status>({ kind: 'idle' });

  const send = async () => {
    // the same checks as the server, so most mistakes are explained at once
    if (!slugFromSiteLink(site)) {
      setStatus({ kind: 'error', message: 'Please paste the link of a published site (it starts with https://s-).' });
      return;
    }

    if (!reason) {
      setStatus({ kind: 'error', message: 'Please choose a reason.' });
      return;
    }

    if (!isReplyEmail(email.trim())) {
      setStatus({ kind: 'error', message: 'The reply email does not look right. Fix it or leave it empty.' });
      return;
    }

    setStatus({ kind: 'sending' });

    try {
      const response = await fetchFn('/api/report', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ site: site.trim(), reason, details: details.trim(), email: email.trim() }),
      });

      const json = (await response.json().catch(() => ({}))) as { message?: unknown };

      if (!response.ok) {
        setStatus({
          kind: 'error',
          message: typeof json.message === 'string' ? json.message : 'Something went wrong. Please try again.',
        });

        return;
      }

      setStatus({ kind: 'sent' });
    } catch {
      setStatus({ kind: 'error', message: 'Could not reach the server. Check your connection and try again.' });
    }
  };

  return (
    <main className="min-h-full w-full overflow-y-auto bg-ca-elements-background-depth-1 text-ca-elements-textPrimary">
      <article className="mx-auto max-w-xl px-4 py-6">
        <a href="/" className="text-sm text-ca-elements-textSecondary underline">
          Back to {PRODUCT_NAME}
        </a>
        <h1 className="mt-4 text-2xl font-semibold">Report a published site</h1>

        {status.kind === 'sent' ? (
          <div
            className="mt-4 rounded-xl border border-green-500/40 bg-green-500/10 p-4"
            role="status"
            data-testid="report-sent"
          >
            <p className="font-semibold">Thank you. Your report was sent.</p>
            <p className="mt-1 text-sm text-ca-elements-textSecondary">
              We will look at this site soon and remove it if it breaks the rules.
            </p>
          </div>
        ) : (
          <form
            className="mt-2"
            onSubmit={(event) => {
              event.preventDefault();
              void send();
            }}
          >
            <p className="text-sm text-ca-elements-textSecondary">
              Tell us about a site made with {PRODUCT_NAME} that is harmful. You do not need an account.
            </p>

            <label className="mt-4 block text-sm font-medium" htmlFor="report-site">
              Link of the site
            </label>
            <input
              id="report-site"
              type="url"
              inputMode="url"
              value={site}
              onChange={(event) => setSite(event.target.value)}
              placeholder="https://s-....workers.dev"
              style={PLAIN_LETTERS}
              className={`${inputClass} h-11`}
            />

            <fieldset className="mt-4">
              <legend className="text-sm font-medium">Reason</legend>
              <div className="mt-1 grid gap-2">
                {REPORT_REASONS.map((item) => (
                  <label
                    key={item.id}
                    className={classNames(
                      'flex min-h-11 cursor-pointer items-center gap-3 rounded-xl border px-3 text-base',
                      reason === item.id
                        ? 'border-accent-500 bg-ca-elements-item-backgroundAccent'
                        : 'border-ca-elements-borderColor',
                    )}
                  >
                    <input
                      type="radio"
                      name="reason"
                      value={item.id}
                      checked={reason === item.id}
                      onChange={() => setReason(item.id)}
                      className="h-5 w-5 shrink-0"
                    />
                    {item.label}
                  </label>
                ))}
              </div>
            </fieldset>

            <label className="mt-4 block text-sm font-medium" htmlFor="report-details">
              Details (optional)
            </label>
            <textarea
              id="report-details"
              value={details}
              maxLength={MAX_REPORT_DETAILS}
              rows={4}
              onChange={(event) => setDetails(event.target.value)}
              className={`${inputClass} py-2`}
            />
            <p className="text-right text-xs text-ca-elements-textTertiary">
              {details.length} / {MAX_REPORT_DETAILS}
            </p>

            <label className="mt-2 block text-sm font-medium" htmlFor="report-email">
              Your email, if you want a reply (optional)
            </label>
            <input
              id="report-email"
              type="email"
              inputMode="email"
              autoComplete="email"
              value={email}
              maxLength={MAX_REPORT_EMAIL}
              onChange={(event) => setEmail(event.target.value)}
              className={`${inputClass} h-11`}
            />

            {status.kind === 'error' && (
              <p
                role="alert"
                data-testid="report-error"
                className="mt-4 rounded-xl border border-red-500/40 bg-red-500/10 p-3 text-sm"
              >
                {status.message}
              </p>
            )}

            <button
              type="submit"
              data-testid="report-submit"
              disabled={status.kind === 'sending'}
              className="mt-4 flex min-h-11 w-full items-center justify-center rounded-xl bg-accent-700 px-4 text-base font-medium text-white hover:bg-accent-800 disabled:opacity-60"
            >
              {status.kind === 'sending' ? 'Sending...' : 'Send report'}
            </button>
          </form>
        )}

        <p className="mt-6 text-sm text-ca-elements-textSecondary">
          Read the{' '}
          <a href="/terms-sites" className="underline">
            Terms for published sites
          </a>
          .
        </p>
      </article>
    </main>
  );
}

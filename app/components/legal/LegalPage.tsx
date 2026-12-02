import type { ReactNode } from 'react';
import { PRODUCT_NAME } from '~/lib/brand';
import { LEGAL } from '~/lib/legal/config';

/** The links shown at the bottom of every legal page (and in the start page footer). */
export const LEGAL_LINKS = [
  { href: '/terms', label: 'Terms' },
  { href: '/privacy', label: 'Privacy' },
  { href: '/refund-policy', label: 'Refunds' },
  { href: '/contact', label: 'Contact' },
  { href: '/terms-sites', label: 'Terms for published sites' },
  { href: '/report', label: 'Report abuse' },
] as const;

/** A heading and its text, for the legal pages. */
export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mt-6">
      <h2 className="text-lg font-semibold">{title}</h2>
      <div className="mt-2 space-y-2">{children}</div>
    </section>
  );
}

/**
 * The shared layout of /terms, /privacy, /refund-policy and /contact (the same
 * style as /terms-sites): phone first, readable width, no sideways scroll.
 */
export function LegalPage({ title, children, testId }: { title: string; children: ReactNode; testId: string }) {
  return (
    <main
      className="min-h-full w-full overflow-y-auto overflow-x-hidden bg-ca-elements-background-depth-1 text-ca-elements-textPrimary"
      data-testid={testId}
    >
      <article className="mx-auto max-w-2xl break-words px-4 py-6 text-base leading-relaxed">
        <a href="/" className="inline-flex min-h-11 items-center text-sm text-ca-elements-textSecondary underline">
          Back to {PRODUCT_NAME}
        </a>

        <p className="text-xs text-ca-elements-textTertiary" data-testid="legal-draft">
          Draft, review with a lawyer before launch.
        </p>

        <h1 className="mt-2 text-2xl font-semibold">{title}</h1>
        <p className="mt-1 text-sm text-ca-elements-textSecondary">
          {LEGAL.businessName} · Effective {LEGAL.effectiveDate}
        </p>

        {children}

        <nav aria-label="Legal" className="mt-10 border-t border-ca-elements-borderColor pt-4">
          <ul className="flex flex-wrap gap-x-4 text-sm">
            {LEGAL_LINKS.map((link) => (
              <li key={link.href}>
                <a href={link.href} className="inline-flex min-h-11 items-center underline">
                  {link.label}
                </a>
              </li>
            ))}
          </ul>
        </nav>
      </article>
    </main>
  );
}

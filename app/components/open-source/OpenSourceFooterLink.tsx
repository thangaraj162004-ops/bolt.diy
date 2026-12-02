import { LEGAL_LINKS } from '~/components/legal/LegalPage';

/**
 * The start page footer: open source notices and the legal pages (terms,
 * privacy, refunds, contact, terms for published sites, report abuse).
 * Wraps on phones; each link is at least 44 px high.
 */
export function OpenSourceFooterLink() {
  return (
    <nav aria-label="Legal" className="pb-4 text-xs text-ca-elements-textTertiary">
      <ul className="flex flex-wrap justify-center gap-x-3 px-4">
        <li>
          <a
            href="/open-source"
            data-testid="open-source-footer-link"
            className="inline-flex min-h-11 items-center underline hover:text-ca-elements-textPrimary"
          >
            Open source notices
          </a>
        </li>
        {LEGAL_LINKS.map((link) => (
          <li key={link.href}>
            <a
              href={link.href}
              data-testid={`legal-footer-link${link.href.replace(/\//g, '-')}`}
              className="inline-flex min-h-11 items-center underline hover:text-ca-elements-textPrimary"
            >
              {link.label}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}

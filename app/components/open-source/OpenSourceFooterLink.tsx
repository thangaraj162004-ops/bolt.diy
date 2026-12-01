/** Small footer links (open source notices, terms for published sites, report abuse), shown on the start page. */
export function OpenSourceFooterLink() {
  return (
    <p className="pb-4 text-center text-xs text-ca-elements-textTertiary">
      <a
        href="/open-source"
        data-testid="open-source-footer-link"
        className="underline hover:text-ca-elements-textPrimary"
      >
        Open source notices
      </a>
      {' · '}
      <a
        href="/terms-sites"
        data-testid="terms-sites-footer-link"
        className="underline hover:text-ca-elements-textPrimary"
      >
        Terms for published sites
      </a>
      {' · '}
      <a href="/report" data-testid="report-abuse-footer-link" className="underline hover:text-ca-elements-textPrimary">
        Report abuse
      </a>
    </p>
  );
}

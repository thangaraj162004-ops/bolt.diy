import { PRODUCT_NAME } from '~/lib/brand';

/** /terms-sites: short plain-English terms for published sites. A DRAFT for the owner to review with a lawyer. */
export function TermsSitesPage() {
  return (
    <main className="min-h-full w-full overflow-y-auto bg-ca-elements-background-depth-1 text-ca-elements-textPrimary">
      <article className="mx-auto max-w-2xl px-4 py-6 text-base leading-relaxed">
        <a href="/" className="text-sm text-ca-elements-textSecondary underline">
          Back to {PRODUCT_NAME}
        </a>

        <p
          className="mt-4 rounded-xl border border-amber-500/50 bg-amber-500/10 p-3 text-sm font-medium"
          data-testid="terms-draft"
        >
          DRAFT: these terms are not final. They must be reviewed by the owner with a lawyer before launch.
        </p>

        <h1 className="mt-4 text-2xl font-semibold">Terms for published sites</h1>
        <p className="mt-2 text-ca-elements-textSecondary">
          When you publish a site with {PRODUCT_NAME}, you agree to these rules.
        </p>

        <h2 className="mt-6 text-lg font-semibold">Not allowed</h2>
        <ul className="mt-2 list-disc space-y-1 pl-5">
          <li>
            Phishing or scams: pages that pretend to be another company or trick people into giving passwords, money or
            personal details.
          </li>
          <li>Illegal content, or content that helps someone break the law.</li>
          <li>Adult or sexual content.</li>
          <li>Copyright theft: text, pictures, music, video or code that you do not have the right to use.</li>
          <li>Harmful code: viruses, malware, crypto miners, or code that attacks visitors or other services.</li>
          <li>Hate, harassment, threats or violence against people.</li>
        </ul>

        <h2 className="mt-6 text-lg font-semibold">What we can do</h2>
        <ul className="mt-2 list-disc space-y-1 pl-5">
          <li>We can remove any published site at any time, without notice.</li>
          <li>An account that breaks these rules can lose the right to publish sites.</li>
          <li>We can change these rules. The latest version is always on this page.</li>
        </ul>

        <h2 className="mt-6 text-lg font-semibold">You are responsible</h2>
        <p className="mt-2">
          You are responsible for what your published site shows and does. Published sites are on a public link that
          anyone can open.
        </p>

        <h2 className="mt-6 text-lg font-semibold">Report abuse</h2>
        <p className="mt-2">
          If you see a site made with {PRODUCT_NAME} that breaks these rules,{' '}
          <a href="/report" className="underline" data-testid="terms-report-link">
            report it here
          </a>
          .
        </p>
      </article>
    </main>
  );
}

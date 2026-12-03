import type { ReactElement } from 'react';
import { renderToString } from 'react-dom/server';
import { createRequestHandler, type EntryContext, type ServerBuild } from 'react-router';
import { describe, expect, it } from 'vitest';
import { ContactPage, PrivacyPage, RefundPolicyPage, TermsPage } from '~/components/legal/LegalPages';
import { LEGAL, legalPlaceholders } from '~/lib/legal/config';
import routes from '~/routes';

/**
 * Task 13A: /terms, /privacy, /refund-policy and /contact are in the real route
 * list (app/routes.ts) and answer 200 through React Router's real request
 * handler; their text states the owner's rules.
 */

const PAGES = ['/terms', '/privacy', '/refund-policy', '/contact'];
const routeModules = import.meta.glob('./*.{ts,tsx}');

async function handler() {
  const manifest: ServerBuild['routes'] = { root: { id: 'root', path: '', module: { default: () => null } as never } };

  for (const entry of routes as Array<{ file: string; path?: string }>) {
    if (entry.path && PAGES.includes(entry.path)) {
      const id = entry.file.replace(/\.tsx?$/, '');
      const module = await routeModules[`./${entry.file.replace(/^routes\//, '')}`]();
      manifest[id] = { id, parentId: 'root', path: entry.path.replace(/^\//, ''), module: module as never };
    }
  }

  return createRequestHandler(
    {
      entry: {
        module: {
          // the page renderer: answers with the status the router chose and the matched route
          default: (_request: Request, status: number, _headers: Headers, context: EntryContext) =>
            new Response(context.staticHandlerContext.matches.map((match) => match.route.id).join(','), { status }),
        },
      },
      routes: manifest,
      assets: { entry: { module: '/entry.js', imports: [] }, routes: {}, url: '/m.js', version: 't' } as never,
      publicPath: '/',
      assetsBuildDirectory: 'build/client',
      future: {} as never,
      ssr: true,
      isSpaMode: false,
      prerender: [],
      routeDiscovery: { mode: 'lazy', manifestPath: '/__manifest' },
    },
    'production',
  );
}

describe('legal pages through the real request handler (Task 13A)', () => {
  it.each(PAGES)('%s answers 200 with its own page', async (path) => {
    const response = await (await handler())(new Request(`https://codeapp.example${path}`));

    expect(response.status).toBe(200);
    expect(await response.text()).toBe(`root,routes${path}`);
  });

  it('an unknown page is a 404, so the 200s above mean something', async () => {
    const response = await (await handler())(new Request('https://codeapp.example/terms-of-nothing'));

    expect(response.status).toBe(404);
  });
});

describe('what the pages say (Task 13A)', () => {
  const html = (element: ReactElement) =>
    renderToString(element)
      .replace(/<!-- -->/g, '')
      .replace(/&#x27;/g, "'");

  it('every page is marked as a draft and shows the business details from the one config file', () => {
    for (const page of [
      <TermsPage key="t" />,
      <PrivacyPage key="p" />,
      <RefundPolicyPage key="r" />,
      <ContactPage key="c" />,
    ]) {
      const text = html(page);

      expect(text).toContain('Draft, review with a lawyer before launch.');
      expect(text).toContain(LEGAL.businessName);
      expect(text).toContain('href="/report"');
    }

    expect(html(<ContactPage />)).toContain(`href="mailto:${LEGAL.supportEmail}"`);
    expect(html(<ContactPage />)).toContain(LEGAL.postalAddress);
  });

  it('terms and refund policy: the plans in USD, no free plan, 1 credit per message, automatic refund on AI failure', () => {
    for (const text of [html(<TermsPage />), html(<RefundPolicyPage />)]) {
      expect(text).toContain('There is no free plan. Prices are in US dollars (USD).');
      expect(text).toContain('Pro: $25 for 350 credits');
      expect(text).toContain('Ultra: $60 for 900 credits');
      expect(text).toContain('Enterprise: custom credits and custom price');
      expect(text).toContain('Each chat message you send uses 1 credit');
    }

    expect(html(<TermsPage />)).toContain(
      'If the AI fails before it replies, the credit is given back to you automatically',
    );
    expect(html(<TermsPage />)).toContain('href="/terms-sites"');
  });

  it('refund policy: 7 days for unused credits by email, used credits not refundable, how long it takes, plan end and sites', () => {
    const text = html(<RefundPolicyPage />);

    expect(text).toContain('Unused credits can be refunded within 7 days of the purchase');
    expect(text).toContain('Credits that were already used are not refundable.');
    expect(text).toContain('It usually takes 5 to 7 working days to arrive.');
    expect(text).toContain('Your published sites stay online for 14 days after the plan ends, then they go offline.');
    expect(text).toContain('you keep your account and all your saved projects');
  });

  it('privacy: Supabase, Cloudflare, Razorpay (no card details), Google Gemini, deletion by email, sign-in cookies only', () => {
    const text = html(<PrivacyPage />);

    for (const words of [
      'Supabase',
      'Cloudflare',
      'Razorpay',
      'we never see or store your card details',
      'Google Gemini, and later other AI providers',
      'You can ask us to delete your account and your data by email',
      'We only use what is needed to keep you signed in.',
    ]) {
      expect(text).toContain(words);
    }
  });

  it('Task 13B: the business name, support email and effective date are filled in; only the address is left', () => {
    expect(LEGAL.businessName).toBe('CodeApp AI');
    expect(LEGAL.supportEmail).toBe('codeappai@gmail.com');
    expect(LEGAL.effectiveDate).toBe('3 December 2026');
    expect(legalPlaceholders()).toEqual(['postalAddress']);
    expect(html(<ContactPage />)).toContain('href="mailto:codeappai@gmail.com"');
    expect(html(<TermsPage />)).toContain('a service run by CodeApp AI');
  });

  it('the placeholder check lists what is left to fill in, and nothing when all is filled', () => {
    expect(legalPlaceholders({ businessName: 'YOUR_BUSINESS_NAME', supportEmail: 'help@example.com' })).toEqual([
      'businessName',
    ]);
    expect(
      legalPlaceholders({ businessName: 'Example Ltd', supportEmail: 'help@example.com', postalAddress: '1 Main St' }),
    ).toEqual([]);

    // a reminder, not a failure: replace these before going live (npm run check:legal fails while they are here)
    if (legalPlaceholders().length) {
      console.warn(`Legal pages still have placeholders: ${legalPlaceholders().join(', ')} (app/lib/legal/config.ts)`);
    }
  });
});

import { LegalPage, Section } from './LegalPage';
import { PRODUCT_NAME } from '~/lib/brand';
import { LEGAL, REFUND_PROCESSING_TIME, REFUND_WINDOW_DAYS } from '~/lib/legal/config';
import { PAYMENT_CURRENCY, PLAN_DAYS, PLANS } from '~/lib/payments/packs';
import { PLAN_GRACE_DAYS } from '~/lib/publish/limits';
import { CREDITS_PER_MESSAGE } from '~/lib/supabase/credits-config';

/*
 * Task 13A: public legal pages. Plain English, DRAFTS for the owner to review
 * with a lawyer. Prices and credits come from app/lib/payments/packs.ts, the
 * same file the payment server uses; business details from app/lib/legal/config.ts.
 */

const mailto = `mailto:${LEGAL.supportEmail}`;

function Email() {
  return (
    <a href={mailto} className="underline">
      {LEGAL.supportEmail}
    </a>
  );
}

function price(cents: number | null) {
  return cents === null ? 'custom price' : `$${(cents / 100).toFixed(cents % 100 ? 2 : 0)}`;
}

/** The plans, from packs.ts: "Pro: $25 for 350 credits", ... */
function PlanList() {
  return (
    <ul className="list-disc space-y-1 pl-5" data-testid="legal-plans">
      {PLANS.map((plan) => (
        <li key={plan.id}>
          {plan.credits === null
            ? `${plan.name}: custom credits and custom price. Contact us.`
            : `${plan.name}: ${price(plan.amountCents)} for ${plan.credits} credits, for ${PLAN_DAYS} days.`}
        </li>
      ))}
    </ul>
  );
}

/* ---------------------------------------------------------------- /terms */

export function TermsPage() {
  return (
    <LegalPage title="Terms of Service" testId="terms-page">
      <p className="mt-4">
        These terms apply when you use {PRODUCT_NAME}, a service run by {LEGAL.businessName}. By creating an account or
        using {PRODUCT_NAME}, you agree to them.
      </p>

      <Section title="The service">
        <p>
          {PRODUCT_NAME} lets you build websites and simple web apps by chatting with an AI. You can see a live preview,
          save your projects and publish sites to a public link.
        </p>
      </Section>

      <Section title="Plans and credits">
        <p>There is no free plan. Prices are in US dollars ({PAYMENT_CURRENCY}).</p>
        <PlanList />
        <p>
          Each chat message you send uses {CREDITS_PER_MESSAGE} credit. If the AI fails before it replies, the credit is
          given back to you automatically.
        </p>
        <p>
          A plan is paid once and lasts {PLAN_DAYS} days. Buying again while it is active adds {PLAN_DAYS} more days. It
          does not renew by itself.
        </p>
      </Section>

      <Section title="Your account">
        <p>
          Keep your password safe. You are responsible for what is done with your account. You must give a real email
          address so we can reach you.
        </p>
      </Section>

      <Section title="Your content">
        <p>
          What you build is yours. You are responsible for it, and you must have the right to use everything you put in
          it. Do not use {PRODUCT_NAME} for anything illegal, harmful or abusive.
        </p>
        <p>
          Published sites must also follow the{' '}
          <a href="/terms-sites" className="underline" data-testid="terms-sites-link">
            Terms for published sites
          </a>
          . To report a harmful site,{' '}
          <a href="/report" className="underline" data-testid="terms-report-link">
            use Report abuse
          </a>
          .
        </p>
      </Section>

      <Section title="When a plan ends">
        <p>
          When your plan ends, you keep your account and your saved projects. Your published sites stay online for{' '}
          {PLAN_GRACE_DAYS} more days and then go offline. See the{' '}
          <a href="/refund-policy" className="underline">
            Refund and Cancellation Policy
          </a>
          .
        </p>
      </Section>

      <Section title="Our rights">
        <p>
          We can remove content or published sites, or stop an account, if these terms are broken. We can change these
          terms; the latest version is always on this page.
        </p>
      </Section>

      <Section title="No guarantee">
        <p>
          {PRODUCT_NAME} is provided as it is. The AI can make mistakes, so check what it builds before you rely on it.
          We are not responsible for losses caused by using the service, as far as the law allows.
        </p>
      </Section>

      <Section title="Contact">
        <p>
          Questions about these terms: <Email />.
        </p>
      </Section>
    </LegalPage>
  );
}

/* ---------------------------------------------------------------- /privacy */

export function PrivacyPage() {
  return (
    <LegalPage title="Privacy Policy" testId="privacy-page">
      <p className="mt-4">
        This policy explains what {LEGAL.businessName} collects when you use {PRODUCT_NAME}, why, and who helps us run
        the service.
      </p>

      <Section title="What we collect">
        <ul className="list-disc space-y-1 pl-5">
          <li>Your account: your email address and a password (stored safely by our sign-in provider).</li>
          <li>Your credits, your plan and your payments (amount, date and status).</li>
          <li>Your projects and chats, so you can open them again, and the sites you publish.</li>
          <li>Reports sent through Report abuse, including a reply email if you give one.</li>
        </ul>
      </Section>

      <Section title="Who helps us run the service">
        <ul className="list-disc space-y-1 pl-5">
          <li>Supabase: accounts, sign-in and our database (your account, credits, plans and saved projects).</li>
          <li>Cloudflare: hosting of {PRODUCT_NAME} and of the sites you publish.</li>
          <li>Razorpay: payments. You pay on Razorpay's checkout; we never see or store your card details.</li>
          <li>
            Google Gemini, and later other AI providers: your chat messages and the project files they need are sent to
            the AI provider so it can answer.
          </li>
        </ul>
      </Section>

      <Section title="Cookies">
        <p>We only use what is needed to keep you signed in. We do not use cookies for ads or tracking.</p>
      </Section>

      <Section title="Your choices">
        <p>
          You can ask us to delete your account and your data by email: <Email />. We will confirm by email when it is
          done.
        </p>
      </Section>

      <Section title="Contact">
        <p>
          {LEGAL.businessName}, {LEGAL.postalAddress}. Email: <Email />.
        </p>
      </Section>
    </LegalPage>
  );
}

/* ---------------------------------------------------------------- /refund-policy */

export function RefundPolicyPage() {
  return (
    <LegalPage title="Refund and Cancellation Policy" testId="refund-page">
      <Section title="Plans">
        <p>There is no free plan. Prices are in US dollars ({PAYMENT_CURRENCY}).</p>
        <PlanList />
        <p>Each chat message you send uses {CREDITS_PER_MESSAGE} credit.</p>
      </Section>

      <Section title="Automatic credit refunds">
        <p>
          If the AI fails before it replies to your message, the credit for that message is given back automatically.
        </p>
      </Section>

      <Section title="Refunds of a purchase">
        <ul className="list-disc space-y-1 pl-5">
          <li>
            Unused credits can be refunded within {REFUND_WINDOW_DAYS} days of the purchase. Ask by email: <Email />.
            Tell us the email of your account and the date of the purchase.
          </li>
          <li>Credits that were already used are not refundable.</li>
          <li>
            An approved refund is sent back to the card or account you paid with. It usually takes{' '}
            {REFUND_PROCESSING_TIME} to arrive.
          </li>
        </ul>
      </Section>

      <Section title="Cancellation and when a plan ends">
        <ul className="list-disc space-y-1 pl-5">
          <li>
            A plan lasts {PLAN_DAYS} days from the purchase and does not renew by itself, so there is nothing to cancel.
            If you do not buy again, it simply ends.
          </li>
          <li>When a plan ends, you keep your account and all your saved projects.</li>
          <li>
            Your published sites stay online for {PLAN_GRACE_DAYS} days after the plan ends, then they go offline. If
            you buy a plan again, you can publish them again.
          </li>
        </ul>
      </Section>

      <Section title="Contact">
        <p>
          Refund questions: <Email />.
        </p>
      </Section>
    </LegalPage>
  );
}

/* ---------------------------------------------------------------- /contact */

export function ContactPage() {
  return (
    <LegalPage title="Contact us" testId="contact-page">
      <p className="mt-4">We usually answer within a few working days.</p>

      <a
        href={mailto}
        data-testid="contact-email"
        className="mt-4 flex min-h-11 w-full items-center justify-center rounded-xl bg-accent-700 px-4 text-base font-medium text-white hover:bg-accent-800"
      >
        Email {LEGAL.supportEmail}
      </a>

      <Section title="Business details">
        <p>{LEGAL.businessName}</p>
        <p className="whitespace-pre-line">{LEGAL.postalAddress}</p>
      </Section>

      <Section title="Other help">
        <ul className="list-disc space-y-1 pl-5">
          <li>
            Refunds: see the{' '}
            <a href="/refund-policy" className="underline">
              Refund and Cancellation Policy
            </a>
            .
          </li>
          <li>
            A harmful published site:{' '}
            <a href="/report" className="underline">
              Report abuse
            </a>
            .
          </li>
        </ul>
      </Section>
    </LegalPage>
  );
}

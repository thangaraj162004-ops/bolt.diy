/**
 * Business details for the legal pages (/terms, /privacy, /refund-policy,
 * /contact). Task 13A: ALL of them are here, in one place.
 *
 * Replace every "YOUR_..." value before going live (Razorpay checks these pages).
 * `npm run check:legal` fails while any placeholder is left
 * (docs/legal-pages.md).
 */
export const LEGAL = {
  businessName: 'CodeApp AI',
  supportEmail: 'codeappai@gmail.com',

  // the owner sends the postal address later: npm run check:legal fails until it is filled in
  postalAddress: 'YOUR_POSTAL_ADDRESS',

  /** When these terms start to apply, for example "1 January 2027". */
  effectiveDate: '3 December 2026',
} as const;

/** Unused credits can be refunded on request within this many days of purchase. */
export const REFUND_WINDOW_DAYS = 7;

/** How long an approved refund takes to reach the customer (Razorpay to the bank or card). Confirm it. */
export const REFUND_PROCESSING_TIME = '5 to 7 working days';

/** The names of the details that still hold a placeholder ("YOUR_..."). Empty when everything is filled in. */
export function legalPlaceholders(details: Record<string, string> = LEGAL): string[] {
  return Object.entries(details)
    .filter(([, value]) => /YOUR_[A-Z_]+/.test(value) || value.trim() === '')
    .map(([name]) => name);
}

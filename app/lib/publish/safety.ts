/**
 * Safety tools for published sites (Task 10F): the abuse report form's rules,
 * shared by the /report page and the server. No secrets here.
 */

export const REPORT_REASONS = [
  { id: 'phishing', label: 'Phishing or scam' },
  { id: 'illegal', label: 'Illegal content' },
  { id: 'adult', label: 'Adult content' },
  { id: 'copyright', label: 'Copyright' },
  { id: 'other', label: 'Other' },
] as const;

export type ReportReason = (typeof REPORT_REASONS)[number]['id'];

export const MAX_REPORT_DETAILS = 500;
export const MAX_REPORT_EMAIL = 254;

/** Reports one visitor (one IP address) may send per hour. */
export const MAX_REPORTS_PER_HOUR = 5;

export function reasonLabel(reason: string): string {
  return REPORT_REASONS.find((item) => item.id === reason)?.label ?? reason;
}

/**
 * The slug of a published site from what a visitor pasted:
 * "https://s-ab12cd34.crp831035.workers.dev/page", "s-ab12cd34" or "ab12cd34".
 */
export function slugFromSiteLink(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }

  const text = value.trim().toLowerCase();

  const fromLink = /^(?:https?:\/\/)?s-([a-z0-9]{8,10})(?:\.[a-z0-9.-]+)?(?:[/?#].*)?$/.exec(text);

  if (fromLink) {
    return fromLink[1];
  }

  return /^[a-z0-9]{8,10}$/.test(text) ? text : undefined;
}

/** A plain check of an optional reply email: empty is fine. */
export function isReplyEmail(value: string): boolean {
  return value === '' || (value.length <= MAX_REPORT_EMAIL && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(value));
}

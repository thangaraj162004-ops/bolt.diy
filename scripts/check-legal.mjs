// Fails (exit 1) while app/lib/legal/config.ts still has a "YOUR_..." placeholder.
// Run before going live: npm run check:legal
import { readFileSync } from 'node:fs';

const file = new URL('../app/lib/legal/config.ts', import.meta.url);
const text = readFileSync(file, 'utf8');
const block = text.slice(text.indexOf('export const LEGAL'), text.indexOf('} as const;'));
const left = [...block.matchAll(/^\s*(\w+):\s*'(YOUR_[A-Z_]+|\s*)'/gm)].map((match) => match[1]);

if (left.length) {
  console.error(`Legal pages: replace these placeholders in app/lib/legal/config.ts first: ${left.join(', ')}`);
  process.exit(1);
}

console.log('Legal pages: all business details are filled in.');

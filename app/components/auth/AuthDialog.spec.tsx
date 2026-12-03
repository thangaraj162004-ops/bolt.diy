import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { AuthDialog } from './AuthDialog';

/** Task 13B: no free plan, so the sign-in dialog never promises free credits. */
describe('sign-in dialog text', () => {
  it.each(['login', 'signup'] as const)('the %s dialog does not promise free credits', (initialMode) => {
    render(<AuthDialog client={{} as never} open onClose={vi.fn()} initialMode={initialMode} />);

    const dialog = screen.getByTestId('auth-dialog');
    expect(dialog.textContent).not.toMatch(/free/i);
    expect(dialog.textContent).not.toMatch(/20 .*credits/i);
    expect(dialog.textContent).toContain(initialMode === 'signup' ? 'Create an account to continue.' : 'Welcome back.');
  });
});

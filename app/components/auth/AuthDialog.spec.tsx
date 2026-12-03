import { fireEvent, render, screen, waitFor } from '@testing-library/react';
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

describe('the sign-up guard in the dialog (Task 13C)', () => {
  it('shows "This email address is not allowed" when the hook refuses a disposable email', async () => {
    const signUp = vi.fn(async () => ({
      data: { user: null, session: null },
      error: { status: 400, message: 'This email address is not allowed. Please use a different email.' },
    }));

    render(<AuthDialog client={{ auth: { signUp } } as never} open onClose={vi.fn()} initialMode="signup" />);

    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'abc@mailinator.com' } });
    fireEvent.change(screen.getByLabelText(/Password/), { target: { value: 'secret123' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign up' }));

    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toBe(
        'This email address is not allowed. Please use a different email.',
      ),
    );
    expect(signUp).toHaveBeenCalled();
  });
});

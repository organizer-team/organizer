import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { LegalPage } from './LegalPage.tsx';

describe('LegalPage', () => {
  it.each(['Terms', 'Privacy'])('%s is marked as a draft placeholder', (title) => {
    render(
      <MemoryRouter>
        <LegalPage title={title} />
      </MemoryRouter>,
    );
    expect(screen.getByRole('heading', { name: title })).toBeInTheDocument();
    expect(screen.getByText('Draft')).toBeInTheDocument();
    expect(screen.getByRole('note')).toHaveTextContent(/draft placeholder, not the final text/);
    expect(screen.getByRole('link', { name: 'Back to sign-in' })).toHaveAttribute(
      'href',
      '/signin',
    );
  });
});

import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { PageHeader } from '../pages/PageHeader.tsx';
import { Page, pageWidths, type PageWidth } from './Page.tsx';

describe('Page', () => {
  const cases: [PageWidth, string][] = [
    ['narrow', 'max-w-[672px]'],
    ['regular', 'max-w-[864px]'],
    ['medium', 'max-w-[932px]'],
    ['document', 'max-w-[760px]'],
    ['wide', 'max-w-[1100px]'],
    ['full', 'max-w-none'],
  ];

  it.each(cases)('%s: a centred container with %s', (width, cls) => {
    render(
      <Page width={width}>
        <p>content</p>
      </Page>,
    );
    const box = screen.getByTestId('page-container');
    expect(box).toHaveClass(cls, 'mx-auto', 'w-full');
    expect(box).toHaveAttribute('data-width', width);
    expect(pageWidths[width]).toBe(cls);
  });

  it('keeps the header, its actions and the divider inside the container', () => {
    render(
      <Page width="regular">
        <PageHeader title="Inbox" actions={<button type="button">Select</button>} />
        <p>content</p>
      </Page>,
    );
    const box = screen.getByTestId('page-container');
    const header = screen.getByRole('banner');
    expect(box).toContainElement(header);
    expect(box).toContainElement(screen.getByRole('button', { name: 'Select' }));
    expect(header).toHaveClass('border-b');
    // no negative side margins: the divider spans the container only
    expect(header.className).not.toMatch(/-mx-/);
  });
});

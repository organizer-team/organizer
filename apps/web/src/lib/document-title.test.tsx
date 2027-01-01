import { render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { APP_TITLE, formatDocumentTitle, useDocumentTitle } from './document-title.ts';

function PageTitle({ title }: { title?: string | null }) {
  useDocumentTitle(title);
  return null;
}

function PanelTitle({ title }: { title?: string | null }) {
  useDocumentTitle(title, { level: 'panel' });
  return null;
}

describe('document-title', () => {
  afterEach(() => {
    document.title = APP_TITLE;
  });

  it('formats titles with em-dash and falls back to Organizer', () => {
    expect(formatDocumentTitle('Tasks')).toBe('Tasks — Organizer');
    expect(formatDocumentTitle('  Calendar  ')).toBe('Calendar — Organizer');
    expect(formatDocumentTitle('')).toBe('Organizer');
    expect(formatDocumentTitle('   ')).toBe('Organizer');
    expect(formatDocumentTitle(null)).toBe('Organizer');
    expect(formatDocumentTitle(undefined)).toBe('Organizer');
  });

  it('sets document.title for a page and resets on unmount', () => {
    const { rerender, unmount } = render(<PageTitle title="Tasks" />);
    expect(document.title).toBe('Tasks — Organizer');

    rerender(<PageTitle title="Calendar" />);
    expect(document.title).toBe('Calendar — Organizer');

    unmount();
    expect(document.title).toBe('Organizer');
  });

  it('overrides page title when a panel opens and restores page title on close', () => {
    function Screen({ open, panelTitle }: { open: boolean; panelTitle?: string | null }) {
      return (
        <>
          <PageTitle title="Tasks" />
          {open && <PanelTitle title={panelTitle} />}
        </>
      );
    }

    const { rerender, unmount } = render(<Screen open={false} />);
    expect(document.title).toBe('Tasks — Organizer');

    // Panel opens while loading (title undefined): keeps underlying page title
    rerender(<Screen open={true} panelTitle={undefined} />);
    expect(document.title).toBe('Tasks — Organizer');

    // Panel loads entity title: overrides page title
    rerender(<Screen open={true} panelTitle="Buy groceries" />);
    expect(document.title).toBe('Buy groceries — Organizer');

    // Panel closes: restores underlying page title
    rerender(<Screen open={false} />);
    expect(document.title).toBe('Tasks — Organizer');

    unmount();
    expect(document.title).toBe('Organizer');
  });
});

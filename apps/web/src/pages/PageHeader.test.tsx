import { render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { TopBarSlotProvider, useTopBarSlotState } from '../components/TopBarSlot.tsx';
import { mockMatchMedia } from '../test-media.ts';
import { PageHeader } from './PageHeader.tsx';

function WithTopBar({ children }: { children: React.ReactNode }) {
  const { value, setEl } = useTopBarSlotState();
  return (
    <TopBarSlotProvider value={value}>
      <div ref={setEl} data-testid="top-bar-slot" />
      <main>{children}</main>
    </TopBarSlotProvider>
  );
}

afterEach(() => {
  mockMatchMedia({ width: 1280 });
});

describe('PageHeader', () => {
  it('renders visible h1, subtitle, actions, and children on desktop', () => {
    mockMatchMedia({ width: 1280 });
    render(
      <WithTopBar>
        <PageHeader
          title="Trash"
          subtitle="Items are deleted after 30 days."
          actions={<button type="button">Empty trash</button>}
        >
          <div>Extra badge</div>
        </PageHeader>
      </WithTopBar>,
    );

    const main = screen.getByRole('main');
    const h1 = within(main).getByRole('heading', { level: 1, name: 'Trash' });
    expect(h1).not.toHaveClass('sr-only');
    expect(within(main).getByText('Items are deleted after 30 days.')).toBeVisible();
    expect(within(main).getByRole('button', { name: 'Empty trash' })).toBeVisible();
    expect(within(main).getByText('Extra badge')).toBeVisible();
    expect(screen.getByTestId('top-bar-slot')).toBeEmptyDOMElement();
  });

  it('on narrow viewport without body content, hides visible h1 and omits empty header', () => {
    mockMatchMedia({ width: 390 });
    render(
      <WithTopBar>
        <PageHeader title="Space settings" />
      </WithTopBar>,
    );

    const slot = screen.getByTestId('top-bar-slot');
    expect(within(slot).getByText('Space settings')).toBeVisible();

    const main = screen.getByRole('main');
    const h1 = within(main).getByRole('heading', { level: 1, name: 'Space settings' });
    expect(h1).toHaveClass('sr-only');
    expect(main.querySelector('header')).toBeNull();
  });

  it('on narrow viewport with actions, subtitle, and children, keeps them visible while hiding visible h1', () => {
    mockMatchMedia({ width: 390 });
    render(
      <WithTopBar>
        <PageHeader
          title="Trash"
          subtitle="Items are deleted after 30 days."
          actions={<button type="button">Empty trash</button>}
        >
          <div>Extra badge</div>
        </PageHeader>
      </WithTopBar>,
    );

    const slot = screen.getByTestId('top-bar-slot');
    expect(within(slot).getByText('Trash')).toBeVisible();

    const main = screen.getByRole('main');
    const h1 = within(main).getByRole('heading', { level: 1, name: 'Trash' });
    expect(h1).toHaveClass('sr-only');
    expect(main.querySelector('header')).not.toBeNull();
    expect(within(main).getByRole('button', { name: 'Empty trash' })).toBeVisible();
    expect(within(main).getByText('Items are deleted after 30 days.')).toBeVisible();
    expect(within(main).getByText('Extra badge')).toBeVisible();
  });

  it('on narrow viewport with titleEditor, keeps titleEditor visible', () => {
    mockMatchMedia({ width: 390 });
    render(
      <WithTopBar>
        <PageHeader
          title="Holiday"
          titleEditor={<input aria-label="Project title" defaultValue="Holiday" />}
        />
      </WithTopBar>,
    );

    const main = screen.getByRole('main');
    const h1 = within(main).getByRole('heading', { level: 1, name: 'Holiday' });
    expect(h1).toHaveClass('sr-only');
    expect(within(main).getByLabelText('Project title')).toBeVisible();
  });
});

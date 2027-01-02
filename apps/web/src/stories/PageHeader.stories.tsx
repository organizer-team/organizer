import type { Meta, StoryObj } from '@storybook/react-vite';
import { Plus } from 'lucide-react';
import { MemoryRouter } from 'react-router';
import { Page } from '../components/Page.tsx';
import { Button, HeaderAction } from '../components/ui/button.tsx';
import { TextInput } from '../components/ui/field.tsx';
import { PageHeader } from '../pages/PageHeader.tsx';

const meta: Meta = {
  title: 'Shell/PageHeader',
  decorators: [
    (Story) => (
      <MemoryRouter>
        <main className="min-h-dvh bg-surface p-8 text-ink">
          <Page width="wide">
            <Story />
          </Page>
        </main>
      </MemoryRouter>
    ),
  ],
};
export default meta;
type Story = StoryObj;

export const Default: Story = {
  render: () => (
    <PageHeader
      title="Projects"
      subtitle="Active projects across this space"
      actions={
        <HeaderAction>
          <Plus aria-hidden="true" />
          New project
        </HeaderAction>
      }
    />
  ),
};

export const InlineSubtitle: Story = {
  render: () => (
    <PageHeader
      title="Agenda"
      subtitle="Saturday, 2 January"
      subtitleInline
      actions={<Button variant="secondary">Filters</Button>}
    />
  ),
};

export const WithBreadcrumbAndEditor: Story = {
  render: () => (
    <PageHeader
      title="Kitchen renovation"
      before={
        <nav aria-label="Breadcrumb" className="mb-1 text-xs text-muted">
          <a href="#projects" className="hover:underline">
            Projects
          </a>{' '}
          / Kitchen renovation
        </nav>
      }
      titleEditor={
        <TextInput
          variant="inline"
          aria-label="Project title"
          defaultValue="Kitchen renovation"
          className="font-heading text-3xl font-semibold text-heading"
        />
      }
      actions={<Button variant="secondary">Archive</Button>}
    >
      <div className="mt-3 flex flex-wrap gap-2">
        <span className="rounded-full bg-plum-soft px-2.5 py-0.5 text-xs font-medium text-on-plum-soft">
          Active
        </span>
        <span className="rounded-full border border-border px-2.5 py-0.5 text-xs text-muted">
          Due 14 Mar
        </span>
      </div>
    </PageHeader>
  ),
};

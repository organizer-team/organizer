import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { screen, userEvent } from 'storybook/test';
import { DatePicker } from '../components/ui/date-picker.tsx';
import { darkCalm, darkVivid, lightCalm, lightVivid } from './themes.ts';

// The app's date picker (2026-12-30, decision 71) with its calendar open, in every theme.
const meta: Meta = { title: 'UI/Date picker', parameters: { layout: 'padded' } };
export default meta;
type Story = StoryObj;

function Open() {
  const [value, setValue] = useState('2030-01-16');
  return (
    <div className="w-72">
      <DatePicker aria-label="Due" value={value} onValueChange={setValue} mode="inline" />
    </div>
  );
}

const open: Story = {
  render: () => <Open />,
  play: async () => {
    await userEvent.click(await screen.findByRole('button', { name: 'Open calendar' }));
    await screen.findByRole('grid');
  },
};

export const OpenLightCalm: Story = { ...open, ...lightCalm };
export const OpenLightVivid: Story = { ...open, ...lightVivid };
export const OpenDarkCalm: Story = { ...open, ...darkCalm };
export const OpenDarkVivid: Story = { ...open, ...darkVivid };

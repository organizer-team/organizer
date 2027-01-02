import type { ApiClient, Calendar, RegistryEntity } from '@organizer/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import {
  useAgenda,
  useCalendarRange,
  useCalendars,
  useCreateCalendar,
  useDeleteCalendar,
  usePatchOccurrence,
  useUpdateCalendar,
  useUpdateCalendarSettings,
} from './calendars.ts';
import { ApiContext } from './context.tsx';
import { calendarRangeKey, calendarsKey, entityKey } from './keys.ts';

const SPACE_ID = '00000000-0000-4000-8000-000000000001';
const CAL_ID = '00000000-0000-4000-8000-000000000020';
const ENTITY_ID = '00000000-0000-4000-8000-000000000010';
const USER_ID = '00000000-0000-4000-8000-0000000000aa';

function sampleCalendar(overrides: Partial<Calendar> = {}): Calendar {
  return {
    id: CAL_ID,
    spaceId: SPACE_ID,
    name: 'Personal',
    color: 'blue',
    timezone: 'UTC',
    isDefault: true,
    position: 'a0',
    createdAt: '2027-01-01T00:00:00.000Z',
    createdBy: USER_ID,
    updatedAt: '2027-01-01T00:00:00.000Z',
    updatedBy: USER_ID,
    deletedAt: null,
    deletedBy: null,
    isVisible: true,
    colorOverride: null,
    ...overrides,
  };
}

function setup(apiOverrides: Partial<ApiClient> = {}) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const api = apiOverrides as ApiClient;
  const wrapper = ({ children }: { children: ReactNode }) => (
    <ApiContext.Provider value={api}>
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    </ApiContext.Provider>
  );
  return { qc, wrapper };
}

describe('calendars API hooks', () => {
  it('useCalendars lists calendars for a space', async () => {
    const cal = sampleCalendar();
    const listCalendars = vi.fn(async () => ({ calendars: [cal] }));
    const { wrapper } = setup({ listCalendars });
    const { result } = renderHook(() => useCalendars(SPACE_ID), { wrapper });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(listCalendars).toHaveBeenCalledWith(SPACE_ID);
    expect(result.current.data?.calendars).toEqual([cal]);
  });

  it('create, update, delete calendar and update settings invalidate calendar queries', async () => {
    const cal = sampleCalendar();
    const createCalendar = vi.fn(async () => cal);
    const patchCalendar = vi.fn(async () => sampleCalendar({ name: 'Work' }));
    const deleteCalendar = vi.fn(async () => undefined);
    const patchCalendarSettings = vi.fn(async () => ({
      calendarId: CAL_ID,
      userId: USER_ID,
      isVisible: false,
      colorOverride: 'green',
      updatedAt: '2027-01-02T00:00:00.000Z',
    }));

    const { qc, wrapper } = setup({
      createCalendar,
      patchCalendar,
      deleteCalendar,
      patchCalendarSettings,
    });
    qc.setQueryData(calendarsKey(SPACE_ID), { calendars: [cal] });
    qc.setQueryData(
      calendarRangeKey(SPACE_ID, { from: '2027-01-01', to: '2027-01-08', tz: 'UTC' }),
      {
        events: [],
        tasks: [],
        projects: [],
      },
    );

    const { result } = renderHook(
      () => ({
        create: useCreateCalendar(SPACE_ID),
        update: useUpdateCalendar(SPACE_ID),
        del: useDeleteCalendar(SPACE_ID),
        settings: useUpdateCalendarSettings(SPACE_ID),
      }),
      { wrapper },
    );

    await act(async () => {
      await result.current.create.mutateAsync({ name: 'Personal' });
      await result.current.update.mutateAsync({ id: CAL_ID, body: { name: 'Work' } });
      await result.current.settings.mutateAsync({
        id: CAL_ID,
        body: { isVisible: false, colorOverride: 'green' },
      });
      await result.current.del.mutateAsync(CAL_ID);
    });

    expect(createCalendar).toHaveBeenCalledWith(SPACE_ID, { name: 'Personal' });
    expect(patchCalendar).toHaveBeenCalledWith(CAL_ID, { name: 'Work' });
    expect(patchCalendarSettings).toHaveBeenCalledWith(CAL_ID, {
      isVisible: false,
      colorOverride: 'green',
    });
    expect(deleteCalendar).toHaveBeenCalledWith(CAL_ID);
    expect(qc.getQueryState(calendarsKey(SPACE_ID))?.isInvalidated).toBe(true);
    expect(
      qc.getQueryState(
        calendarRangeKey(SPACE_ID, { from: '2027-01-01', to: '2027-01-08', tz: 'UTC' }),
      )?.isInvalidated,
    ).toBe(true);
  });

  it('useCalendarRange, useAgenda, and usePatchOccurrence', async () => {
    const getCalendar = vi.fn(async () => ({ events: [], tasks: [], projects: [] }));
    const getAgenda = vi.fn(async () => ({
      todayDate: '2027-01-02',
      tomorrowDate: '2027-01-03',
      overdue: [],
      overdueTotal: 0,
      today: [],
      tomorrow: [],
      truncated: { today: false, tomorrow: false },
    }));
    const updatedEntity = {
      id: ENTITY_ID,
      spaceId: SPACE_ID,
      version: 2,
    } as RegistryEntity;
    const patchOccurrence = vi.fn(async () => updatedEntity);

    const { qc, wrapper } = setup({ getCalendar, getAgenda, patchOccurrence });
    const { result } = renderHook(
      () => ({
        range: useCalendarRange(SPACE_ID, { from: '2027-01-01', to: '2027-01-08', tz: 'UTC' }),
        agenda: useAgenda(SPACE_ID, { tz: 'UTC' }),
        patchOcc: usePatchOccurrence(ENTITY_ID),
      }),
      { wrapper },
    );

    await waitFor(() => {
      expect(result.current.range.isSuccess).toBe(true);
      expect(result.current.agenda.isSuccess).toBe(true);
    });

    await act(async () => {
      await result.current.patchOcc.mutateAsync({
        key: '2027-01-02T10:00:00Z',
        body: { baseVersion: 1, scope: 'only_this', title: 'Moved' },
      });
    });

    expect(patchOccurrence).toHaveBeenCalledWith(ENTITY_ID, '2027-01-02T10:00:00Z', {
      baseVersion: 1,
      scope: 'only_this',
      title: 'Moved',
    });
    expect(qc.getQueryData(entityKey(ENTITY_ID))).toEqual(updatedEntity);
    await waitFor(() => expect(getAgenda.mock.calls.length).toBeGreaterThan(1));
  });
});

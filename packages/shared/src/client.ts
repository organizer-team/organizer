import type { z } from 'zod';
import {
  MeResponse,
  SpaceSummary,
  SpacesResponse,
  type PatchMeBody,
  type SpaceListEntry,
} from './api.js';
import { ActivityResponse } from './activity.js';
import { AgendaResponse } from './agenda.js';
import { ArchiveResponse } from './archive.js';
import {
  Calendar,
  CalendarResponse,
  CalendarUserSettings,
  CalendarsResponse,
  type CreateCalendarBody,
  type PatchCalendarBody,
  type PatchCalendarSettingsBody,
  type PatchOccurrenceBody,
} from './calendar.js';
import {
  EntityListResponse,
  RegistryEntity,
  ResolveItemsResponse,
  RevisionContentResponse,
  RevisionsResponse,
  type CreateEntityBody,
  type EntityVersionBody,
  type MoveEntityBody,
  type PatchEntityBody,
  type ResolveItemsBody,
  type RestoreRevisionBody,
} from './content.js';
import {
  BatchLinksResponse,
  EntityLink,
  EntityLinksResponse,
  type BatchLinksBody,
  type CreateLinkBody,
  type PatchLinkBody,
} from './links.js';
import { SearchResponse } from './search.js';
import {
  TaskExecutionLogsResponse,
  TaskInstance,
  TaskInstancesResponse,
  TaskStatus,
  TaskStatusesResponse,
  TaskTimeLog,
  TaskTimeLogsResponse,
  type CompleteTaskInstanceBody,
  type CreateTaskStatusBody,
  type CreateTaskTimeLogBody,
  type PatchTaskInstanceBody,
  type PatchTaskStatusBody,
  type PatchTaskTimeLogBody,
  type UndoTaskInstanceBody,
} from './tasks.js';
import { EmptyTrashResponse, TrashResponse } from './trash.js';

/**
 * A small API client shared by the web app and (later) the Expo app: no DOM or React types, `fetch`
 * and the token source are injected, so it runs in tests without a browser.
 *
 * - `Authorization: Bearer <getToken()>` on every request, JSON in and out.
 * - An `{"error": code}` answer becomes an `ApiError` (status, code, body, retryAfter).
 * - 401: one `refresh(token of that request)` (the single refresher of the platform), then the
 *   request is sent once more; a refresh that fails or a second 401 calls `onSessionExpired` (ON-06).
 * - 403 `no_access` (the token lacks the client role): `onNoAccess`.
 * - 503 `auth_unavailable`: `onAuthUnavailable(retryAfterSeconds)` (the caller retries later).
 * - `fetch` throws (offline, DNS, CORS): `onNetworkError`, then a `NetworkError` is thrown.
 * - Any answer received: `onReachable` (the connection is back).
 */

/** The parts of the Fetch API's Response the client reads. */
export interface ResponseLike {
  status: number;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
}

export type FetchLike = (
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string },
) => Promise<ResponseLike>;

export interface ApiClientEvents {
  onSessionExpired?: () => void;
  onNoAccess?: () => void;
  onAuthUnavailable?: (retryAfterSeconds: number) => void;
  onNetworkError?: (error: unknown) => void;
  onReachable?: () => void;
}

export interface ApiClientOptions extends ApiClientEvents {
  /** API origin without a trailing slash, e.g. `https://api.example.com`. */
  baseUrl: string;
  /** The current access token, or null when signed out. */
  getToken: () => Promise<string | null> | string | null;
  /**
   * Gets a fresh access token through the single refresher; resolves to the new token, or null /
   * rejects when the session cannot be renewed. `staleToken` is the token of the request that got 401
   * (null: it had none), so a token already replaced meanwhile is returned without another refresh.
   */
  refresh: (staleToken: string | null) => Promise<string | null>;
  fetch: FetchLike;
}

/** An HTTP error answer of the API. */
export class ApiError extends Error {
  readonly status: number;
  /** The `error` code of the body (`unauthorized`, `no_access`, …), `http_<status>` without one. */
  readonly code: string;
  /** The parsed body (any extra fields, e.g. `current` of a conflict), or null. */
  readonly body: unknown;
  /** `Retry-After` in seconds, when the answer had one. */
  readonly retryAfter: number | null;
  constructor(status: number, code: string, body: unknown, retryAfter: number | null) {
    super(`API error ${status} ${code}`);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.body = body;
    this.retryAfter = retryAfter;
  }
}

/** The request never got an answer (offline, DNS, refused, CORS). */
export class NetworkError extends Error {
  constructor(cause: unknown) {
    super('network error', { cause });
    this.name = 'NetworkError';
  }
}

/** Code of the ApiError thrown when the session cannot be renewed. */
export const SESSION_EXPIRED = 'session_expired';

/** `Retry-After` as seconds (delta-seconds or an HTTP date), or null. */
export function parseRetryAfter(value: string | null, now = Date.now()): number | null {
  if (value === null || value.trim() === '') return null;
  const v = value.trim();
  if (/^\d+$/.test(v)) return Number(v);
  const at = Date.parse(v);
  if (Number.isNaN(at)) return null;
  return Math.max(0, Math.ceil((at - now) / 1000));
}

export interface RequestOptions<T> {
  body?: unknown;
  /** Zod schema the answer is parsed with. */
  schema?: z.ZodType<T>;
}

export type QueryParams = Record<string, string | number | boolean | undefined>;

function withQuery(path: string, params?: QueryParams): string {
  if (!params) return path;
  const parts: string[] = [];
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined) parts.push(`${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`);
  }
  return parts.length > 0 ? `${path}?${parts.join('&')}` : path;
}

export interface ApiClient {
  request<T = unknown>(method: string, path: string, opts?: RequestOptions<T>): Promise<T>;
  // User & Spaces
  getMe(): Promise<MeResponse>;
  updateMe(body: PatchMeBody): Promise<MeResponse>;
  getSpaces(): Promise<SpaceListEntry[]>;
  createSpace(name: string): Promise<SpaceSummary>;
  // Entities
  listEntities(spaceId: string, query?: QueryParams): Promise<EntityListResponse>;
  createEntity(spaceId: string, body: CreateEntityBody): Promise<RegistryEntity>;
  getEntity(id: string): Promise<RegistryEntity>;
  patchEntity(id: string, body: PatchEntityBody): Promise<RegistryEntity>;
  moveEntity(id: string, body: MoveEntityBody): Promise<RegistryEntity>;
  archiveEntity(id: string, body: EntityVersionBody): Promise<RegistryEntity>;
  unarchiveEntity(id: string, body: EntityVersionBody): Promise<RegistryEntity>;
  deleteEntity(id: string, body: EntityVersionBody): Promise<RegistryEntity>;
  restoreEntity(id: string, body: EntityVersionBody): Promise<RegistryEntity>;
  deleteEntityForever(id: string): Promise<void>;
  listEntityRevisions(id: string, query?: QueryParams): Promise<RevisionsResponse>;
  getEntityRevisionContent(id: string, version: number): Promise<RevisionContentResponse>;
  restoreEntityRevision(
    id: string,
    version: number,
    body: RestoreRevisionBody,
  ): Promise<RegistryEntity>;
  // Calendars & Agenda
  listCalendars(spaceId: string): Promise<CalendarsResponse>;
  createCalendar(spaceId: string, body: CreateCalendarBody): Promise<Calendar>;
  patchCalendar(id: string, body: PatchCalendarBody): Promise<Calendar>;
  deleteCalendar(id: string): Promise<void>;
  patchCalendarSettings(id: string, body: PatchCalendarSettingsBody): Promise<CalendarUserSettings>;
  getCalendar(spaceId: string, query: QueryParams): Promise<CalendarResponse>;
  getAgenda(spaceId: string, query: QueryParams): Promise<AgendaResponse>;
  patchOccurrence(id: string, key: string, body: PatchOccurrenceBody): Promise<RegistryEntity>;
  // Tasks
  listTaskStatuses(spaceId: string): Promise<TaskStatusesResponse>;
  createTaskStatus(spaceId: string, body: CreateTaskStatusBody): Promise<TaskStatus>;
  patchTaskStatus(id: string, body: PatchTaskStatusBody): Promise<TaskStatus>;
  deleteTaskStatus(id: string): Promise<void>;
  listSpaceTaskInstances(spaceId: string, query?: QueryParams): Promise<TaskInstancesResponse>;
  listEntityTaskInstances(id: string, query?: QueryParams): Promise<TaskInstancesResponse>;
  patchTaskInstance(instanceId: string, body: PatchTaskInstanceBody): Promise<TaskInstance>;
  completeTaskInstance(instanceId: string, body: CompleteTaskInstanceBody): Promise<TaskInstance>;
  undoTaskInstance(instanceId: string, body: UndoTaskInstanceBody): Promise<TaskInstance>;
  listSpaceTaskLogs(spaceId: string, query?: QueryParams): Promise<TaskExecutionLogsResponse>;
  listEntityExecutionLogs(id: string, query?: QueryParams): Promise<TaskExecutionLogsResponse>;
  listEntityTimeLogs(id: string, query?: QueryParams): Promise<TaskTimeLogsResponse>;
  createEntityTimeLog(id: string, body: CreateTaskTimeLogBody): Promise<TaskTimeLog>;
  patchTimeLog(logId: string, body: PatchTaskTimeLogBody): Promise<TaskTimeLog>;
  deleteTimeLog(logId: string): Promise<void>;
  // Links, Search, Activity, Archive, Trash, Resolve
  listEntityLinks(id: string): Promise<EntityLinksResponse>;
  createLink(body: CreateLinkBody): Promise<EntityLink>;
  createLinksBatch(body: BatchLinksBody): Promise<BatchLinksResponse>;
  patchLink(id: string, body: PatchLinkBody): Promise<EntityLink>;
  deleteLink(id: string): Promise<void>;
  search(query: QueryParams): Promise<SearchResponse>;
  listActivity(spaceId: string, query?: QueryParams): Promise<ActivityResponse>;
  listArchive(spaceId: string, query?: QueryParams): Promise<ArchiveResponse>;
  listTrash(spaceId: string, query?: QueryParams): Promise<TrashResponse>;
  emptyTrash(spaceId: string): Promise<EmptyTrashResponse>;
  resolveItems(body: ResolveItemsBody): Promise<ResolveItemsResponse>;
}

export function createApiClient(opts: ApiClientOptions): ApiClient {
  async function send(
    method: string,
    path: string,
    token: string | null,
    body: unknown,
  ): Promise<ResponseLike> {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    const init: { method: string; headers: Record<string, string>; body?: string } = {
      method,
      headers,
    };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    let res: ResponseLike;
    try {
      res = await opts.fetch(`${opts.baseUrl}${path}`, init);
    } catch (err) {
      opts.onNetworkError?.(err);
      throw new NetworkError(err);
    }
    opts.onReachable?.();
    return res;
  }

  async function readBody(res: ResponseLike): Promise<unknown> {
    const text = await res.text();
    if (text === '') return null;
    try {
      return JSON.parse(text) as unknown;
    } catch {
      return null;
    }
  }

  function toError(res: ResponseLike, body: unknown): ApiError {
    const code =
      typeof body === 'object' &&
      body !== null &&
      typeof (body as { error?: unknown }).error === 'string'
        ? (body as { error: string }).error
        : `http_${res.status}`;
    return new ApiError(res.status, code, body, parseRetryAfter(res.headers.get('Retry-After')));
  }

  function expired(): ApiError {
    opts.onSessionExpired?.();
    return new ApiError(401, SESSION_EXPIRED, null, null);
  }

  async function request<T>(method: string, path: string, ro: RequestOptions<T> = {}): Promise<T> {
    const token = await opts.getToken();
    let res = await send(method, path, token, ro.body);
    if (res.status === 401) {
      let fresh: string | null;
      try {
        fresh = await opts.refresh(token);
      } catch {
        fresh = null;
      }
      if (!fresh) throw expired();
      res = await send(method, path, fresh, ro.body);
      if (res.status === 401) throw expired();
    }
    const body = await readBody(res);
    if (res.status < 200 || res.status >= 300) {
      const err = toError(res, body);
      if (err.status === 403 && err.code === 'no_access') opts.onNoAccess?.();
      if (err.status === 503 && err.code === 'auth_unavailable')
        opts.onAuthUnavailable?.(err.retryAfter ?? 10);
      throw err;
    }
    return ro.schema ? ro.schema.parse(body) : (body as T);
  }

  return {
    request,
    // User & Spaces
    getMe: () => request('GET', '/api/me', { schema: MeResponse }),
    updateMe: (body) => request('PATCH', '/api/me', { body, schema: MeResponse }),
    getSpaces: async () => (await request('GET', '/api/spaces', { schema: SpacesResponse })).spaces,
    createSpace: (name) => request('POST', '/api/spaces', { body: { name }, schema: SpaceSummary }),
    // Entities
    listEntities: (spaceId, query) =>
      request('GET', withQuery(`/api/spaces/${spaceId}/entities`, query), {
        schema: EntityListResponse,
      }),
    createEntity: (spaceId, body) =>
      request('POST', `/api/spaces/${spaceId}/entities`, { body, schema: RegistryEntity }),
    getEntity: (id) => request('GET', `/api/entities/${id}`, { schema: RegistryEntity }),
    patchEntity: (id, body) =>
      request('PATCH', `/api/entities/${id}`, { body, schema: RegistryEntity }),
    moveEntity: (id, body) =>
      request('POST', `/api/entities/${id}/move`, { body, schema: RegistryEntity }),
    archiveEntity: (id, body) =>
      request('POST', `/api/entities/${id}/archive`, { body, schema: RegistryEntity }),
    unarchiveEntity: (id, body) =>
      request('POST', `/api/entities/${id}/unarchive`, { body, schema: RegistryEntity }),
    deleteEntity: (id, body) =>
      request('POST', `/api/entities/${id}/delete`, { body, schema: RegistryEntity }),
    restoreEntity: (id, body) =>
      request('POST', `/api/entities/${id}/restore`, { body, schema: RegistryEntity }),
    deleteEntityForever: async (id) => {
      await request('DELETE', `/api/entities/${id}/delete-forever`);
    },
    listEntityRevisions: (id, query) =>
      request('GET', withQuery(`/api/entities/${id}/revisions`, query), {
        schema: RevisionsResponse,
      }),
    getEntityRevisionContent: (id, version) =>
      request('GET', `/api/entities/${id}/revisions/${version}/content`, {
        schema: RevisionContentResponse,
      }),
    restoreEntityRevision: (id, version, body) =>
      request('POST', `/api/entities/${id}/revisions/${version}/restore`, {
        body,
        schema: RegistryEntity,
      }),
    // Calendars & Agenda
    listCalendars: (spaceId) =>
      request('GET', `/api/spaces/${spaceId}/calendars`, { schema: CalendarsResponse }),
    createCalendar: (spaceId, body) =>
      request('POST', `/api/spaces/${spaceId}/calendars`, { body, schema: Calendar }),
    patchCalendar: (id, body) =>
      request('PATCH', `/api/calendars/${id}`, { body, schema: Calendar }),
    deleteCalendar: async (id) => {
      await request('DELETE', `/api/calendars/${id}`);
    },
    patchCalendarSettings: (id, body) =>
      request('PATCH', `/api/calendars/${id}/settings`, { body, schema: CalendarUserSettings }),
    getCalendar: (spaceId, query) =>
      request('GET', withQuery(`/api/spaces/${spaceId}/calendar`, query), {
        schema: CalendarResponse,
      }),
    getAgenda: (spaceId, query) =>
      request('GET', withQuery(`/api/spaces/${spaceId}/agenda`, query), {
        schema: AgendaResponse,
      }),
    patchOccurrence: (id, key, body) =>
      request('PATCH', `/api/entities/${id}/occurrences/${encodeURIComponent(key)}`, {
        body,
        schema: RegistryEntity,
      }),
    // Tasks
    listTaskStatuses: (spaceId) =>
      request('GET', `/api/spaces/${spaceId}/task-statuses`, { schema: TaskStatusesResponse }),
    createTaskStatus: (spaceId, body) =>
      request('POST', `/api/spaces/${spaceId}/task-statuses`, { body, schema: TaskStatus }),
    patchTaskStatus: (id, body) =>
      request('PATCH', `/api/task-statuses/${id}`, { body, schema: TaskStatus }),
    deleteTaskStatus: async (id) => {
      await request('DELETE', `/api/task-statuses/${id}`);
    },
    listSpaceTaskInstances: (spaceId, query) =>
      request('GET', withQuery(`/api/spaces/${spaceId}/task-instances`, query), {
        schema: TaskInstancesResponse,
      }),
    listEntityTaskInstances: (id, query) =>
      request('GET', withQuery(`/api/entities/${id}/instances`, query), {
        schema: TaskInstancesResponse,
      }),
    patchTaskInstance: (instanceId, body) =>
      request('PATCH', `/api/task-instances/${instanceId}`, { body, schema: TaskInstance }),
    completeTaskInstance: (instanceId, body) =>
      request('POST', `/api/task-instances/${instanceId}/complete`, {
        body,
        schema: TaskInstance,
      }),
    undoTaskInstance: (instanceId, body) =>
      request('POST', `/api/task-instances/${instanceId}/undo`, { body, schema: TaskInstance }),
    listSpaceTaskLogs: (spaceId, query) =>
      request('GET', withQuery(`/api/spaces/${spaceId}/task-logs`, query), {
        schema: TaskExecutionLogsResponse,
      }),
    listEntityExecutionLogs: (id, query) =>
      request('GET', withQuery(`/api/entities/${id}/execution-logs`, query), {
        schema: TaskExecutionLogsResponse,
      }),
    listEntityTimeLogs: (id, query) =>
      request('GET', withQuery(`/api/entities/${id}/time-logs`, query), {
        schema: TaskTimeLogsResponse,
      }),
    createEntityTimeLog: (id, body) =>
      request('POST', `/api/entities/${id}/time-logs`, { body, schema: TaskTimeLog }),
    patchTimeLog: (logId, body) =>
      request('PATCH', `/api/time-logs/${logId}`, { body, schema: TaskTimeLog }),
    deleteTimeLog: async (logId) => {
      await request('DELETE', `/api/time-logs/${logId}`);
    },
    // Links, Search, Activity, Archive, Trash, Resolve
    listEntityLinks: (id) =>
      request('GET', `/api/entities/${id}/links`, { schema: EntityLinksResponse }),
    createLink: (body) => request('POST', '/api/links', { body, schema: EntityLink }),
    createLinksBatch: (body) =>
      request('POST', '/api/links/batch', { body, schema: BatchLinksResponse }),
    patchLink: (id, body) => request('PATCH', `/api/links/${id}`, { body, schema: EntityLink }),
    deleteLink: async (id) => {
      await request('DELETE', `/api/links/${id}`);
    },
    search: (query) => request('GET', withQuery('/api/search', query), { schema: SearchResponse }),
    listActivity: (spaceId, query) =>
      request('GET', withQuery(`/api/spaces/${spaceId}/activity`, query), {
        schema: ActivityResponse,
      }),
    listArchive: (spaceId, query) =>
      request('GET', withQuery(`/api/spaces/${spaceId}/archive`, query), {
        schema: ArchiveResponse,
      }),
    listTrash: (spaceId, query) =>
      request('GET', withQuery(`/api/spaces/${spaceId}/trash`, query), { schema: TrashResponse }),
    emptyTrash: (spaceId) =>
      request('POST', `/api/spaces/${spaceId}/trash/empty`, { schema: EmptyTrashResponse }),
    resolveItems: (body) =>
      request('POST', '/api/items/resolve', { body, schema: ResolveItemsResponse }),
  };
}

import type { SavedFilterViewDto } from '../../api/savedViews';
import { DEFAULT_PROJECT_ID } from '../../constants/project';
import { MAX_PAGE_NUMBER, MAX_PAGE_SIZE } from '../../utils/pageSize';
import { isExecViewFilters } from './execViewFilters';
import { parseStatusFilter } from './statusFilter';

const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EXECUTIONS = '/executions';
// Keep these aligned with the accepted URL enums in ExecutionsPage. This entry point
// rejects a damaged shared snapshot instead of silently widening its result set.
const STATUSES = ['pending', 'running', 'waiting', 'success', 'failed', 'timeout', 'killed', 'cancelled'];
const RUNTIMES = ['python', 'node', 'shell'];
const TRIGGERS = ['cron', 'fixed_rate', 'api', 'manual', 'misfire', 'dependency', 'rollback', 'webhook', 'agent'];

interface SharedExecutionViewLink {
  kind: 'shared';
  projectId: string;
  savedViewId: string;
}

export function parseSharedExecutionViewLink(search: URLSearchParams):
  | { kind: 'plain' }
  | { kind: 'invalid' }
  | SharedExecutionViewLink {
  if (!search.has('savedView')) return { kind: 'plain' };
  const projects = search.getAll('project');
  const views = search.getAll('savedView');
  const [projectId] = projects;
  const [savedViewId] = views;
  if (
    projects.length !== 1 || views.length !== 1 || !UUID_SHAPE.test(projectId) ||
    !UUID_SHAPE.test(savedViewId) || projectId === DEFAULT_PROJECT_ID
  ) return { kind: 'invalid' };
  return { kind: 'shared', projectId: projectId.toLowerCase(), savedViewId: savedViewId.toLowerCase() };
}

const ISO_INSTANT = /^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):([0-5]\d):([0-5]\d)(?:\.\d{1,3})?(Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;

function parseIsoInstant(value: string): number | null {
  const parts = ISO_INSTANT.exec(value);
  if (!parts || parts[0] !== value) return null;
  const [, year, month, day] = parts;
  // Date.parse can normalize an impossible day (e.g. February 30). Check the
  // wall date before applying the zone offset or comparing the two instants.
  const wallDay = `${year}-${month}-${day}`;
  const midnight = new Date(`${wallDay}T00:00:00.000Z`);
  if (!Number.isFinite(midnight.getTime()) || midnight.toISOString().slice(0, 10) !== wallDay) return null;
  const instant = Date.parse(value);
  return Number.isFinite(instant) ? instant : null;
}

function canonicalSearch(filters: unknown, projectId: string): URLSearchParams | null {
  if (!isExecViewFilters(filters) || filters.page > MAX_PAGE_NUMBER || filters.pageSize > MAX_PAGE_SIZE) return null;
  const { q, executor, status, runtime, triggerType, startTime, endTime, pageSize } = filters;
  const statuses = parseStatusFilter(status);
  if ((status && !statuses.length) || statuses.some((value) => !STATUSES.includes(value))) return null;
  if ((runtime && !RUNTIMES.includes(runtime)) || (triggerType && !TRIGGERS.includes(triggerType))) return null;

  const search = new URLSearchParams({ project: projectId, page: '1', pageSize: String(pageSize) });
  if (startTime || endTime) {
    const start = startTime ? parseIsoInstant(startTime) : null;
    const end = endTime ? parseIsoInstant(endTime) : null;
    if (start === null || end === null || start > end) return null;
    search.set('startTime', new Date(start).toISOString());
    search.set('endTime', new Date(end).toISOString());
  }
  if (q) search.set('q', q);
  if (executor) search.set('executor', executor);
  if (statuses.length) search.set('status', statuses.join(','));
  if (runtime) search.set('runtime', runtime);
  if (triggerType) search.set('triggerType', triggerType);
  return search;
}

/** A link identifies a readable view, not a snapshot of its filters or a grant. */
export function buildSharedExecutionViewLink(
  scope: string,
  currentProjectId: string | null,
  row: Pick<SavedFilterViewDto, 'id' | 'projectId' | 'scope' | 'surface' | 'filtersJson'>,
): string | null {
  if (scope !== 'executions' || row.surface !== 'executions' || row.scope !== 'team') return null;
  if (!currentProjectId || typeof row.id !== 'string' || typeof row.projectId !== 'string') return null;
  const link = parseSharedExecutionViewLink(new URLSearchParams({ project: currentProjectId, savedView: row.id }));
  if (link.kind !== 'shared' || row.id !== link.savedViewId || row.projectId !== link.projectId) return null;
  if (!canonicalSearch(row.filtersJson, link.projectId)) return null;
  const search = new URLSearchParams({ project: link.projectId, savedView: link.savedViewId });
  return `${EXECUTIONS}?${search}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function resolveSharedExecutionViewLink(link: SharedExecutionViewLink, response: unknown): string | null {
  if (!isRecord(response) || !Array.isArray(response.items)) return null;
  const matches = response.items.filter((row): row is Record<string, unknown> =>
    isRecord(row) && row.id === link.savedViewId,
  );
  if (matches.length !== 1) return null;
  const [row] = matches;
  if (row.surface !== 'executions' || row.scope !== 'team' || row.projectId !== link.projectId) return null;
  const search = canonicalSearch(row.filtersJson, link.projectId);
  return search ? `${EXECUTIONS}?${search}` : null;
}

export interface SettingsTarget {
  id: string;
  label: string;
  kind: 'user' | 'workspace' | 'remote';
}

export type ResourceKind = 'mcp' | 'plugins' | 'skills' | 'commands' | 'hooks' | 'remote';

export type ResourceStatus = 'active' | 'inactive' | 'error';

export interface ResourceItem {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  status: ResourceStatus;
  error: string;
  source: string;
  trusted: boolean;
  raw: Record<string, unknown>;
}

export const DEFAULT_TARGETS: readonly SettingsTarget[] = [
  { id: 'local-user', label: 'settings.scope.user', kind: 'user' },
  { id: 'workspace-a', label: 'settings.scope.workspaceA', kind: 'workspace' },
  { id: 'workspace-b', label: 'settings.scope.workspaceB', kind: 'workspace' },
  { id: 'remote', label: 'settings.scope.remote', kind: 'remote' },
];

function text(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value.slice(0, 240) : fallback;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** 缺省范围永远补齐，远端范围永远只读占位。 */
export function normalizeTargets(raw: unknown): SettingsTarget[] {
  const list = Array.isArray(raw) ? raw : [];
  const out: SettingsTarget[] = [];
  for (const entry of list) {
    if (!isRecord(entry)) continue;
    const id = text(entry.id);
    if (!id) continue;
    const kind = entry.kind === 'user' || entry.kind === 'workspace' || entry.kind === 'remote'
      ? entry.kind
      : 'workspace';
    out.push({ id, label: text(entry.label, id), kind });
  }
  for (const fallback of DEFAULT_TARGETS) {
    if (!out.some((target) => target.id === fallback.id)) out.push({ ...fallback });
  }
  return out;
}

function statusOf(value: Record<string, unknown>): ResourceStatus {
  const state = text(value.status).toLowerCase();
  if (state === 'error' || state === 'failed' || text(value.error)) return 'error';
  if (state === 'inactive' || state === 'disabled' || value.enabled === false || value.active === false) return 'inactive';
  return 'active';
}

/** 宽松归一化：兼容 id/name/label/title、enabled/active/status 三种常见命名。 */
export function normalizeResourceList(raw: unknown): ResourceItem[] {
  const list = Array.isArray(raw) ? raw : [];
  return list.flatMap((entry) => {
    if (typeof entry === 'string') {
      return entry.trim() ? [makeItem({ id: entry, name: entry }, entry)] : [];
    }
    if (!isRecord(entry)) return [];
    const id = text(entry.id) || text(entry.name) || text(entry.key);
    if (!id) return [];
    return [makeItem(entry, id)];
  });
}

function makeItem(record: Record<string, unknown>, id: string): ResourceItem {
  const enabled = record.enabled === true || record.active === true
    || record.status === 'active' || record.status === 'enabled';
  const error = text(record.error) || (record.status === 'error' || record.status === 'failed' ? 'settings.ext.error' : '');
  return {
    id,
    name: text(record.name) || text(record.label) || text(record.title) || id,
    description: text(record.description) || text(record.desc) || text(record.detail),
    enabled,
    status: statusOf(record),
    error,
    source: text(record.source) || text(record.scope) || 'user',
    trusted: record.trusted === true || record.trusted === 'true',
    raw: record,
  };
}

export function resourcePayload(item: ResourceItem | null, draft: Record<string, string>): Record<string, unknown> {
  const base = item?.raw ?? {};
  const config = draft.config?.trim();
  let parsed: unknown = base.config;
  if (config) {
    try {
      parsed = JSON.parse(config) as unknown;
    } catch {
      parsed = config;
    }
  }
  return {
    ...base,
    id: item?.id ?? draft.name?.trim() ?? '',
    name: draft.name?.trim() || item?.name || '',
    description: draft.description?.trim() || item?.description || '',
    enabled: item?.enabled ?? true,
    config: parsed,
  };
}

export function needsTrustConfirmation(
  kind: ResourceKind,
  scope: SettingsTarget | null,
  item: ResourceItem,
): boolean {
  return kind === 'hooks' && scope?.kind === 'workspace'
    && item.source !== 'user' && !item.trusted;
}

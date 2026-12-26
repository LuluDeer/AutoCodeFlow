import { client } from './client';

/**
 * W44-11 / UI-14：能力 / 技能包安装版本历史、配置 Diff 与一键回滚 API 契约。
 *
 * 后端路由来源（`apps/admin-api/src/modules/capability-installation`）：
 * - `GET  /api/capability-installations/:id/revisions`
 * - `GET  /api/capability-installations/:id/revisions/diff?from=1&to=2`
 * - `POST /api/capability-installations/:id/rollback`
 *
 * `client` 的 baseURL 已含 `/api`（见 `api/client.ts`），此处使用相对路径。
 */

/** 后端敏感字段脱敏占位值。 */
export const REDACTED_VALUE = '[REDACTED]' as const;

/** 修订触发动作枚举（对齐后端 CAPABILITY_REVISION_ACTIONS）。 */
export type CapabilityRevisionAction =
  | 'install'
  | 'upgrade'
  | 'rollback'
  | 'config_update';

/** 单条安装修订历史记录（`configSnapshot` 敏感字段已由后端脱敏）。 */
export interface CapabilityInstallationRevision {
  id: string;
  installationId: string;
  capabilityId: string;
  revisionNo: number;
  version: string;
  action: CapabilityRevisionAction;
  configSnapshot: Record<string, unknown>;
  changeNote: string | null;
  actorUserId: string | null;
  createdAt: string;
}

/** `GET /api/capability-installations/:id/revisions` 响应体。 */
export interface CapabilityInstallationRevisionList {
  installationId: string;
  currentVersion: string;
  items: CapabilityInstallationRevision[];
  list?: CapabilityInstallationRevision[];
  total: number;
}

/** 版本号变化详情。 */
export interface RevisionVersionDiff {
  changed: boolean;
  from: string;
  to: string;
}

/** 新增配置项。 */
export interface RevisionConfigAddedEntry {
  path: string;
  value: unknown;
  sensitive: boolean;
}

/** 删除配置项。 */
export interface RevisionConfigRemovedEntry {
  path: string;
  value: unknown;
  sensitive: boolean;
}

/** 修改配置项。 */
export interface RevisionConfigModifiedEntry {
  path: string;
  before: unknown;
  after: unknown;
  sensitive: boolean;
}

/** 配置快照字段级差异。 */
export interface RevisionConfigDiff {
  added: RevisionConfigAddedEntry[];
  modified: RevisionConfigModifiedEntry[];
  removed: RevisionConfigRemovedEntry[];
}

/** 差异统计摘要。 */
export interface RevisionDiffSummary {
  versionChanged: boolean;
  addedCount: number;
  modifiedCount: number;
  removedCount: number;
}

/** `GET /api/capability-installations/:id/revisions/diff` 响应体。 */
export interface CapabilityInstallationRevisionDiff {
  installationId: string;
  capabilityId: string;
  fromRevision: number;
  toRevision: number;
  fromVersion: string;
  toVersion: string;
  version: RevisionVersionDiff;
  configDiff: RevisionConfigDiff;
  hasChanges: boolean;
  summary: RevisionDiffSummary;
}

/** `POST /api/capability-installations/:id/rollback` 请求体。 */
export interface RollbackCapabilityInstallationPayload {
  targetRevision: number;
  reason?: string;
}

/** `POST /api/capability-installations/:id/rollback` 响应体。 */
export interface CapabilityInstallationRollbackResult {
  installationId: string;
  capabilityId: string;
  previousVersion: string;
  version: string;
  configSnapshot: Record<string, unknown>;
  rolledBackToRevision: number;
  revision: CapabilityInstallationRevision;
}

/** TanStack Query 统一缓存键。 */
export const capabilityRevisionKeys = {
  all: ['capability-revisions'] as const,
  list: (installationId: string) =>
    ['capability-revisions', 'list', installationId] as const,
  diff: (installationId: string, from: number, to: number) =>
    ['capability-revisions', 'diff', installationId, from, to] as const,
};

export const capabilityRevisionsApi = {
  /** 获取指定安装实例的修订历史列表（按 revisionNo 倒序）。 */
  async listRevisions(
    installationId: string,
    signal?: AbortSignal,
  ): Promise<CapabilityInstallationRevisionList> {
    const raw = await client.get<Partial<CapabilityInstallationRevisionList>>(
      `/capability-installations/${encodeURIComponent(installationId)}/revisions`,
      signal ? { signal } : undefined,
    );
    const items = raw?.items ?? raw?.list ?? [];
    return {
      installationId: raw?.installationId ?? installationId,
      currentVersion: raw?.currentVersion ?? '',
      items,
      list: items,
      total: raw?.total ?? items.length,
    };
  },

  /** 对比同一安装实例两个修订的版本与配置差异。 */
  diffRevisions(
    installationId: string,
    from: number,
    to: number,
    signal?: AbortSignal,
  ): Promise<CapabilityInstallationRevisionDiff> {
    const params = new URLSearchParams({
      from: String(from),
      to: String(to),
    });
    return client.get<CapabilityInstallationRevisionDiff>(
      `/capability-installations/${encodeURIComponent(installationId)}/revisions/diff?${params.toString()}`,
      signal ? { signal } : undefined,
    );
  },

  /** 一键回滚至指定历史修订。 */
  rollback(
    installationId: string,
    payload: RollbackCapabilityInstallationPayload,
  ): Promise<CapabilityInstallationRollbackResult> {
    const trimmedReason = payload.reason?.trim();
    const body: RollbackCapabilityInstallationPayload = {
      targetRevision: payload.targetRevision,
      ...(trimmedReason ? { reason: trimmedReason } : {}),
    };
    return client.post<CapabilityInstallationRollbackResult>(
      `/capability-installations/${encodeURIComponent(installationId)}/rollback`,
      body,
    );
  },
};

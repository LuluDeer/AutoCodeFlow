/**
 * W4-9：变更账本前端契约（与后端 ChangeLedgerController `/change-ledger` 逐字段对齐）。
 *
 * baseURL 由 `client.ts` 的 axios 实例统一注入（`/api`），这里路径不再带 `/api` 前缀。
 */
import { client } from '../../api/client';

export type LedgerAssetType = 'kb_article' | 'system_config';
export type LedgerAction = 'create' | 'update' | 'rollback';

export interface DiffField {
  field: string;
  before: unknown;
  after: unknown;
  changeType: 'added' | 'removed' | 'changed';
}

export interface LedgerEntry {
  id: string;
  assetType: LedgerAssetType;
  assetId: string;
  assetVersion: number;
  action: LedgerAction;
  beforeSnapshot: Record<string, unknown> | null;
  afterSnapshot: Record<string, unknown> | null;
  diffFields: DiffField[];
  actorId: number | null;
  reason: string | null;
  rollbackOfId: string | null;
  rolledBackAt: string | null;
  rolledBackById: string | null;
  createdAt: string;
}

export interface LedgerListResult {
  items: LedgerEntry[];
  total: number;
  page: number;
  pageSize: number;
}

export interface LedgerListParams {
  assetType?: string;
  assetId?: string;
  action?: string;
  page?: number;
  pageSize?: number;
}

/** 409 `CHANGE_LEDGER_STATE_DIVERGED` 的安全元数据（仅版本/时间/标识，不含正文）。 */
export interface ChangeLedgerDriftParams {
  ledgerId?: string;
  assetId?: string;
  currentAssetVersion?: number | null;
  targetAssetVersion?: number | null;
  currentLedgerVersion?: number | null;
  currentUpdatedAt?: string | null;
  currentRolledBackAt?: string | null;
}

export const changeLedgerApi = {
  /** 分页列表（非管理员不可见系统配置类条目，后端收口）。 */
  list: (params: LedgerListParams) =>
    client.get<LedgerListResult>('/change-ledger', { params }),

  /** 单资产变更时间线（时间升序，含字段级 diff）。 */
  timeline: (assetType: string, assetId: string) =>
    client.get<LedgerEntry[]>(
      `/change-ledger/asset/${assetType}/${encodeURIComponent(assetId)}`,
    ),

  /** 条目详情。 */
  get: (id: string) => client.get<LedgerEntry>(`/change-ledger/${id}`),

  /** 回滚一条普通变更（漂移保护 / 敏感键白名单 / 并发防二次回滚）。 */
  rollback: (id: string, body: { reason?: string; allowDiverged?: boolean }) =>
    client.post<LedgerEntry>(`/change-ledger/${id}/rollback`, body),
};

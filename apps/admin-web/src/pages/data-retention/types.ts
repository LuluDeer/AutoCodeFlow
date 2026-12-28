/**
 * W16-1 数据保留前端契约类型（对齐后端 `modules/data-retention`）。
 *
 * 类型刻意放在页面目录而不是 `src/api`：`check-web-type-drift` 棘轮把
 * `src/api` 下的手写类型视为新欠账。
 */

export type LegalHoldSubjectType = 'data_class' | 'user' | 'task' | 'employee';
export type LegalHoldStatus = 'active' | 'released';

/** 保留策略视图（对齐 `RetentionPolicyViewDto`）。 */
export interface RetentionPolicy {
  id: string;
  dataClass: string;
  retentionDays: number;
  maxBytes: string | null;
  truncateColumns: string[];
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

/** 法律保留单视图（对齐 `LegalHoldViewDto`）。 */
export interface LegalHold {
  id: string;
  subjectType: LegalHoldSubjectType;
  subjectId: string;
  reason: string;
  status: LegalHoldStatus;
  createdByUserId: string;
  releasedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/** 单个数据类的扫描结果（对齐 `RetentionSweepClassResultDto`）。 */
export interface RetentionSweepClassResult {
  dataClass: string;
  deleted: number;
  skippedByHold: number;
  enabled: boolean;
  retentionDays: number | null;
  cutoff: string | null;
}

/** 扫描汇总（对齐 `RetentionSweepResultDto`）。 */
export interface RetentionSweepResult {
  dryRun: boolean;
  ranAt: string;
  results: RetentionSweepClassResult[];
  totalDeleted: number;
  totalSkippedByHold: number;
}

/** 更新保留策略请求体。 */
export interface UpsertRetentionPolicyPayload {
  retentionDays: number;
  maxBytes?: string | null;
  truncateColumns?: string[];
  enabled?: boolean;
}

/** 新建法律保留请求体。 */
export interface CreateLegalHoldPayload {
  subjectType: LegalHoldSubjectType;
  subjectId: string;
  reason: string;
}

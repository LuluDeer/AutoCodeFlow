import dayjs from 'dayjs';

import type {
  EvidencePackListItem,
  EvidencePackScopeType,
  EvidenceSectionHealth,
} from './types';

const UUID_SHAPE_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const USER_SCOPE_ID_RE = /^[a-zA-Z0-9._:@-]{1,128}$/;

export const DAY_MS = 86_400_000;
export const MAX_PERIOD_DAYS = 3650;
export const MIN_RETENTION_DAYS = 1;
export const MAX_RETENTION_DAYS = 3650;
export const DEFAULT_RETENTION_DAYS = 180;

export const SECTION_HEALTH_KEYS: ReadonlyArray<keyof EvidenceSectionHealth> = [
  'scopeMetadata',
  'sessions',
  'deliverables',
  'approvals',
  'auditEvents',
  'costSummary',
];

/** 将 64 位 SHA-256 指纹压缩为前 8 位 + 省略号 + 后 6 位，便于表格横向紧凑展示。 */
export function shortSha256(hash: string | null | undefined): string {
  const trimmed = (hash ?? '').trim();
  if (!trimmed) return '—';
  if (trimmed.length <= 16) return trimmed;
  return `${trimmed.slice(0, 8)}…${trimmed.slice(-6)}`;
}

/** 格式化规范化 JSON 字节数（B / KB / MB）。 */
export function formatPackBytes(bytes: number | null | undefined): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return `${Math.trunc(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  return `${(kb / 1024).toFixed(2)} MB`;
}

/** 与后端 `verifyIntegrity` 口径一致：retentionUntil 非空且晚于当前时刻即处于有效保留期内。 */
export function isRetentionActive(
  pack: Pick<EvidencePackListItem, 'retentionUntil'>,
  nowMs = Date.now(),
): boolean {
  if (!pack.retentionUntil) return false;
  const ts = new Date(pack.retentionUntil).getTime();
  return Number.isFinite(ts) && ts > nowMs;
}

/** 紧凑展示时间窗日期区间（完整时间由 tooltip 与详情抽屉呈现）。 */
export function formatPeriodWindow(start: string, end: string): string {
  const s = dayjs(start);
  const e = dayjs(end);
  if (!s.isValid() || !e.isValid()) return '—';
  return `${s.format('YYYY-MM-DD')} ~ ${e.format('YYYY-MM-DD')}`;
}

/** 与后端 `validateScopeId` 同口径：employee/project 需 UUID 形状，user 兼容数字 ID/UUID/安全用户名。 */
export function isValidScopeId(
  scopeType: EvidencePackScopeType,
  rawScopeId: string,
): boolean {
  const trimmed = (rawScopeId ?? '').trim();
  if (!trimmed || trimmed.length > 128) return false;
  if (scopeType === 'employee' || scopeType === 'project') {
    return UUID_SHAPE_RE.test(trimmed);
  }
  return (
    /^\d+$/.test(trimmed) ||
    UUID_SHAPE_RE.test(trimmed) ||
    USER_SCOPE_ID_RE.test(trimmed)
  );
}

/** 计算给定既有保留截止时刻距离今天所需的最小保留天数（封存不可缩短既有保留期）。 */
export function minSealRetentionDays(
  existingRetentionUntil: string | null,
  nowMs = Date.now(),
): number | null {
  if (!existingRetentionUntil) return null;
  const targetMs = new Date(existingRetentionUntil).getTime();
  if (!Number.isFinite(targetMs) || targetMs <= nowMs) return null;
  return Math.max(1, Math.ceil((targetMs - nowMs) / DAY_MS));
}

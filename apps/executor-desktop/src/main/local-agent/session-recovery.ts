/**
 * R397 DL-06：会话读面损坏投影。
 *
 * 纯函数层：把磁盘 JSON 解析失败 / 形状缺字段的会话收敛成一条**可见的错误行**，
 * 让列表与单会话读取都能给用户一个可删除/恢复的入口，而不是静默丢行。
 *
 * 安全口径：errorMessage / error / lastFailure.hint 都是固定模板或类型名，
 * 不包含原始 JSON、绝对路径或文件内容；id 只取文件名匹配白名单部分。
 */
import type { LocalSessionRecord } from './session-store';

/** 与 session-store 的 ID_PATTERN 同形；这里只读文件名，不参与写路径。 */
const ID_FROM_FILE = /^([A-Za-z0-9_-]{1,128})\.json$/;

export type ReadFailureKind = 'invalid_json' | 'missing_fields';

export interface SessionReadFailure {
  kind: ReadFailureKind;
  /** 可读的中文诊断；不暴露原始 JSON / 路径。 */
  detail: string;
}

/**
 * 主存记录扩展：错误行带 `readError=true`，`errorMessage` 为完整可读提示，
 * `error` 与 `lastFailure.hint` 使用既有 IPC 白名单字段把同一提示送到 UI。
 * status 用 `failed`（preload 的状态白名单无 `error`），UI 再按 lastFailure.code
 * + readError 展示专用徽标，避免引入新状态制造类型漂移。
 */
export type LocalSessionReadRow = LocalSessionRecord & {
  readError?: true;
  errorMessage?: string;
  deletedAt?: string;
};

export const SESSION_CORRUPT_TITLE = '读取失败';
export const SESSION_CORRUPT_MESSAGE = '该会话数据损坏';
export const SESSION_CORRUPT_HINT = '该文件无法读取，请删除后重试。原始内容和路径不会在此显示。';
/** 稳定标记：preload 白名单会透传 error 字段，UI 据此识别损坏行，不回显原始内容。 */
export const SESSION_CORRUPT_MARKER = 'local_agent_session_read_error';

/** 从文件名解析 id；不是合法会话文件名返回 null（如 index.json）。 */
export function sessionIdFromFileName(fileName: string): string | null {
  const match = ID_FROM_FILE.exec(fileName);
  return match ? match[1] : null;
}

/** 形状检查：与写入侧 normalizeLocalSession 的必填字段取交集。 */
export function hasRequiredSessionFields(raw: unknown): boolean {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const r = raw as Record<string, unknown>;
  return typeof r.id === 'string' && r.id.length > 0
    && typeof r.title === 'string'
    && typeof r.goal === 'string'
    && typeof r.status === 'string'
    && Array.isArray(r.steps)
    && Array.isArray(r.approvals);
}

/** 解析单个磁盘文件的内容；不接 fs，便于 selftest 与探针共用。 */
export function parseSessionText(text: string): unknown | SessionReadFailure {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return { kind: 'invalid_json', detail: '文件内容不是有效的 JSON' };
  }
}

function failureHint(failure: SessionReadFailure): string {
  const detail = failure.kind === 'invalid_json' ? failure.detail : '文件缺少会话必填字段';
  return `${SESSION_CORRUPT_MESSAGE}：${detail}。${SESSION_CORRUPT_HINT}`;
}

/**
 * 生成只读错误行：磁盘文件保留原样，行本身用文件名 id 便于后续 delete/purge。
 * `updatedAt` 取文件 mtime 的 ISO（外部注入），读不到时间就留空串，由 UI 回落。
 */
export function syntheticErrorRow(
  id: string,
  failure: SessionReadFailure,
  updatedAt = '',
  deletedAt?: string,
): LocalSessionReadRow {
  const message = failureHint(failure);
  const row: LocalSessionReadRow = {
    id,
    title: SESSION_CORRUPT_TITLE,
    goal: SESSION_CORRUPT_MESSAGE,
    workspaceRoot: '',
    status: 'failed',
    createdAt: updatedAt,
    updatedAt,
    model: 'unknown',
    steps: [],
    approvals: [],
    readError: true,
    errorMessage: message,
    error: SESSION_CORRUPT_MARKER,
    lastFailure: {
      code: 'unknown',
      stage: 'run',
      retryable: false,
      hint: SESSION_CORRUPT_HINT,
    },
  };
  if (deletedAt) row.deletedAt = deletedAt;
  return row;
}

/** 按读面错误行判定；非错误行恒 false。 */
export function isSessionReadError(row: LocalSessionReadRow | null | undefined): boolean {
  return row?.readError === true;
}

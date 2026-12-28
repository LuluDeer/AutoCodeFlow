/**
 * Wave 57 工作台「跨会话全文检索弹窗」（`GET /api/agent/session-query/search`）与
 * 「用户消息行内编辑并分叉编辑器」（BE-12 `POST /api/agent/plan-crew/sessions/:sessionId/edit-fork`）
 * 共享契约类型、边界常量与纯函数工具。
 *
 * 所有接口与联合类型集中定义于此，供 `src/api/sessionQuery.ts` 通过
 * `export type { ... }` 重导出，确保 `check-web-type-drift` 零新增漂移。
 */

/* ── Cross-Session Search (`GET /agent/session-query/search`) ──────────────── */

/** 对齐后端 `AGENT_STEP_ROLES`（`agent-step.entity.ts`）。 */
export const SESSION_QUERY_ROLES = ['system', 'user', 'assistant', 'tool'] as const;
export type SessionQueryStepRole = (typeof SESSION_QUERY_ROLES)[number];

/** 检索面板角色筛选芯片枚举。 */
export const SESSION_QUERY_FILTER_ROLES = ['all', 'user', 'assistant', 'tool'] as const;
export type SessionQueryRoleFilter = (typeof SESSION_QUERY_FILTER_ROLES)[number];

/** 对齐后端 `session-query.constants.ts`。 */
export const SESSION_QUERY_DEFAULT_LIMIT = 20;
export const SESSION_QUERY_MAX_LIMIT = 100;
export const SESSION_QUERY_MAX_QUERY_CHARS = 200;
export const SESSION_QUERY_MAX_TOOL_NAME_CHARS = 64;
export const SESSION_QUERY_SNIPPET_OPEN = '[[';
export const SESSION_QUERY_SNIPPET_CLOSE = ']]';

export interface SessionQuerySearchParams {
  q: string;
  role?: SessionQueryStepRole | 'all' | null;
  tool?: string | null;
  from?: string | null;
  to?: string | null;
  cursor?: string | null;
  limit?: number | null;
}

export interface SessionQueryItem {
  sessionId: string;
  seq: number;
  role: string;
  toolName: string | null;
  snippet: string;
  createdAt: string;
}

export interface SessionQueryResult {
  items: SessionQueryItem[];
  nextCursor: string | null;
  total?: number;
}

export interface SessionQuerySyncResult {
  sessionId: string;
  indexed: number;
  skipped: number;
}

export interface SessionQueryRequestOptions {
  signal?: AbortSignal;
  skipGlobalToast?: boolean;
}

export interface SnippetSegment {
  text: string;
  highlighted: boolean;
}

/* ── Edit-and-Fork (`POST /agent/plan-crew/sessions/:sessionId/edit-fork`) ─── */

/** 对齐 BE-12 `EditForkSessionDto` 字段上限。 */
export const EDIT_FORK_MAX_CONTENT_CHARS = 32_000;
export const EDIT_FORK_MAX_TITLE_CHARS = 255;

/** BE-12 严格白名单请求体（`forbidNonWhitelisted: true`，仅允许这三个字段）。 */
export interface EditForkSessionRequest {
  editStepSeq: number;
  editedContent: string;
  title?: string;
}

export interface EditForkBranchOrigin {
  parentSessionId: string;
  forkedAtStepSeq: number;
  siblingIndex: number;
}

export interface EditForkSessionResponse {
  forkedSessionId: string;
  parentSessionId: string;
  forkedAtStepSeq: number;
  siblingIndex: number;
  copiedStepsCount: number;
  appendedStepSeq: number;
  title: string;
  branchOrigin: EditForkBranchOrigin;
}

/* ── Component Props ───────────────────────────────────────────────────────── */

export interface CrossSessionSearchModalProps {
  open: boolean;
  onClose: () => void;
  onJumpToSessionStep: (sessionId: string, stepSeq: number) => void;
  /** 可选初始查询词（如从侧栏检索框带入）。 */
  initialQuery?: string;
  /** 当前活跃会话编号，用于在命中列表中标注「当前会话」。 */
  activeSessionId?: string | null;
  /** 可选会话标题映射表，命中卡片优先展示可读标题并附带短编号。 */
  sessionTitlesById?: Readonly<Record<string, string>>;
  /** 输入防抖毫秒数（默认 240ms；便于测试覆盖）。 */
  debounceMs?: number;
  /** 每页条数（默认 20，夹取至 1..100）。 */
  pageSize?: number;
}

export interface InlineUserMessageEditorProps {
  sessionId: string;
  stepSeq: number;
  initialContent: string;
  subsequentRepliesCount: number;
  onForked: (forkedSessionId: string, result?: EditForkSessionResponse) => void;
  onCancel?: () => void;
  /** 可选新分支标题覆盖（<= 255 字符；缺省由后端自动派生）。 */
  title?: string;
  /** 禁用编辑与提交（例如会话正在运行中）。 */
  disabled?: boolean;
  /**
   * 是否挂载即进入编辑态（默认 `true`，对齐 `WorkbenchTimeline` 按需替换正文气泡）。
   * 设为 `false` 时渲染紧凑触发按钮，点击后原地展开为编辑器。
   */
  defaultEditing?: boolean;
  /** 可选受控编辑态。 */
  editing?: boolean;
  onEditingChange?: (editing: boolean) => void;
}

/* ── Pure Helpers (XSS-safe highlighting, date bounds, ID formatting) ──────── */

function pushSegment(
  target: SnippetSegment[],
  text: string,
  highlighted: boolean,
): void {
  if (!text) return;
  const last = target[target.length - 1];
  if (last && last.highlighted === highlighted) {
    last.text += text;
  } else {
    target.push({ text, highlighted });
  }
}

function appendCaseInsensitiveMatches(
  target: SnippetSegment[],
  source: string,
  needleLower: string,
): void {
  if (!source) return;
  if (!needleLower) {
    pushSegment(target, source, false);
    return;
  }
  const sourceLower = source.toLowerCase();
  const needleLen = needleLower.length;
  let cursor = 0;
  while (cursor < source.length) {
    const idx = sourceLower.indexOf(needleLower, cursor);
    if (idx < 0) {
      pushSegment(target, source.slice(cursor), false);
      break;
    }
    if (idx > cursor) {
      pushSegment(target, source.slice(cursor, idx), false);
    }
    pushSegment(target, source.slice(idx, idx + needleLen), true);
    cursor = idx + needleLen;
  }
}

/**
 * XSS-safe 纯文本片段切分器（零 HTML 拼接、绝不依赖 `dangerouslySetInnerHTML`）。
 *
 * 后端 `buildSessionSnippet` 会用 `[[...]]` 标出首个命中词；为避免误伤代码/Shell
 * 正文里原本的 `[[ -f deploy.sh ]]` 语法，当传入非空 `query` 时：
 * - 若 `[[inner]]` 与裁剪后的 `query` 大小写无关相等，则剥离 `[[` `]]` 并高亮 `inner`；
 * - 否则保留原始 `[[inner]]` 文本，并对其内部做大小写无关的 `query` 高亮；
 * - 普通文本段同样按 `query` 做大小写无关高亮，覆盖同一片段内的多次命中与无标记片段。
 * 当 `query` 为空时，直接按后端 `[[...]]` 标记切分高亮。
 */
export function splitHighlightedSnippet(
  snippet: string,
  query?: string | null,
): SnippetSegment[] {
  const raw = typeof snippet === 'string' ? snippet : '';
  if (!raw) return [];

  const normalizedQuery =
    typeof query === 'string'
      ? query.trim().slice(0, SESSION_QUERY_MAX_QUERY_CHARS)
      : '';
  const needleLower = normalizedQuery.toLowerCase();
  const open = SESSION_QUERY_SNIPPET_OPEN;
  const close = SESSION_QUERY_SNIPPET_CLOSE;

  const segments: SnippetSegment[] = [];
  let cursor = 0;

  while (cursor < raw.length) {
    const openIdx = raw.indexOf(open, cursor);
    if (openIdx < 0) {
      appendCaseInsensitiveMatches(segments, raw.slice(cursor), needleLower);
      break;
    }
    const closeIdx = raw.indexOf(close, openIdx + open.length);
    if (closeIdx < 0) {
      appendCaseInsensitiveMatches(segments, raw.slice(cursor), needleLower);
      break;
    }

    if (openIdx > cursor) {
      appendCaseInsensitiveMatches(segments, raw.slice(cursor, openIdx), needleLower);
    }

    const inner = raw.slice(openIdx + open.length, closeIdx);
    const isServerMarker =
      inner.length > 0 &&
      (needleLower.length === 0 || inner.toLowerCase() === needleLower);

    if (isServerMarker) {
      pushSegment(segments, inner, true);
    } else {
      const literal = raw.slice(openIdx, closeIdx + close.length);
      appendCaseInsensitiveMatches(segments, literal, needleLower);
    }

    cursor = closeIdx + close.length;
  }

  return segments;
}

const DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * 将日期输入（`YYYY-MM-DD` 或完整 ISO 字符串）转为后端 `from` / `to` 所需的 ISO 8601 字符串。
 * 日期-only 值按本地时区日边界展开：`start` → 00:00:00.000，`end` → 23:59:59.999。
 */
export function dateInputToIsoBound(
  value: string | null | undefined,
  boundary: 'start' | 'end',
): string | null {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (!trimmed) return null;

  const dateOnly = DATE_ONLY_RE.exec(trimmed);
  if (dateOnly) {
    const year = Number(dateOnly[1]);
    const month = Number(dateOnly[2]);
    const day = Number(dateOnly[3]);
    const date =
      boundary === 'start'
        ? new Date(year, month - 1, day, 0, 0, 0, 0)
        : new Date(year, month - 1, day, 23, 59, 59, 999);
    if (
      date.getFullYear() !== year ||
      date.getMonth() !== month - 1 ||
      date.getDate() !== day
    ) {
      return null;
    }
    return date.toISOString();
  }

  const parsed = new Date(trimmed);
  return Number.isFinite(parsed.getTime()) ? parsed.toISOString() : null;
}

/** 校验时间范围是否倒置（`from > to`），便于前端前置拦截无效 400 请求。 */
export function isDateRangeInverted(
  fromValue: string | null | undefined,
  toValue: string | null | undefined,
): boolean {
  const fromIso = dateInputToIsoBound(fromValue, 'start');
  const toIso = dateInputToIsoBound(toValue, 'end');
  if (!fromIso || !toIso) return false;
  return new Date(fromIso).getTime() > new Date(toIso).getTime();
}

/** 将长会话 UUID 截断为可读短编号（前 8 位）。 */
export function shortSessionId(sessionId: string | null | undefined): string {
  const trimmed = typeof sessionId === 'string' ? sessionId.trim() : '';
  if (!trimmed) return '--------';
  return trimmed.length > 10 ? trimmed.slice(0, 8) : trimmed;
}

/**
 * C3（Wave 28）员工会话标题 —— 渲染层纯函数（重命名草稿校验 + 响应归一 + 列表行更新）。
 *
 * 分工：
 *  - 本模块只做**纯**判断与数据整形，不发请求（请求在 `api.ts`，状态在
 *    `useEmployeeDesk.ts`），因此可被 selftest 直接断言；
 *  - 校验口径与主进程 `employee-session-title.ts` 逐字一致（trim → 非空 →
 *    双向 255）——渲染层先拒可以在 UI 上禁用保存，主进程再拒是最后一道闸；
 *  - 响应归一不伪造标题：坏形状返回 null，由调用方报「响应格式异常」。
 */
import { tSessionTitle } from './session-title-texts';
import type { EmployeeSessionItemView } from './model';

/** 与后端 SetSessionTitleDto @MaxLength(255) / 主进程常量同源。 */
export const EMPLOYEE_SESSION_TITLE_MAX = 255;

/** 后端 `SessionTitleView` 归一后的客户端形状。 */
export interface EmployeeSessionTitleView {
  title: string | null;
  titleSource: string | null;
  titleGeneratedAt: string | null;
}

/** 重命名草稿的校验结果（UI 依据它禁用「保存」并给出提示）。 */
export interface EmployeeSessionTitleDraft {
  /** trim 后准备提交的标题。 */
  title: string;
  /** 是否为空（只有空白）。 */
  empty: boolean;
  /** 是否超出上限（UTF-16 单元与码点两种口径任一超限即算超）。 */
  tooLong: boolean;
  /** trim 后长度（用于「N/255」计数，按码点算，与后端 service 口径一致）。 */
  length: number;
  /** 可以提交（非空、不超限）。 */
  valid: boolean;
  /** 不可提交时的人话提示；可提交时为 null。 */
  hint: string | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function charCountOf(value: string): number {
  return Array.from(value).length;
}

/**
 * 重命名草稿校验：trim → 空 → 双向 255。
 * 超限判定**同时**看 UTF-16 单元与码点：DTO 的 `@MaxLength(255)` 数单元，
 * service 的 `Array.from(...).length` 数码点；只按一种算会出现「UI 放行、
 * 服务端 400」或「服务端放行、UI 误拒」。
 */
export function validateSessionTitleDraft(raw: unknown): EmployeeSessionTitleDraft {
  const text = typeof raw === 'string' ? raw : '';
  const title = text.trim();
  const length = charCountOf(title);
  const empty = title.length === 0;
  const tooLong = title.length > EMPLOYEE_SESSION_TITLE_MAX || length > EMPLOYEE_SESSION_TITLE_MAX;
  const valid = !empty && !tooLong;
  const hint = empty
    ? tSessionTitle('title.empty')
    : tooLong
      ? tSessionTitle('title.tooLong', EMPLOYEE_SESSION_TITLE_MAX)
      : null;
  return { title, empty, tooLong, length, valid, hint };
}

/** 「N/255」计数文案（按码点）。 */
export function sessionTitleCountText(length: number): string {
  return tSessionTitle('title.count', length, EMPLOYEE_SESSION_TITLE_MAX);
}

/**
 * 响应归一（`{title,titleSource,titleGeneratedAt}`）。
 * 两个关键键都不在 ⇒ null（调用方报格式异常，不伪造标题）。
 */
export function normalizeEmployeeSessionTitleView(
  raw: unknown,
): EmployeeSessionTitleView | null {
  if (!isRecord(raw)) return null;
  if (!('title' in raw) && !('titleSource' in raw)) return null;
  const title = typeof raw.title === 'string' ? raw.title.trim() : null;
  const source = typeof raw.titleSource === 'string' ? raw.titleSource.trim() : null;
  const generatedAt = raw.titleGeneratedAt;
  return {
    title: title ? title : null,
    titleSource: source ? source : null,
    titleGeneratedAt: typeof generatedAt === 'string' ? generatedAt : null,
  };
}

/** `titleSource === 'user'` = 用户手工命名（钉住，「重新生成」不显示）。 */
export function isManuallyNamedTitle(source: unknown): boolean {
  return typeof source === 'string' && source === 'user';
}

/**
 * 就地更新一条会话行的标题/来源（成功路径专用：失败时调用方不得调用本函数，
 * 从而保证「失败保留原值」）。未命中 sessionId 时原样返回（不新增行、不重排）。
 */
export function applySessionTitleToItems(
  items: readonly EmployeeSessionItemView[],
  sessionId: string,
  patch: { title: string | null; titleSource: string | null },
): EmployeeSessionItemView[] {
  return items.map((item) => {
    if (item.sessionId !== sessionId) return item;
    return {
      ...item,
      title: patch.title,
      ...(patch.titleSource ? { titleSource: patch.titleSource } : {}),
    };
  });
}

/** 列表里该会话的当前标题来源（找不到行时 null，UI 就不显示标记/按钮）。 */
export function sessionTitleSourceOf(
  items: readonly EmployeeSessionItemView[],
  sessionId: string | null,
): string | null {
  if (!sessionId) return null;
  const row = items.find((item) => item.sessionId === sessionId);
  return row?.titleSource ?? null;
}

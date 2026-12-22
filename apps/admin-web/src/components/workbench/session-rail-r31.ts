/**
 * R31 · 会话栏 kind 口径（R30 后端列表 DTO 已真实返回 kind）。
 *
 * 事实源：后端 `AGENT_SESSION_KINDS`（agent-session.entity.ts）中，
 * `GET /workbench/sessions` 的 SQL 只投影 chat / plan / sop_authoring
 * （workbench.module.ts listOwn 的 WHERE）；employee_chat 属于后端枚举里的
 * 交互式 kind，也是既有筛选项，一并保留。其余枚举值（ops_watch / incident /
 * sop_review / app_scaffold / employee_run）不会被这个列表端点返回，不做空选项。
 *
 * 旧数据/旧后端没有 kind：显示与筛选共用同一归一 → 'chat'，不再让旧数据在
 * 「对话」筛选下凭空消失（旧实现 `(item.kind ?? '') !== kind` 永远筛掉）。
 */
import type { WorkbenchSessionKind, WorkbenchSessionListItem } from '../../pages/workbench/types-public';

/** 有独立筛选项的真实 kind（顺序即下拉顺序）。 */
export const SESSION_KIND_VALUES = ['chat', 'sop_authoring', 'plan', 'employee_chat'] as const;
export type SessionKindValue = (typeof SESSION_KIND_VALUES)[number];

/** 筛选下拉的完整取值：`all` + 真实 kind。 */
export const SESSION_KIND_FILTERS = ['all', ...SESSION_KIND_VALUES] as const;
export type SessionKindFilter = (typeof SESSION_KIND_FILTERS)[number];

/**
 * 编译期覆盖守卫：`WorkbenchSessionKind` 的每个成员都必须在筛选项里。
 * 新增 kind 忘了补 SESSION_KIND_VALUES 时，这个 Record 会缺键 → tsc 报错。
 */
export const SESSION_KIND_COVERAGE: Record<WorkbenchSessionKind, SessionKindValue> = {
  chat: 'chat',
  sop_authoring: 'sop_authoring',
  plan: 'plan',
};

/** 行内展示与筛选共用的 kind 归一：缺失（旧数据）或空白回退 'chat'。 */
export function sessionKindOf(item: Pick<WorkbenchSessionListItem, 'kind'>): string {
  const kind = item.kind?.trim();
  return kind ? kind : 'chat';
}

/** 行内 kind 文案：已知 kind 走本地化，未知值原样回显。 */
export function kindLabel(t: (key: string) => string, kind: string): string {
  switch (kind) {
    case 'chat': return t('workbench.kind.chat');
    case 'sop_authoring': return t('workbench.kind.sop');
    case 'plan': return t('workbench.kind.plan');
    case 'employee_chat': return t('workbench.kind.employee');
    default: return kind;
  }
}

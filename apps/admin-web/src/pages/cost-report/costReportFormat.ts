import type { CostEventScope } from '../../api/employee-cost-events';
import type { operations } from '../../types/generated/api-types';

/**
 * 成本报表的纯展示助手（无 React 依赖，可独立单测）。
 *
 * 金额口径：后端 `employee_cost_event.amount_ru` 是 `numeric(18,4)`，接口以
 * number 下发 4 位小数的精确值。这里**固定显示 4 位小数**——不要二次四舍五入
 * 到 2 位：那会把 0.0001 量级的事件显示成 0.00，恰好抹掉「成本可见」要看的东西。
 */

/** RU 金额显示（4 位小数；非法/缺失回落到破折号，不伪造 0）。 */
export function formatAmountRu(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  return value.toFixed(4);
}

/**
 * 层级 → Tag 颜色（四值各自一色，与图表主色区分）。
 *
 * 为什么四色而不是「run 一个色、其余一个色」：迁移 371 之后 run 与 node_run 在
 * 同一张报表里并存，两者都表示「运行」却被涂成同色 ⇒ 人眼会把节点级成本当成
 * 运行级成本加总（这是本页最容易被误读的地方）。未知值回落蓝色。
 */
export function scopeTagColor(scope: CostEventScope | string): string {
  switch (scope) {
    case 'run':
      return 'purple';
    case 'node_run':
      return 'cyan';
    case 'assigned_employee':
      return 'gold';
    default:
      return 'blue';
  }
}

/**
 * 合法的记账层级闭集（与后端迁移 1790000000371 的 `chk_employee_cost_event_scope`
 * IN 列表逐字一致，顺序照抄）。
 *
 * 只写两值（work_item / run）会让「产物级」与「员工级」的成本事件**筛不出来**：
 * 后端四值都能写进表，前端下拉却只有两项 ⇒ 用户以为没记账，实际是有账查不到。
 */
export const COST_EVENT_SCOPES: readonly CostEventScope[] = [
  'work_item',
  'run',
  'node_run',
  'assigned_employee',
];

/** 时间窗跨度上限（天）——与后端 `employee-usage-window.util.ts` 的 `USAGE_MAX_SPAN_DAYS` 同口径。 */
export const COST_MAX_SPAN_DAYS = 366;

const DAY_MS = 24 * 60 * 60 * 1000;

const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * 日期选择器 → 后端可解析的 ISO 时刻。
 *
 * 字面日期按**闭上界**处理：`from` 落当天 00:00:00.000、`to` 落当天
 * 23:59:59.999 —— 与后端 `employee-usage-window.util.ts` 对字面日期的口径逐字一致。
 * 若 `to` 也取当天零点，「结束时间 = 今天」会把今天 00:00 之后的记录全丢掉
 * （2026-12-15 L4 实测：窗口 12-10~12-13 漏掉 12-13 06:00Z 那条事件）。
 */
export function toQueryBound(value: unknown, side: 'from' | 'to' = 'from'): string | undefined {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) return undefined;
  const parsed = new Date(raw);
  if (!Number.isFinite(parsed.getTime())) return undefined;
  if (side === 'to' && DATE_ONLY_RE.test(raw)) {
    return new Date(parsed.getTime() + DAY_MS - 1).toISOString();
  }
  return parsed.toISOString();
}

/** 筛选草稿（受控输入态；页面在「查询」时才把它并进实际请求参数）。 */
export interface CostFilterDraft {
  scope?: CostEventScope;
  scopeId: string;
  workItemId: string;
  /** 日期选择器的原始字符串（YYYY-MM-DD）；空串 = 不限。 */
  from: string;
  to: string;
}

/** 空草稿（重置按钮与首屏共用的同一份初值）。 */
export const EMPTY_FILTER_DRAFT: CostFilterDraft = {
  scope: undefined,
  scopeId: '',
  workItemId: '',
  from: '',
  to: '',
};

/**
 * 筛选草稿 → 请求参数（空串一律不下发，避免把 `scope=` 这类空值送到后端 400）。
 *
 * 返回类型从合同内联派生（`pages/` 不在 web-type-drift 扫描面，但仍守同一纪律：
 * 不手写后端字段镜像）。
 */
export function draftToFilter(
  draft: CostFilterDraft,
): NonNullable<
  operations['EmployeeCostEventController_summary']['parameters']['query']
> {
  const scopeId = draft.scopeId.trim();
  const workItemId = draft.workItemId.trim();
  const from = toQueryBound(draft.from, 'from');
  const to = toQueryBound(draft.to, 'to');
  return {
    ...(draft.scope ? { scope: draft.scope } : {}),
    ...(scopeId ? { scopeId } : {}),
    ...(workItemId ? { workItemId } : {}),
    ...(from ? { from } : {}),
    ...(to ? { to } : {}),
  };
}

/**
 * scope 下钻时需要同步清理的精确 ID 过滤（后端 `buildFilterSql` 把
 * `scope` / `scope_id` / `work_item_id` 作为独立 AND 条件，不自动归一）。
 *
 * · 下钻到 `run`：run 事件的 `work_item_id` 恒为 null，且未限定 scope 的
 *   `scopeId` 可能是工作项 UUID ⇒ 两个精确 ID 一律清空；
 * · 下钻到 `work_item`：若此前已下钻到别的 scope，旧 `scopeId` 属于旧层级
 *   ⇒ 清空；此前未选 scope 时保留 `scopeId`（与「清除下钻」只撤销 scope 的
 *   既有口径一致），`workItemId` 则对 work_item 事件始终合法，保留。
 */
export function scopeDrilldownResetIds(
  prevScope: CostEventScope | undefined,
  nextScope: CostEventScope,
): { clearScopeId: boolean; clearWorkItemId: boolean } {
  if (nextScope === 'run') return { clearScopeId: true, clearWorkItemId: true };
  return {
    clearScopeId: prevScope !== undefined && prevScope !== nextScope,
    clearWorkItemId: false,
  };
}

/**
 * 草稿窗口的前端预校验（纯函数，便于单测）。
 *
 * 后端对同样的两种情形返回 400 `VALIDATION_FAILED`（时间窗解析在
 * `employee-usage-window.util.ts`）。这里**不替代**后端判据，只是把「点查询 ⇒
 * 整页错误态」换成一次就地提示：用户改的是自己刚输入的两个日期，没必要为它
 * 丢掉已经渲染好的列表与汇总。
 *
 * 只在两侧都有值时才判 —— 单侧缺省的补齐（from=to-30d / to=now）由后端做，
 * 前端不复制那套默认值，否则两份默认窗迟早漂移。
 */
export function validateDraftWindow(
  draft: CostFilterDraft,
): 'fromAfterTo' | 'spanTooLong' | null {
  const from = toQueryBound(draft.from, 'from');
  const to = toQueryBound(draft.to, 'to');
  if (!from || !to) return null;
  const fromMs = Date.parse(from);
  const toMs = Date.parse(to);
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs)) return null;
  if (fromMs > toMs) return 'fromAfterTo';
  if (toMs - fromMs > COST_MAX_SPAN_DAYS * DAY_MS) return 'spanTooLong';
  return null;
}

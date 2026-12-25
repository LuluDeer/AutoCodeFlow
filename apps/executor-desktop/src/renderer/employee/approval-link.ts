/**
 * C6：工具调用 ↔ 审批单的**关联展示**（纯函数 + 局部双语文案）。
 *
 * ## 关联键是服务端给的，客户端只做查表
 *
 * 中台两侧本来就有同一个键：`AgentToolCallDto.approvalId`（语义逐字等于
 * `agent_approvals.approvalKey`）与审批行自己的 `approvalKey`。桌面此前把
 * `approvalId` 在白名单里丢了 ⇒ 员工无法回答「我批的那张单最后有没有真跑」。
 * 本模块只把「这条调用指的是哪张审批单」做成三态，**绝不按 `toolName` 猜配对**：
 * 同名调用是常见形态（中台实体注释专门解释了为什么不能靠 `(stepId, toolName)`
 * 推断），猜出来的关联比没有关联更坏。
 *
 * ## 三态（键存在但查不到 ≠ 没有键）
 *
 *  · `pending` / `history`——键命中本会话的待审批卡 / 审批历史行 ⇒ 渲染成可点跳转；
 *  · `none`——这一行**本来就没有**关联键（`approvalId` 为 null）；
 *  · `missing`——有键，但本会话视图里两处都查不到（跨会话/已被清理/拉取未到）⇒
 *    显示「未关联（审批单不在本会话）」。**不渲染死链**：`anchorId` 恒 null。
 *
 * 不碰 React / DOM / window：selftest 用裸 Node 逐值断言。
 */
import { resolveRendererLocale } from '../i18n';

export type ToolCallApprovalLinkState = 'pending' | 'history' | 'none' | 'missing';

type TextEntry = string | ((...args: (string | number | boolean)[]) => string);

const ZH = {
  'employee.approvalLink.label': (key: string | number | boolean) => `审批 ${key}`,
  'employee.approvalLink.none': '未关联',
  'employee.approvalLink.missing': '未关联（审批单不在本会话）',
  'employee.approvalLink.jumpPending': '跳到待审批单',
  'employee.approvalLink.jumpHistory': '跳到审批历史',
} satisfies Record<string, TextEntry>;

const EN: Record<keyof typeof ZH, TextEntry> = {
  'employee.approvalLink.label': (key: string | number | boolean) => `Approval ${key}`,
  'employee.approvalLink.none': 'Not linked',
  'employee.approvalLink.missing': 'Not linked (approval not in this session)',
  'employee.approvalLink.jumpPending': 'Jump to pending approval',
  'employee.approvalLink.jumpHistory': 'Jump to approval history',
};

export type ApprovalLinkTextKey = keyof typeof ZH;

export const APPROVAL_LINK_TEXTS = { zh: ZH, en: EN } as const;

/** 与 tEmployee 同口径：无 navigator 时按 zh。 */
export function tApprovalLink(
  key: ApprovalLinkTextKey,
  ...args: (string | number | boolean)[]
): string {
  let locale: 'zh' | 'en' = 'zh';
  try {
    locale = resolveRendererLocale(() => navigator.language);
  } catch {
    locale = 'zh';
  }
  const entry = APPROVAL_LINK_TEXTS[locale][key] as TextEntry;
  if (typeof entry === 'function') return entry(...args);
  return entry ?? key;
}

/**
 * 锚点 id：待审批卡与历史行**各用一个前缀**。
 *
 * 同一张单正常只会在其中一处出现（批过就离开待办），但刷新竞态下可能短暂同时在两处，
 * 前缀不同 ⇒ 不会出现重复 `id`（重复 id 是无效 HTML，跳转会随机落到第一个）。
 */
export function approvalPendingAnchorId(approvalKey: string): string {
  return `approval-pending-${approvalKey}`;
}

export function approvalHistoryAnchorId(approvalKey: string): string {
  return `approval-history-${approvalKey}`;
}

/**
 * 审批键的人读短形：`apr-<uuid>-<16hex>` 全长 40+ 字符，放进一行小字会挤掉工具名。
 * 短形只做展示，跳转与判等一律用原键。
 */
export function shortApprovalKey(approvalKey: string): string {
  const s = approvalKey.trim();
  if (s.length <= 14) return s;
  return `${s.slice(0, 4)}…${s.slice(-6)}`;
}

/** 本会话视图里「能跳到哪里」的索引：两个键集合（不改原数组、不排序）。 */
export interface ApprovalLinkIndex {
  pending: ReadonlySet<string>;
  history: ReadonlySet<string>;
}

/** 从两处行列表建索引；空/缺省 ⇒ 空集（不猜、不兜底）。 */
export function buildApprovalLinkIndex(input: {
  pendingKeys?: readonly string[] | null;
  historyKeys?: readonly string[] | null;
}): ApprovalLinkIndex {
  const clean = (keys?: readonly string[] | null): Set<string> => {
    const out = new Set<string>();
    for (const key of keys ?? []) {
      const s = typeof key === 'string' ? key.trim() : '';
      if (s) out.add(s);
    }
    return out;
  };
  return { pending: clean(input.pendingKeys), history: clean(input.historyKeys) };
}

export interface ToolCallApprovalLinkView {
  state: ToolCallApprovalLinkState;
  /** 归一后的关联键（空白→null）；`none` 时为 null。 */
  approvalId: string | null;
  /** 可跳转时的锚点 id；`none` / `missing` 恒 null（绝不渲染死链）。 */
  anchorId: string | null;
  /** 行内文案（已本地化，含短键）。 */
  label: string;
  /** 跳转目标的 title（不可跳转时为 null）。 */
  jumpTitle: string | null;
}

/**
 * 一条工具调用 → 关联展示。
 *
 * 先查待审批（同一张单在待办里时，跳待办比跳历史更可能是他想要的），再查历史；
 * 两处都没有 ⇒ `missing`（有键但查不到，和「没有键」分开说）。
 */
export function describeToolCallApprovalLink(input: {
  approvalId: string | null | undefined;
  index: ApprovalLinkIndex;
}): ToolCallApprovalLinkView {
  const raw = typeof input.approvalId === 'string' ? input.approvalId.trim() : '';
  if (!raw) {
    return {
      state: 'none',
      approvalId: null,
      anchorId: null,
      label: tApprovalLink('employee.approvalLink.none'),
      jumpTitle: null,
    };
  }
  const label = tApprovalLink('employee.approvalLink.label', shortApprovalKey(raw));
  if (input.index.pending.has(raw)) {
    return {
      state: 'pending',
      approvalId: raw,
      anchorId: approvalPendingAnchorId(raw),
      label,
      jumpTitle: tApprovalLink('employee.approvalLink.jumpPending'),
    };
  }
  if (input.index.history.has(raw)) {
    return {
      state: 'history',
      approvalId: raw,
      anchorId: approvalHistoryAnchorId(raw),
      label,
      jumpTitle: tApprovalLink('employee.approvalLink.jumpHistory'),
    };
  }
  return {
    state: 'missing',
    approvalId: raw,
    anchorId: null,
    label: tApprovalLink('employee.approvalLink.missing'),
    jumpTitle: null,
  };
}

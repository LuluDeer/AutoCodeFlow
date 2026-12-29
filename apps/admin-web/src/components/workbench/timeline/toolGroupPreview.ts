/**
 * R16 — 工具组折叠态「正在运行什么」摘要预览（纯逻辑）。
 *
 * 只从既有 ConsecutiveToolCallGroup 事实派生：
 * · 有 running / waiting 调用 → 只预览这些「正在运行」的调用（附所属分组头）；
 * · 全部空闲 → 预览每组末尾若干调用 + 分组头（不伪造进行中）；
 * · 高度估算把嵌套缩进（depth）计入：深度越大的行占位越大，超过有界高度即判定截断，
 *   TurnToolGroupCard 只在真被截断时显示展开箭头，预览容器内部滚动。
 */
import type { ConsecutiveToolCallGroup, ToolSemanticVerb } from '../TurnToolGroupCard';

export type ToolPreviewStatusKind = 'ok' | 'running' | 'waiting' | 'failed' | 'other';

export interface ToolGroupPreviewRow {
  key: string;
  /** 0 = 分组头，1 = 嵌套调用行。 */
  depth: number;
  kind: 'cluster' | 'call';
  verb: ToolSemanticVerb;
  label: string;
  argsPreview?: string;
  statusKind?: ToolPreviewStatusKind;
  /** 「正在运行什么」：running / waiting 才算。 */
  active?: boolean;
}

/** 折叠预览有界高度（px）。 */
export const TOOL_PREVIEW_MAX_HEIGHT_PX = 168;
/** 单行基础高度（px）。 */
export const TOOL_PREVIEW_ROW_HEIGHT_PX = 24;
/** 每级嵌套缩进（px）：同时用于行内缩进与高度估算。 */
export const TOOL_PREVIEW_INDENT_PX = 12;

export interface ToolGroupPreviewOptions {
  verbLabels: Record<ToolSemanticVerb, string>;
  classify: (status: string) => ToolPreviewStatusKind;
  /** 空闲态每组预览末尾几条调用（默认 2）。 */
  idleCallsPerGroup?: number;
}

/** 组装折叠态预览行：有进行中调用时只预览进行中项，否则预览每组末尾调用。 */
export function buildToolGroupPreview(
  groups: readonly ConsecutiveToolCallGroup[],
  options: ToolGroupPreviewOptions,
): ToolGroupPreviewRow[] {
  const rows: ToolGroupPreviewRow[] = [];
  const idleCallsPerGroup = options.idleCallsPerGroup ?? 2;
  const anyActive = groups.some((group) =>
    group.calls.some((call) => {
      const kind = options.classify(call.status);
      return kind === 'running' || kind === 'waiting';
    }),
  );
  for (const group of groups) {
    const activeCalls = group.calls.filter((call) => {
      const kind = options.classify(call.status);
      return kind === 'running' || kind === 'waiting';
    });
    if (anyActive && activeCalls.length === 0) continue;
    const highlighted = anyActive ? activeCalls : group.calls.slice(-idleCallsPerGroup);
    if (highlighted.length === 0) continue;
    rows.push({
      key: `cluster-${group.id}`,
      depth: 0,
      kind: 'cluster',
      verb: group.verb,
      label: anyActive
        ? `${options.verbLabels[group.verb]} · ${activeCalls.length}/${group.count}`
        : `${options.verbLabels[group.verb]} · ${group.count}`,
    });
    highlighted.forEach((call, idx) => {
      const statusKind = options.classify(call.status);
      const rowKey = call.id ?? call.callId ?? `${call.toolName}-${idx}`;
      rows.push({
        key: `call-${group.id}-${rowKey}`,
        depth: 1,
        kind: 'call',
        verb: group.verb,
        label: call.toolName,
        ...(call.argsPreview ? { argsPreview: call.argsPreview } : {}),
        statusKind,
        active: statusKind === 'running' || statusKind === 'waiting',
      });
    });
  }
  return rows;
}

/**
 * 折叠高度估算：基础行高 + 嵌套缩进权重。
 * 嵌套行（depth ≥ 1）既要留出缩进，也更易换行，按每级缩进追加占位计入。
 */
export function estimateToolPreviewHeight(rows: readonly ToolGroupPreviewRow[]): number {
  let total = 0;
  for (const row of rows) {
    total += TOOL_PREVIEW_ROW_HEIGHT_PX + Math.max(0, row.depth) * TOOL_PREVIEW_INDENT_PX;
  }
  return total;
}

/** 仅当估算高度超过有界高度时判定为截断（→ 显示展开箭头）。 */
export function isToolPreviewTruncated(
  rows: readonly ToolGroupPreviewRow[],
  maxHeightPx: number = TOOL_PREVIEW_MAX_HEIGHT_PX,
): boolean {
  return rows.length > 0 && estimateToolPreviewHeight(rows) > maxHeightPx;
}

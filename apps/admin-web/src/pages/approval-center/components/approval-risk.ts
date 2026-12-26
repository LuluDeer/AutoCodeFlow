import {
  analyzeApprovalRisk,
  type AnalyzeApprovalRiskInput,
  type ApprovalRiskLevel,
} from '../../../components/approvals/ApprovalRiskHighlightCard';
import type { ApprovalItem } from '../types';

const RISK_LEVEL_RANK: Record<ApprovalRiskLevel, number> = {
  low: 0,
  medium: 1,
  high: 2,
  critical: 3,
};

/**
 * 将审批中心跨源待办项映射为 ApprovalRiskHighlightCard 的输入契约。
 * resourceId 仅使用 entityId / id，避免与抽屉字段表中的 employeeId 文案重复渲染。
 */
export function buildApprovalRiskInput(
  item: ApprovalItem,
): AnalyzeApprovalRiskInput {
  const extended = item as ApprovalItem & {
    args?: Record<string, unknown> | string | null;
    command?: string | null;
  };
  const explicitCommand =
    typeof extended.command === 'string' && extended.command.trim()
      ? extended.command.trim()
      : null;
  return {
    toolName: item.title,
    command: explicitCommand ?? item.summary ?? null,
    args: extended.args ?? null,
    resourceKind: item.source,
    resourceId: item.entityId ?? item.id,
  };
}

/**
 * 从当前勾选的待办中挑选风险等级最高的高危/极高危条目，供审批中心顶部实时高亮。
 */
export function pickHighestRiskSelected(
  items: readonly ApprovalItem[],
): ApprovalItem | null {
  let winner: ApprovalItem | null = null;
  let bestRank = 0;
  let bestScore = -1;

  for (const item of items) {
    const analysis = analyzeApprovalRisk(buildApprovalRiskInput(item));
    const rank = RISK_LEVEL_RANK[analysis.level];
    if (rank < RISK_LEVEL_RANK.high) continue;
    if (rank > bestRank || (rank === bestRank && analysis.score > bestScore)) {
      winner = item;
      bestRank = rank;
      bestScore = analysis.score;
    }
  }

  return winner;
}

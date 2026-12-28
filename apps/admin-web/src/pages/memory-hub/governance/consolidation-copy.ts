/**
 * 记忆自动整合修订历史、分组 Diff 与原子回滚的双语文案字典。
 *
 * 自包含随 `useTranslation().i18n` 切换中英文，不改动全局 `locales/*` 或
 * `i18n/units.generated.ts`，保持 `i18n-source-guard` 零未登记键。
 */
import { useTranslation } from 'react-i18next';
import type {
  GovMemoryStatus,
  MemoryConsolidationOperationAction,
  MemoryConsolidationTriggerMode,
} from './types';

export type ConsolidationLang = 'zh' | 'en';

export interface ConsolidationCopy {
  entryButton: string;
  drawerTitle: string;
  drawerSubtitle: string;
  refreshBtn: string;
  dryRunBtn: string;
  runLiveBtn: string;
  runLiveConfirmTitle: string;
  runLiveConfirmDesc: string;
  dryRunResultMsg: (scanned: number, decayed: number, merged: number, archived: number) => string;
  liveRunResultMsg: (seq?: number) => string;
  filterTriggerPlaceholder: string;
  filterStatusPlaceholder: string;
  filterAll: string;
  filterActiveOnly: string;
  filterRolledBackOnly: string;
  triggerModes: Record<MemoryConsolidationTriggerMode, string>;
  colSeq: string;
  colTrigger: string;
  colAffected: string;
  colBreakdown: string;
  colStatus: string;
  colCreatedAt: string;
  colActions: string;
  statusActive: string;
  statusRolledBack: string;
  rolledBackMeta: (at: string, userId: number | null) => string;
  viewDiffBtn: string;
  rollbackBtn: string;
  rollbackConfirmTitle: (seq: number) => string;
  rollbackConfirmDesc: (affectedCount: number) => string;
  rollbackOk: string;
  rollbackCancel: string;
  rollbackSuccessMsg: (seq: number, restored: number, skipped: number) => string;
  emptyRevisions: string;
  diffSectionTitle: (seq: number) => string;
  diffSelectHint: string;
  diffEmptyGroup: string;
  diffGroupLabels: Record<MemoryConsolidationOperationAction, string>;
  diffBeforeLabel: string;
  diffAfterLabel: string;
  diffStatusField: string;
  diffVitalityField: string;
  diffSupersededByField: string;
  diffKeepTargetLabel: string;
  diffSimilarityLabel: (pct: number) => string;
  diffConfidenceLabel: (val: number) => string;
  diffIdleDaysLabel: (days: number) => string;
  diffScannedMeta: (scanned: number, ops: number, activeBefore: number, activeAfter: number) => string;
  diffActorLabel: (userId: number | null) => string;
  memoryStatusLabels: Record<GovMemoryStatus, string>;
  loadFailed: string;
  diffLoadFailed: string;
  rollbackFailed: string;
}

const CONSOLIDATION_COPY: Record<ConsolidationLang, ConsolidationCopy> = {
  zh: {
    entryButton: '整合修订与回滚',
    drawerTitle: '记忆整合修订历史与原子回滚',
    drawerSubtitle: '审计每次自动/手动记忆整合的变更前/后 Diff，并支持事务内一键原子回滚',
    refreshBtn: '刷新',
    dryRunBtn: '模拟整合',
    runLiveBtn: '立即整合',
    runLiveConfirmTitle: '确认执行真实记忆整合？',
    runLiveConfirmDesc: '将按当前阈值执行衰减、归档、近重复合并与闲置 GC，并自动落盘一条可回滚修订。',
    dryRunResultMsg: (scanned, decayed, merged, archived) =>
      `模拟完成：扫描 ${scanned} 条 · 衰减 ${decayed} · 合并 ${merged} · 归档 ${archived}`,
    liveRunResultMsg: (seq) =>
      seq != null ? `整合完成并记录修订 #${seq}` : '整合完成',
    filterTriggerPlaceholder: '触发方式',
    filterStatusPlaceholder: '修订状态',
    filterAll: '全部',
    filterActiveOnly: '未回滚',
    filterRolledBackOnly: '已回滚',
    triggerModes: {
      cron: '定时巡检 (cron)',
      manual: '手动运行 (manual)',
    },
    colSeq: '修订号',
    colTrigger: '触发来源',
    colAffected: '影响记忆数',
    colBreakdown: '操作摘要',
    colStatus: '状态',
    colCreatedAt: '执行时间',
    colActions: '操作',
    statusActive: '生效中',
    statusRolledBack: '已回滚',
    rolledBackMeta: (at, userId) =>
      userId != null ? `已于 ${at} 由管理员 #${userId} 回滚` : `已于 ${at} 回滚`,
    viewDiffBtn: '查看 Diff',
    rollbackBtn: '原子回滚',
    rollbackConfirmTitle: (seq) => `确认原子回滚修订 #${seq}？`,
    rollbackConfirmDesc: (affectedCount) =>
      `将在单次数据库事务内把受影响的 ${affectedCount} 条记忆恢复至变更前状态与活力值；回滚后不可重复执行。`,
    rollbackOk: '确认回滚',
    rollbackCancel: '取消',
    rollbackSuccessMsg: (seq, restored, skipped) =>
      skipped > 0
        ? `修订 #${seq} 已回滚：恢复 ${restored} 条，跳过已删除 ${skipped} 条`
        : `修订 #${seq} 已原子回滚，共恢复 ${restored} 条记忆`,
    emptyRevisions: '暂无持久化记忆整合修订记录',
    diffSectionTitle: (seq) => `修订 #${seq} 变更前 / 后分组 Diff`,
    diffSelectHint: '从上方列表点击任意修订的「查看 Diff」，检查 merged / decayed / archived / gc 变更明细。',
    diffEmptyGroup: '本分类无变更操作',
    diffGroupLabels: {
      merged: '近重复合并 (merged)',
      decayed: '活力衰减 (decayed)',
      archived: '低活力归档 (archived)',
      gc: '低置信闲置 GC (gc)',
    },
    diffBeforeLabel: '变更前 (Before)',
    diffAfterLabel: '变更后 (After)',
    diffStatusField: '状态',
    diffVitalityField: '活力',
    diffSupersededByField: '归并目标',
    diffKeepTargetLabel: '保留方记忆',
    diffSimilarityLabel: (pct) => `相似度 ${pct}%`,
    diffConfidenceLabel: (val) => `置信度 ${val}`,
    diffIdleDaysLabel: (days) => `闲置 ${days} 天`,
    diffScannedMeta: (scanned, ops, activeBefore, activeAfter) =>
      `扫描 ${scanned} 条 · 操作 ${ops} 次 · 活跃记忆 ${activeBefore} → ${activeAfter}`,
    diffActorLabel: (userId) => (userId != null ? `操作人 #${userId}` : '系统定时任务'),
    memoryStatusLabels: {
      active: '正常',
      superseded: '已合并',
      archived: '已归档',
      pending_review: '待审',
    },
    loadFailed: '加载记忆整合修订列表失败',
    diffLoadFailed: '加载修订 Diff 失败',
    rollbackFailed: '原子回滚失败',
  },
  en: {
    entryButton: 'Consolidation Revisions',
    drawerTitle: 'Memory Consolidation Revisions & Atomic Rollback',
    drawerSubtitle: 'Inspect grouped before/after diffs for every consolidation run and roll back atomically',
    refreshBtn: 'Refresh',
    dryRunBtn: 'Dry Run',
    runLiveBtn: 'Run Consolidate',
    runLiveConfirmTitle: 'Run live memory consolidation?',
    runLiveConfirmDesc:
      'Executes decay, low-vitality archive, near-duplicate merge & idle GC under current thresholds and records a rollbackable revision.',
    dryRunResultMsg: (scanned, decayed, merged, archived) =>
      `Dry run: scanned ${scanned} · decayed ${decayed} · merged ${merged} · archived ${archived}`,
    liveRunResultMsg: (seq) =>
      seq != null ? `Consolidation complete (Revision #${seq})` : 'Consolidation complete',
    filterTriggerPlaceholder: 'Trigger mode',
    filterStatusPlaceholder: 'Revision state',
    filterAll: 'All',
    filterActiveOnly: 'Not rolled back',
    filterRolledBackOnly: 'Rolled back',
    triggerModes: {
      cron: 'Scheduled (cron)',
      manual: 'Manual',
    },
    colSeq: 'Revision',
    colTrigger: 'Trigger',
    colAffected: 'Affected',
    colBreakdown: 'Breakdown',
    colStatus: 'State',
    colCreatedAt: 'Created At',
    colActions: 'Actions',
    statusActive: 'Active',
    statusRolledBack: 'Rolled Back',
    rolledBackMeta: (at, userId) =>
      userId != null ? `Rolled back at ${at} by admin #${userId}` : `Rolled back at ${at}`,
    viewDiffBtn: 'View Diff',
    rollbackBtn: 'Atomic Rollback',
    rollbackConfirmTitle: (seq) => `Atomically roll back revision #${seq}?`,
    rollbackConfirmDesc: (affectedCount) =>
      `Restores all ${affectedCount} affected memory rows to their pre-consolidation status and vitality inside a single DB transaction. Idempotent — cannot run twice.`,
    rollbackOk: 'Roll Back',
    rollbackCancel: 'Cancel',
    rollbackSuccessMsg: (seq, restored, skipped) =>
      skipped > 0
        ? `Revision #${seq} rolled back: restored ${restored}, skipped ${skipped} missing row(s)`
        : `Revision #${seq} atomically rolled back (${restored} memory row(s) restored)`,
    emptyRevisions: 'No persisted memory consolidation revisions yet',
    diffSectionTitle: (seq) => `Revision #${seq} Grouped Before / After Diff`,
    diffSelectHint:
      'Select "View Diff" on any revision above to inspect merged / decayed / archived / gc before/after snapshots.',
    diffEmptyGroup: 'No operations in this group',
    diffGroupLabels: {
      merged: 'Merged',
      decayed: 'Decayed',
      archived: 'Archived',
      gc: 'Idle GC',
    },
    diffBeforeLabel: 'Before',
    diffAfterLabel: 'After',
    diffStatusField: 'Status',
    diffVitalityField: 'Vitality',
    diffSupersededByField: 'Superseded By',
    diffKeepTargetLabel: 'Kept memory',
    diffSimilarityLabel: (pct) => `Similarity ${pct}%`,
    diffConfidenceLabel: (val) => `Confidence ${val}`,
    diffIdleDaysLabel: (days) => `Idle ${days}d`,
    diffScannedMeta: (scanned, ops, activeBefore, activeAfter) =>
      `Scanned ${scanned} · ${ops} op(s) · Active ${activeBefore} → ${activeAfter}`,
    diffActorLabel: (userId) => (userId != null ? `Admin #${userId}` : 'Scheduled Cron'),
    memoryStatusLabels: {
      active: 'Active',
      superseded: 'Superseded',
      archived: 'Archived',
      pending_review: 'Pending review',
    },
    loadFailed: 'Failed to load consolidation revisions',
    diffLoadFailed: 'Failed to load revision diff',
    rollbackFailed: 'Atomic rollback failed',
  },
};

export function resolveConsolidationLang(language?: string): ConsolidationLang {
  return language?.toLowerCase().startsWith('en') ? 'en' : 'zh';
}

export function useConsolidationCopy(): ConsolidationCopy {
  const { i18n } = useTranslation();
  return CONSOLIDATION_COPY[resolveConsolidationLang(i18n.resolvedLanguage ?? i18n.language)];
}

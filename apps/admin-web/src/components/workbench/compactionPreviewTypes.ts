/**
 * 上下文压缩预览与步骤固定（Step-Pin）契约类型定义。
 *
 * 类型集中定义于工作台组件目录，由 `src/api/compactionPreview.ts` 通过
 * `export type { ... }` 重导出，保持 `check-web-type-drift` 零新增漂移。
 */

export const COMPACTION_KEEP_RECENT_MIN = 2;
export const COMPACTION_KEEP_RECENT_MAX = 24;
export const COMPACTION_KEEP_RECENT_DEFAULT = 8;

export const COMPACTION_DISPOSITIONS = [
  'keep_pinned',
  'keep_recent',
  'summarize',
  'drop_redundant',
] as const;

export type CompactionStepDisposition = (typeof COMPACTION_DISPOSITIONS)[number];

export type CompactionStepFilter = 'all' | CompactionStepDisposition;

export interface CompactionPreviewStep {
  stepId: string;
  seq: number;
  role: string;
  kind: string;
  preview: string;
  estimatedTokens: number;
  pinned: boolean;
  disposition: CompactionStepDisposition;
}

export interface CompactionPreviewResponse {
  sessionId: string;
  totalSteps: number;
  estimatedTokensBefore: number;
  estimatedTokensAfter: number;
  estimatedSavedTokens: number;
  estimatedSavingsPct: number;
  pinnedStepIds: string[];
  steps: CompactionPreviewStep[];
}

export interface UpdateCompactionPinsPayload {
  pinnedStepIds: string[];
}

export interface UpdateCompactionPinsResponse {
  sessionId: string;
  pinnedStepIds: string[];
}

export interface ApplyCompactionPayload {
  keepRecentSteps?: number;
  dryRun?: boolean;
}

export interface ApplyCompactionResponse {
  sessionId: string;
  dryRun: boolean;
  summarizedStepCount: number;
  keptStepCount: number;
  estimatedSavedTokens: number;
  summaryStepId: string | null;
}

export interface CompactionPreviewModalProps {
  /** 是否打开弹窗。 */
  open: boolean;
  /** 目标会话 ID；为空时展示提示并禁用操作。 */
  sessionId: string | null | undefined;
  /** 可选会话标题，用于头部副标题提示。 */
  sessionTitle?: string | null;
  /** 当前回合是否正在运行（运行中禁止执行写库压缩，仅可预览与固定）。 */
  running?: boolean;
  /** 初始保留近期步数（默认 8，合法区间 2..24）。 */
  defaultKeepRecentSteps?: number;
  /** 关闭弹窗回调。 */
  onClose: () => void;
  /** 执行真实压缩（dryRun: false）成功后通知宿主刷新会话与上下文仪表盘。 */
  onCompacted?: (result: ApplyCompactionResponse) => void;
}

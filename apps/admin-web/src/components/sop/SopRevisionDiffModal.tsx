// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1908 > 900、SopRevisionDiffModal@L652 函数体 1405 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Badge,
  Button,
  Empty,
  Modal,
  Segmented,
  Select,
  Space,
  Spin,
  Table,
  Tag,
  Tooltip,
  Typography,
  theme,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import {
  AuditOutlined,
  CheckOutlined,
  CopyOutlined,
  DiffOutlined,
  DownOutlined,
  ExclamationCircleFilled,
  InfoCircleFilled,
  ReloadOutlined,
  SafetyCertificateOutlined,
  SwapOutlined,
  UpOutlined,
  WarningFilled,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { fetchSopRevisionDiff, previewSopDiff } from '../../api/sopDiff';
import { sopsApi } from '../../api/sops';
import { FONT_STACKS } from '../../theme/tokens';
import { copyText } from '../../utils/clipboard';
import { formatDateTime } from '../../utils/timeFormat';
import { message } from '../../utils/toast';
import StateError from '../StateError';

const { Text } = Typography;

// ============================================================================
// Exported contract types (single source of truth; re-exported by api/sopDiff)
// ============================================================================

export type SopDiffRiskSeverity = 'high' | 'medium' | 'info';

export interface SopDiffRiskAlert {
  severity: SopDiffRiskSeverity;
  code: string;
  messageZh: string;
  messageEn: string;
}

export type SopFrontmatterDiffKind =
  | 'added'
  | 'removed'
  | 'changed'
  | 'modified'
  | (string & {});

export interface SopFrontmatterDiffItem {
  key: string;
  kind: SopFrontmatterDiffKind;
  before?: unknown;
  after?: unknown;
}

export type SopDiffLineType = 'context' | 'add' | 'remove';

export interface SopDiffLine {
  type: SopDiffLineType;
  text: string;
  baseLineNo?: number | null;
  targetLineNo?: number | null;
}

export interface SopDiffHunk {
  baseStart: number;
  targetStart: number;
  baseCount?: number;
  targetCount?: number;
  header?: string;
  lines: SopDiffLine[];
}

export interface SopDiffLineSummary {
  addedLines: number;
  removedLines: number;
  unchangedLines: number;
  hunks: SopDiffHunk[];
}

export interface SopDiffSideMeta {
  version?: string | null;
  label?: string | null;
  title?: string | null;
  slug?: string | null;
  contentHash?: string | null;
  publishedAt?: string | null;
  publishedBy?: string | null;
  changelog?: string | null;
  lineCount?: number | null;
  [key: string]: unknown;
}

export interface SopDiffResult {
  fromMeta?: SopDiffSideMeta | null;
  toMeta?: SopDiffSideMeta | null;
  frontmatterDiffs: SopFrontmatterDiffItem[];
  riskAlerts: SopDiffRiskAlert[];
  lineDiff: SopDiffLineSummary;
}

export interface SopRevisionDiffParams {
  fromVersion: string;
  toVersion: string;
}

export interface SopDiffPreviewPayload {
  baseMarkdown: string;
  targetMarkdown: string;
}

export interface SopDiffRequestOptions {
  signal?: AbortSignal;
  skipGlobalToast?: boolean;
}

export type SopDiffViewMode = 'unified' | 'split';

/** Compatible subset of `SopVersion` so callers can pass `versions` directly. */
export interface SopDiffVersionOption {
  version: string;
  publishedAt?: string | null;
  publishedBy?: string | null;
  changelog?: string | null;
  contentHash?: string | null;
}

export interface SopDiffDraftPreview {
  baseMarkdown: string;
  targetMarkdown: string;
  baseLabel?: string;
  targetLabel?: string;
}

export interface SopRevisionDiffModalProps {
  open: boolean;
  onClose: () => void;
  /** Target SOP ID for revision diff mode (`GET /api/sops/:sopId/diff`). */
  sopId?: string | null;
  /** Optional SOP slug badge in the modal header. */
  sopSlug?: string | null;
  /** Optional SOP title displayed next to the slug. */
  sopTitle?: string | null;
  /** Available published versions (compatible with `SopVersion[]`). */
  versions?: SopDiffVersionOption[];
  /** Initial source version (`fromVersion`). */
  initialFromVersion?: string | null;
  /** Initial target version (`toVersion`). */
  initialToVersion?: string | null;
  /** Draft preview mode (`POST /api/sops/diff-preview`). */
  draftPreview?: SopDiffDraftPreview | null;
  /** Initial diff rendering layout (default `'unified'`). */
  defaultViewMode?: SopDiffViewMode;
}

// ============================================================================
// Bilingual copy dictionary (self-contained; zero unregistered global i18n keys)
// ============================================================================

interface CopyBundle {
  modalTitle: string;
  draftPreviewBadge: string;
  fromVersionLabel: string;
  toVersionLabel: string;
  selectVersionPlaceholder: string;
  swapVersionsTip: string;
  refreshTip: string;
  closeBtn: string;
  baseFallback: string;
  draftFallback: string;
  unchangedLines: (n: number) => string;
  changeCounter: (current: number, total: number) => string;
  noChangesCounter: string;
  prevChange: string;
  nextChange: string;
  prevChangeTip: string;
  nextChangeTip: string;
  viewUnified: string;
  viewSplit: string;
  wrapLines: string;
  copyPatch: string;
  copied: string;
  copyFailed: string;
  loadingText: string;
  loadErrorTitle: string;
  needTwoVersionsTitle: string;
  sameVersionNotice: string;
  securityAuditTitle: string;
  securityHighSummary: (n: number) => string;
  securityMediumSummary: (n: number) => string;
  securityInfoSummary: (n: number) => string;
  securityCleanTag: string;
  riskHighBadge: string;
  riskMediumBadge: string;
  riskInfoBadge: string;
  frontmatterTitle: string;
  frontmatterEmpty: string;
  colField: string;
  colChange: string;
  colBefore: string;
  colAfter: string;
  kindAdded: string;
  kindRemoved: string;
  kindChanged: string;
  codeViewportTitle: string;
  hunksCount: (hunks: number, changes: number) => string;
  noLineChanges: string;
  splitBaseHeader: (label: string) => string;
  splitTargetHeader: (label: string) => string;
}

const COPY: Record<'zh' | 'en', CopyBundle> = {
  zh: {
    modalTitle: 'SOP 版本对比与安全审计',
    draftPreviewBadge: '草稿对比预览',
    fromVersionLabel: '源版本',
    toVersionLabel: '目标版本',
    selectVersionPlaceholder: '选择版本',
    swapVersionsTip: '交换源版本与目标版本',
    refreshTip: '重新拉取对比结果',
    closeBtn: '关闭',
    baseFallback: '基准版本',
    draftFallback: '当前草稿',
    unchangedLines: (n) => `${n} 行未变更`,
    changeCounter: (cur, total) => `变更 ${cur} / ${total}`,
    noChangesCounter: '变更 0 / 0',
    prevChange: '上一处',
    nextChange: '下一处',
    prevChangeTip: '跳转到上一处变更',
    nextChangeTip: '跳转到下一处变更',
    viewUnified: 'Unified',
    viewSplit: 'Split',
    wrapLines: '自动换行',
    copyPatch: '复制补丁',
    copied: '已复制',
    copyFailed: '复制失败',
    loadingText: '正在计算版本差异与安全审计...',
    loadErrorTitle: '加载 SOP 版本对比失败',
    needTwoVersionsTitle: '至少需要 2 个已发布版本才能进行版本对比',
    sameVersionNotice: '源版本与目标版本相同，以下对比结果无差异。',
    securityAuditTitle: '安全变更审计告警',
    securityHighSummary: (n) => `检测到 ${n} 项高危安全变更，发布前请务必人工复核`,
    securityMediumSummary: (n) => `检测到 ${n} 项中危安全或权限变更提醒`,
    securityInfoSummary: (n) => `安全审计变更提示（${n} 项）`,
    securityCleanTag: '安全审计无风险告警',
    riskHighBadge: '高危',
    riskMediumBadge: '中危',
    riskInfoBadge: '提示',
    frontmatterTitle: 'Frontmatter 结构化变更',
    frontmatterEmpty: 'Frontmatter 无结构化字段变更',
    colField: '字段',
    colChange: '变更',
    colBefore: '原值',
    colAfter: '新值',
    kindAdded: '新增',
    kindRemoved: '移除',
    kindChanged: '修改',
    codeViewportTitle: 'Markdown 行级对比',
    hunksCount: (hunks, changes) => `${hunks} 个差异块 · ${changes} 处变更`,
    noLineChanges: '两个版本正文内容完全一致',
    splitBaseHeader: (label) => `源版本 · ${label}`,
    splitTargetHeader: (label) => `目标版本 · ${label}`,
  },
  en: {
    modalTitle: 'SOP Revision Diff & Security Audit',
    draftPreviewBadge: 'Draft Preview',
    fromVersionLabel: 'From',
    toVersionLabel: 'To',
    selectVersionPlaceholder: 'Select version',
    swapVersionsTip: 'Swap source and target versions',
    refreshTip: 'Refresh diff',
    closeBtn: 'Close',
    baseFallback: 'Base',
    draftFallback: 'Draft',
    unchangedLines: (n) => `${n} unchanged`,
    changeCounter: (cur, total) => `Change ${cur} / ${total}`,
    noChangesCounter: 'Change 0 / 0',
    prevChange: 'Prev',
    nextChange: 'Next',
    prevChangeTip: 'Jump to previous change',
    nextChangeTip: 'Jump to next change',
    viewUnified: 'Unified',
    viewSplit: 'Split',
    wrapLines: 'Wrap',
    copyPatch: 'Copy patch',
    copied: 'Copied',
    copyFailed: 'Copy failed',
    loadingText: 'Computing revision diff and security audit...',
    loadErrorTitle: 'Failed to load SOP revision diff',
    needTwoVersionsTitle: 'At least 2 published versions are required to compare revisions',
    sameVersionNotice: 'Source and target versions are identical.',
    securityAuditTitle: 'Security Audit Alerts',
    securityHighSummary: (n) =>
      `${n} high-risk security ${n === 1 ? 'change' : 'changes'} detected — manual review required before publish`,
    securityMediumSummary: (n) =>
      `${n} medium-risk security or permission ${n === 1 ? 'change' : 'changes'} detected`,
    securityInfoSummary: (n) =>
      `Security audit ${n === 1 ? 'note' : 'notes'} (${n})`,
    securityCleanTag: 'Security audit clean',
    riskHighBadge: 'HIGH',
    riskMediumBadge: 'MEDIUM',
    riskInfoBadge: 'INFO',
    frontmatterTitle: 'Frontmatter Changes',
    frontmatterEmpty: 'No structured frontmatter changes',
    colField: 'Field',
    colChange: 'Type',
    colBefore: 'Before',
    colAfter: 'After',
    kindAdded: 'Added',
    kindRemoved: 'Removed',
    kindChanged: 'Changed',
    codeViewportTitle: 'Markdown Line Diff',
    hunksCount: (hunks, changes) =>
      `${hunks} ${hunks === 1 ? 'hunk' : 'hunks'} · ${changes} ${changes === 1 ? 'change' : 'changes'}`,
    noLineChanges: 'No line-level differences between these revisions',
    splitBaseHeader: (label) => `Base · ${label}`,
    splitTargetHeader: (label) => `Target · ${label}`,
  },
};

// ============================================================================
// Internal helpers (kept unexported for react-refresh/only-export-components)
// ============================================================================

type TokenSet = ReturnType<typeof theme.useToken>['token'];

const SEVERITY_RANK: Record<SopDiffRiskSeverity, number> = {
  high: 0,
  medium: 1,
  info: 2,
};

interface NormalizedLine {
  type: SopDiffLineType;
  text: string;
  baseLineNo: number | null;
  targetLineNo: number | null;
  changeIndex: number | null;
  isFirstInChange: boolean;
}

interface UnifiedDisplayRow {
  kind: 'hunk' | 'line';
  key: string;
  hunkHeader?: string;
  line?: NormalizedLine;
}

interface SplitCell {
  kind: 'context' | 'remove' | 'add' | 'empty';
  lineNo: number | null;
  text: string;
}

interface SplitDisplayRow {
  kind: 'hunk' | 'pair';
  key: string;
  hunkHeader?: string;
  left?: SplitCell;
  right?: SplitCell;
  changeIndex: number | null;
  isFirstInChange: boolean;
}

interface BuiltDiffModel {
  unifiedRows: UnifiedDisplayRow[];
  splitRows: SplitDisplayRow[];
  totalChanges: number;
  hunkCount: number;
}

function buildDiffDisplayModel(hunks: SopDiffHunk[]): BuiltDiffModel {
  const unifiedRows: UnifiedDisplayRow[] = [];
  const splitRows: SplitDisplayRow[] = [];
  let nextChangeIndex = 0;

  hunks.forEach((hunk, hunkIdx) => {
    const rawLines = Array.isArray(hunk.lines) ? hunk.lines : [];
    const baseCount =
      typeof hunk.baseCount === 'number'
        ? hunk.baseCount
        : rawLines.filter((l) => l.type !== 'add').length;
    const targetCount =
      typeof hunk.targetCount === 'number'
        ? hunk.targetCount
        : rawLines.filter((l) => l.type !== 'remove').length;
    const hunkHeader =
      hunk.header || `@@ -${hunk.baseStart},${baseCount} +${hunk.targetStart},${targetCount} @@`;

    unifiedRows.push({
      kind: 'hunk',
      key: `u-hunk-${hunkIdx}`,
      hunkHeader,
    });
    splitRows.push({
      kind: 'hunk',
      key: `s-hunk-${hunkIdx}`,
      hunkHeader,
      changeIndex: null,
      isFirstInChange: false,
    });

    let runningBase = hunk.baseStart;
    let runningTarget = hunk.targetStart;
    let activeBlock: number | null = null;

    const normalized: NormalizedLine[] = rawLines.map((line) => {
      const explicitBase = typeof line.baseLineNo === 'number' ? line.baseLineNo : null;
      const explicitTarget = typeof line.targetLineNo === 'number' ? line.targetLineNo : null;
      let baseLineNo: number | null = null;
      let targetLineNo: number | null = null;

      if (line.type === 'context') {
        baseLineNo = explicitBase ?? runningBase;
        targetLineNo = explicitTarget ?? runningTarget;
        runningBase = baseLineNo + 1;
        runningTarget = targetLineNo + 1;
        activeBlock = null;
        return {
          type: 'context',
          text: line.text,
          baseLineNo,
          targetLineNo,
          changeIndex: null,
          isFirstInChange: false,
        };
      }

      const isFirst = activeBlock === null;
      if (isFirst) {
        activeBlock = nextChangeIndex;
        nextChangeIndex += 1;
      }

      if (line.type === 'remove') {
        baseLineNo = explicitBase ?? runningBase;
        runningBase = baseLineNo + 1;
      } else {
        targetLineNo = explicitTarget ?? runningTarget;
        runningTarget = targetLineNo + 1;
      }

      return {
        type: line.type,
        text: line.text,
        baseLineNo,
        targetLineNo,
        changeIndex: activeBlock,
        isFirstInChange: isFirst,
      };
    });

    // Unified rows
    normalized.forEach((line, lineIdx) => {
      unifiedRows.push({
        kind: 'line',
        key: `u-${hunkIdx}-${lineIdx}`,
        line,
      });
    });

    // Split rows: pair contiguous non-context blocks side-by-side
    let i = 0;
    let pairSeq = 0;
    while (i < normalized.length) {
      const cur = normalized[i];
      if (cur.type === 'context') {
        splitRows.push({
          kind: 'pair',
          key: `s-${hunkIdx}-${pairSeq++}`,
          left: { kind: 'context', lineNo: cur.baseLineNo, text: cur.text },
          right: { kind: 'context', lineNo: cur.targetLineNo, text: cur.text },
          changeIndex: null,
          isFirstInChange: false,
        });
        i += 1;
        continue;
      }

      const blockId = cur.changeIndex;
      const removals: NormalizedLine[] = [];
      const additions: NormalizedLine[] = [];
      while (i < normalized.length && normalized[i].changeIndex === blockId) {
        if (normalized[i].type === 'remove') {
          removals.push(normalized[i]);
        } else {
          additions.push(normalized[i]);
        }
        i += 1;
      }

      const maxLen = Math.max(removals.length, additions.length);
      for (let k = 0; k < maxLen; k += 1) {
        const rem = removals[k];
        const add = additions[k];
        splitRows.push({
          kind: 'pair',
          key: `s-${hunkIdx}-${pairSeq++}`,
          left: rem
            ? { kind: 'remove', lineNo: rem.baseLineNo, text: rem.text }
            : { kind: 'empty', lineNo: null, text: '' },
          right: add
            ? { kind: 'add', lineNo: add.targetLineNo, text: add.text }
            : { kind: 'empty', lineNo: null, text: '' },
          changeIndex: blockId,
          isFirstInChange: k === 0,
        });
      }
    }
  });

  return {
    unifiedRows,
    splitRows,
    totalChanges: nextChangeIndex,
    hunkCount: hunks.length,
  };
}

function buildUnifiedPatchText(
  result: SopDiffResult,
  fromLabel: string,
  toLabel: string,
): string {
  const out: string[] = [`--- ${fromLabel}`, `+++ ${toLabel}`];
  for (const hunk of result.lineDiff.hunks) {
    const lines = Array.isArray(hunk.lines) ? hunk.lines : [];
    const baseCount =
      typeof hunk.baseCount === 'number'
        ? hunk.baseCount
        : lines.filter((l) => l.type !== 'add').length;
    const targetCount =
      typeof hunk.targetCount === 'number'
        ? hunk.targetCount
        : lines.filter((l) => l.type !== 'remove').length;
    out.push(
      hunk.header || `@@ -${hunk.baseStart},${baseCount} +${hunk.targetStart},${targetCount} @@`,
    );
    for (const line of lines) {
      const prefix = line.type === 'add' ? '+' : line.type === 'remove' ? '-' : ' ';
      out.push(`${prefix}${line.text}`);
    }
  }
  return out.join('\n');
}

function normalizeFrontmatterKind(kind: SopFrontmatterDiffKind): 'added' | 'removed' | 'changed' {
  const k = String(kind).toLowerCase();
  if (k === 'added' || k === 'add') return 'added';
  if (k === 'removed' || k === 'remove' || k === 'deleted' || k === 'delete') return 'removed';
  return 'changed';
}

function formatFrontmatterValue(value: unknown): string {
  if (value === undefined) return '—';
  if (value === null) return 'null';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function pickDefaultVersionPair(
  versions: SopDiffVersionOption[],
  initialFrom?: string | null,
  initialTo?: string | null,
): { from: string; to: string } {
  if (initialFrom && initialTo) {
    return { from: initialFrom, to: initialTo };
  }
  if (versions.length >= 2) {
    const firstTs = versions[0].publishedAt ? Date.parse(versions[0].publishedAt) : Number.NaN;
    const secondTs = versions[1].publishedAt ? Date.parse(versions[1].publishedAt) : Number.NaN;
    const ascending =
      Number.isFinite(firstTs) && Number.isFinite(secondTs) && firstTs < secondTs;
    const defaultFrom = ascending
      ? versions[versions.length - 2].version
      : versions[1].version;
    const defaultTo = ascending
      ? versions[versions.length - 1].version
      : versions[0].version;
    return {
      from: initialFrom || defaultFrom,
      to: initialTo || defaultTo,
    };
  }
  if (versions.length === 1) {
    return {
      from: initialFrom || '',
      to: initialTo || versions[0].version,
    };
  }
  return {
    from: initialFrom || '',
    to: initialTo || '',
  };
}

function shortHash(hash?: string | null): string | null {
  if (!hash) return null;
  const trimmed = hash.trim();
  return trimmed.length > 10 ? trimmed.slice(0, 10) : trimmed;
}

function splitCellBg(kind: SplitCell['kind'], token: TokenSet): string {
  if (kind === 'add') return token.colorSuccessBg;
  if (kind === 'remove') return token.colorErrorBg;
  if (kind === 'empty') return token.colorFillQuaternary;
  return 'transparent';
}

interface FrontmatterTableRow extends SopFrontmatterDiffItem {
  __rowKey: string;
}

const FROM_SELECT_ID = 'sop-revision-diff-from-version';
const TO_SELECT_ID = 'sop-revision-diff-to-version';

// ============================================================================
// Component
// ============================================================================

export function SopRevisionDiffModal({
  open,
  onClose,
  sopId,
  sopSlug,
  sopTitle,
  versions: versionsProp,
  initialFromVersion,
  initialToVersion,
  draftPreview,
  defaultViewMode = 'unified',
}: SopRevisionDiffModalProps) {
  const { i18n } = useTranslation();
  const { token } = theme.useToken();
  const lang: 'zh' | 'en' = i18n.language?.toLowerCase().startsWith('zh') ? 'zh' : 'en';
  const copy = COPY[lang];

  const isDraftMode = Boolean(draftPreview);

  const [fetchedVersions, setFetchedVersions] = useState<SopDiffVersionOption[]>([]);
  const [versionsLoading, setVersionsLoading] = useState(false);

  const effectiveVersions = useMemo<SopDiffVersionOption[]>(() => {
    const baseList = versionsProp !== undefined ? versionsProp : fetchedVersions;
    const seen = new Set(baseList.map((v) => v.version));
    const extras: SopDiffVersionOption[] = [];
    if (initialFromVersion && !seen.has(initialFromVersion)) {
      seen.add(initialFromVersion);
      extras.push({ version: initialFromVersion });
    }
    if (initialToVersion && !seen.has(initialToVersion)) {
      seen.add(initialToVersion);
      extras.push({ version: initialToVersion });
    }
    return extras.length > 0 ? [...baseList, ...extras] : baseList;
  }, [versionsProp, fetchedVersions, initialFromVersion, initialToVersion]);

  const [fromVersion, setFromVersion] = useState<string>('');
  const [toVersion, setToVersion] = useState<string>('');
  const [viewMode, setViewMode] = useState<SopDiffViewMode>(defaultViewMode);
  const [wrapLines, setWrapLines] = useState(false);
  const [copied, setCopied] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [diffResult, setDiffResult] = useState<SopDiffResult | null>(null);
  const [activeChangeIndex, setActiveChangeIndex] = useState<number>(-1);

  const changeRowRefs = useRef<Map<number, HTMLTableRowElement>>(new Map());
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  // Auto-fetch published versions only when caller didn't pass `versions` prop
  useEffect(() => {
    if (!open || isDraftMode || !sopId || versionsProp !== undefined) {
      setVersionsLoading(false);
      return;
    }
    let cancelled = false;
    setVersionsLoading(true);
    void sopsApi
      .versions(sopId)
      .then((list) => {
        if (cancelled) return;
        setFetchedVersions(Array.isArray(list) ? list : []);
      })
      .catch(() => {
        if (cancelled) return;
        setFetchedVersions([]);
      })
      .finally(() => {
        if (!cancelled) setVersionsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, isDraftMode, sopId, versionsProp]);

  const versionsSignature = useMemo(
    () => effectiveVersions.map((v) => v.version).join('\u0000'),
    [effectiveVersions],
  );
  const effectiveVersionsRef = useRef(effectiveVersions);
  effectiveVersionsRef.current = effectiveVersions;

  // Reset view mode only when modal opens or defaultViewMode changes
  useEffect(() => {
    if (!open) return;
    setViewMode(defaultViewMode);
  }, [open, defaultViewMode]);

  // Initialize version selection when modal opens or target SOP / initial versions change
  useEffect(() => {
    if (!open || isDraftMode) return;
    const defaults = pickDefaultVersionPair(
      effectiveVersionsRef.current,
      initialFromVersion,
      initialToVersion,
    );
    setFromVersion(defaults.from);
    setToVersion(defaults.to);
  }, [open, isDraftMode, sopId, initialFromVersion, initialToVersion]);

  // Fill selection once async/prop version options arrive if not yet selected
  useEffect(() => {
    if (!open || isDraftMode || !versionsSignature) return;
    const list = effectiveVersionsRef.current;
    const defaults = pickDefaultVersionPair(list, initialFromVersion, initialToVersion);
    setFromVersion((prev) => (prev && list.some((v) => v.version === prev) ? prev : defaults.from));
    setToVersion((prev) => (prev && list.some((v) => v.version === prev) ? prev : defaults.to));
  }, [open, isDraftMode, versionsSignature, initialFromVersion, initialToVersion]);

  const draftBaseMarkdown = draftPreview?.baseMarkdown ?? '';
  const draftTargetMarkdown = draftPreview?.targetMarkdown ?? '';

  // Fetch diff payload (revision mode or draft preview mode) with AbortController
  useEffect(() => {
    if (!open) {
      setLoading(false);
      setError(null);
      setDiffResult(null);
      setActiveChangeIndex(-1);
      return;
    }

    if (isDraftMode) {
      const controller = new AbortController();
      setLoading(true);
      setError(null);
      void previewSopDiff(
        { baseMarkdown: draftBaseMarkdown, targetMarkdown: draftTargetMarkdown },
        { signal: controller.signal, skipGlobalToast: true },
      )
        .then((res) => {
          if (controller.signal.aborted) return;
          setDiffResult(res);
          setError(null);
        })
        .catch((err: unknown) => {
          if (controller.signal.aborted) return;
          setDiffResult(null);
          setError(err);
        })
        .finally(() => {
          if (!controller.signal.aborted) setLoading(false);
        });
      return () => {
        controller.abort();
      };
    }

    if (!sopId || !fromVersion || !toVersion) {
      setLoading(false);
      setDiffResult(null);
      setError(null);
      return;
    }

    const controller = new AbortController();
    setLoading(true);
    setError(null);
    void fetchSopRevisionDiff(
      sopId,
      { fromVersion, toVersion },
      { signal: controller.signal, skipGlobalToast: true },
    )
      .then((res) => {
        if (controller.signal.aborted) return;
        setDiffResult(res);
        setError(null);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setDiffResult(null);
        setError(err);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });

    return () => {
      controller.abort();
    };
  }, [
    open,
    isDraftMode,
    sopId,
    fromVersion,
    toVersion,
    draftBaseMarkdown,
    draftTargetMarkdown,
    reloadNonce,
  ]);

  const sortedRiskAlerts = useMemo<SopDiffRiskAlert[]>(() => {
    const raw = diffResult?.riskAlerts ?? [];
    return [...raw].sort(
      (a, b) => (SEVERITY_RANK[a.severity] ?? 9) - (SEVERITY_RANK[b.severity] ?? 9),
    );
  }, [diffResult?.riskAlerts]);

  const riskCounts = useMemo(() => {
    let high = 0;
    let medium = 0;
    let info = 0;
    for (const alert of sortedRiskAlerts) {
      if (alert.severity === 'high') high += 1;
      else if (alert.severity === 'medium') medium += 1;
      else info += 1;
    }
    return { high, medium, info };
  }, [sortedRiskAlerts]);

  const diffModel = useMemo<BuiltDiffModel>(() => {
    const hunks = diffResult?.lineDiff?.hunks ?? [];
    return buildDiffDisplayModel(hunks);
  }, [diffResult?.lineDiff?.hunks]);

  // Reset active change pointer whenever the diff model changes
  useEffect(() => {
    changeRowRefs.current.clear();
    setActiveChangeIndex(diffModel.totalChanges > 0 ? 0 : -1);
  }, [diffModel]);

  const jumpToChange = useCallback(
    (targetIndex: number) => {
      if (diffModel.totalChanges <= 0) return;
      const wrapped =
        ((targetIndex % diffModel.totalChanges) + diffModel.totalChanges) %
        diffModel.totalChanges;
      setActiveChangeIndex(wrapped);
      const rowEl = changeRowRefs.current.get(wrapped);
      if (rowEl && typeof rowEl.scrollIntoView === 'function') {
        rowEl.scrollIntoView({ block: 'center', behavior: 'smooth' });
      }
    },
    [diffModel.totalChanges],
  );

  const handlePrevChange = useCallback(() => {
    if (diffModel.totalChanges <= 0) return;
    const base = activeChangeIndex < 0 ? 0 : activeChangeIndex;
    jumpToChange(base - 1);
  }, [activeChangeIndex, diffModel.totalChanges, jumpToChange]);

  const handleNextChange = useCallback(() => {
    if (diffModel.totalChanges <= 0) return;
    const base = activeChangeIndex < 0 ? -1 : activeChangeIndex;
    jumpToChange(base + 1);
  }, [activeChangeIndex, diffModel.totalChanges, jumpToChange]);

  const handleSwapVersions = useCallback(() => {
    setFromVersion(toVersion);
    setToVersion(fromVersion);
  }, [fromVersion, toVersion]);

  const handleRefresh = useCallback(() => {
    setReloadNonce((n) => n + 1);
  }, []);

  const fromDisplayLabel = useMemo(() => {
    if (isDraftMode) {
      return (
        draftPreview?.baseLabel ||
        diffResult?.fromMeta?.label ||
        diffResult?.fromMeta?.version ||
        copy.baseFallback
      );
    }
    return diffResult?.fromMeta?.version || fromVersion || copy.baseFallback;
  }, [
    isDraftMode,
    draftPreview?.baseLabel,
    diffResult?.fromMeta?.label,
    diffResult?.fromMeta?.version,
    fromVersion,
    copy.baseFallback,
  ]);

  const toDisplayLabel = useMemo(() => {
    if (isDraftMode) {
      return (
        draftPreview?.targetLabel ||
        diffResult?.toMeta?.label ||
        diffResult?.toMeta?.version ||
        copy.draftFallback
      );
    }
    return diffResult?.toMeta?.version || toVersion || copy.draftFallback;
  }, [
    isDraftMode,
    draftPreview?.targetLabel,
    diffResult?.toMeta?.label,
    diffResult?.toMeta?.version,
    toVersion,
    copy.draftFallback,
  ]);

  const handleCopyPatch = useCallback(async () => {
    if (!diffResult) return;
    const patch = buildUnifiedPatchText(diffResult, fromDisplayLabel, toDisplayLabel);
    const ok = await copyText(patch);
    if (ok) {
      setCopied(true);
      message.success(copy.copied);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopied(false), 1800);
    } else {
      message.error(copy.copyFailed);
    }
  }, [diffResult, fromDisplayLabel, toDisplayLabel, copy.copied, copy.copyFailed]);

  const versionSelectOptions = useMemo(
    () =>
      effectiveVersions.map((v) => {
        const metaParts: string[] = [];
        if (v.publishedAt) metaParts.push(formatDateTime(v.publishedAt));
        if (v.changelog) {
          const cleanLog = v.changelog.trim();
          if (cleanLog) {
            metaParts.push(cleanLog.length > 36 ? `${cleanLog.slice(0, 36)}...` : cleanLog);
          }
        }
        return {
          value: v.version,
          label: metaParts.length > 0 ? `${v.version} · ${metaParts.join(' · ')}` : v.version,
        };
      }),
    [effectiveVersions],
  );

  const frontmatterColumns = useMemo<ColumnsType<FrontmatterTableRow>>(
    () => [
      {
        title: copy.colField,
        dataIndex: 'key',
        key: 'key',
        width: 210,
        render: (fieldKey: string) => (
          <Text
            code
            style={{
              fontFamily: FONT_STACKS.mono,
              fontSize: 12,
              wordBreak: 'break-all',
            }}
          >
            {fieldKey}
          </Text>
        ),
      },
      {
        title: copy.colChange,
        dataIndex: 'kind',
        key: 'kind',
        width: 96,
        render: (kind: SopFrontmatterDiffKind) => {
          const normalized = normalizeFrontmatterKind(kind);
          if (normalized === 'added') {
            return (
              <Tag color="success" style={{ marginInlineEnd: 0 }}>
                {copy.kindAdded}
              </Tag>
            );
          }
          if (normalized === 'removed') {
            return (
              <Tag color="error" style={{ marginInlineEnd: 0 }}>
                {copy.kindRemoved}
              </Tag>
            );
          }
          return (
            <Tag color="warning" style={{ marginInlineEnd: 0 }}>
              {copy.kindChanged}
            </Tag>
          );
        },
      },
      {
        title: copy.colBefore,
        dataIndex: 'before',
        key: 'before',
        render: (val: unknown, record) => {
          const normalized = normalizeFrontmatterKind(record.kind);
          const hasValue = val !== undefined;
          return (
            <pre
              style={{
                margin: 0,
                padding: hasValue ? '3px 7px' : 0,
                borderRadius: token.borderRadiusSM,
                background:
                  hasValue && (normalized === 'removed' || normalized === 'changed')
                    ? token.colorErrorBg
                    : 'transparent',
                color: hasValue ? token.colorText : token.colorTextQuaternary,
                fontFamily: FONT_STACKS.mono,
                fontSize: 12,
                lineHeight: 1.45,
                whiteSpace: 'pre-wrap',
                wordBreak: 'break-word',
              }}
            >
              {formatFrontmatterValue(val)}
            </pre>
          );
        },
      },
      {
        title: '',
        key: 'arrow',
        width: 32,
        align: 'center',
        render: () => (
          <Text style={{ color: token.colorTextQuaternary, userSelect: 'none' }}>→</Text>
        ),
      },
      {
        title: copy.colAfter,
        dataIndex: 'after',
        key: 'after',
        render: (val: unknown, record) => {
          const normalized = normalizeFrontmatterKind(record.kind);
          const hasValue = val !== undefined;
          return (
            <pre
              style={{
                margin: 0,
                padding: hasValue ? '3px 7px' : 0,
                borderRadius: token.borderRadiusSM,
                background:
                  hasValue && (normalized === 'added' || normalized === 'changed')
                    ? token.colorSuccessBg
                    : 'transparent',
                color: hasValue ? token.colorText : token.colorTextQuaternary,
                fontFamily: FONT_STACKS.mono,
                fontSize: 12,
                lineHeight: 1.45,
                whiteSpace: 'pre-wrap',
                wordBreak: 'break-word',
              }}
            >
              {formatFrontmatterValue(val)}
            </pre>
          );
        },
      },
    ],
    [copy, token],
  );

  const registerChangeRef = useCallback(
    (changeIndex: number | null, isFirst: boolean) =>
      (el: HTMLTableRowElement | null) => {
        if (changeIndex === null || !isFirst) return;
        if (el) {
          changeRowRefs.current.set(changeIndex, el);
        } else {
          changeRowRefs.current.delete(changeIndex);
        }
      },
    [],
  );

  const needsMoreVersions =
    !isDraftMode &&
    !versionsLoading &&
    effectiveVersions.length < 2 &&
    !(fromVersion && toVersion && fromVersion !== toVersion);

  const isSameVersion = !isDraftMode && Boolean(fromVersion) && fromVersion === toVersion;

  const addedLines = diffResult?.lineDiff?.addedLines ?? 0;
  const removedLines = diffResult?.lineDiff?.removedLines ?? 0;
  const unchangedLines = diffResult?.lineDiff?.unchangedLines ?? 0;
  const frontmatterRows = useMemo<FrontmatterTableRow[]>(
    () =>
      (diffResult?.frontmatterDiffs ?? []).map((item, idx) => ({
        ...item,
        __rowKey: `${item.key}-${idx}`,
      })),
    [diffResult?.frontmatterDiffs],
  );
  const fromHash = shortHash(diffResult?.fromMeta?.contentHash);
  const toHash = shortHash(diffResult?.toMeta?.contentHash);

  const riskBannerTone =
    riskCounts.high > 0
      ? {
          bg: token.colorErrorBg,
          border: token.colorErrorBorder,
          accent: token.colorErrorText,
          summary: copy.securityHighSummary(riskCounts.high),
          icon: <ExclamationCircleFilled style={{ color: token.colorError, fontSize: 16 }} />,
        }
      : riskCounts.medium > 0
        ? {
            bg: token.colorWarningBg,
            border: token.colorWarningBorder,
            accent: token.colorWarningText,
            summary: copy.securityMediumSummary(riskCounts.medium),
            icon: <WarningFilled style={{ color: token.colorWarning, fontSize: 16 }} />,
          }
        : {
            bg: token.colorInfoBg,
            border: token.colorInfoBorder,
            accent: token.colorInfoText,
            summary: copy.securityInfoSummary(riskCounts.info),
            icon: <InfoCircleFilled style={{ color: token.colorInfo, fontSize: 16 }} />,
          };

  return (
    <Modal
      open={open}
      onCancel={onClose}
      width={1140}
      style={{ top: 24, maxWidth: 'calc(100vw - 32px)' }}
      styles={{
        body: {
          paddingTop: 12,
          maxHeight: 'calc(100vh - 180px)',
          overflowY: 'auto',
        },
      }}
      destroyOnHidden
      footer={
        <Button onClick={onClose} data-testid="sop-diff-close-btn">
          {copy.closeBtn}
        </Button>
      }
      title={
        <Space size={8} wrap>
          <DiffOutlined style={{ color: token.colorPrimary }} />
          <span>{copy.modalTitle}</span>
          {sopSlug ? (
            <Tag
              color="blue"
              style={{ marginInlineEnd: 0, fontFamily: FONT_STACKS.mono }}
              data-testid="sop-diff-slug-tag"
            >
              {sopSlug}
            </Tag>
          ) : null}
          {sopTitle ? (
            <Text type="secondary" style={{ fontSize: 13, fontWeight: 400 }}>
              {sopTitle}
            </Text>
          ) : null}
          {isDraftMode ? (
            <Tag
              color="purple"
              style={{ marginInlineEnd: 0 }}
              data-testid="sop-diff-draft-mode-badge"
            >
              {copy.draftPreviewBadge}
            </Tag>
          ) : null}
        </Space>
      }
    >
      <div
        data-testid="sop-revision-diff-modal-body"
        style={{ display: 'flex', flexDirection: 'column', gap: 14 }}
      >
        {/* Top Control Bar: Version Pickers / Draft Badge + Diff Stats + View & Navigation */}
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
            padding: '10px 14px',
            borderRadius: token.borderRadiusLG,
            background: token.colorFillAlter,
            border: `1px solid ${token.colorBorderSecondary}`,
          }}
        >
          {/* Row 1: Version selector or draft preview summary */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              flexWrap: 'wrap',
            }}
          >
            {isDraftMode ? (
              <Space size={8} wrap>
                <Tag style={{ marginInlineEnd: 0, fontFamily: FONT_STACKS.mono }}>
                  {fromDisplayLabel}
                  {fromHash ? ` · ${fromHash}` : ''}
                </Tag>
                <Text type="secondary">→</Text>
                <Tag color="purple" style={{ marginInlineEnd: 0, fontFamily: FONT_STACKS.mono }}>
                  {toDisplayLabel}
                  {toHash ? ` · ${toHash}` : ''}
                </Tag>
              </Space>
            ) : (
              <Space size={8} wrap align="center">
                <Space size={6} align="center">
                  <label
                    htmlFor={FROM_SELECT_ID}
                    style={{ fontSize: 12.5, color: token.colorTextSecondary, fontWeight: 500 }}
                  >
                    {copy.fromVersionLabel}
                  </label>
                  <Select
                    id={FROM_SELECT_ID}
                    size="small"
                    style={{ minWidth: 200 }}
                    placeholder={copy.selectVersionPlaceholder}
                    loading={versionsLoading}
                    value={fromVersion || undefined}
                    options={versionSelectOptions}
                    onChange={(val) => setFromVersion(val)}
                    data-testid="sop-diff-from-select"
                  />
                </Space>

                <Tooltip title={copy.swapVersionsTip}>
                  <Button
                    size="small"
                    icon={<SwapOutlined />}
                    disabled={!fromVersion || !toVersion || fromVersion === toVersion}
                    onClick={handleSwapVersions}
                    aria-label={copy.swapVersionsTip}
                    data-testid="sop-diff-swap-btn"
                  />
                </Tooltip>

                <Space size={6} align="center">
                  <label
                    htmlFor={TO_SELECT_ID}
                    style={{ fontSize: 12.5, color: token.colorTextSecondary, fontWeight: 500 }}
                  >
                    {copy.toVersionLabel}
                  </label>
                  <Select
                    id={TO_SELECT_ID}
                    size="small"
                    style={{ minWidth: 200 }}
                    placeholder={copy.selectVersionPlaceholder}
                    loading={versionsLoading}
                    value={toVersion || undefined}
                    options={versionSelectOptions}
                    onChange={(val) => setToVersion(val)}
                    data-testid="sop-diff-to-select"
                  />
                </Space>
              </Space>
            )}

            <Space size={6} wrap>
              <Tooltip title={copy.refreshTip}>
                <Button
                  size="small"
                  icon={<ReloadOutlined spin={loading} />}
                  disabled={loading || (!isDraftMode && (!sopId || !fromVersion || !toVersion))}
                  onClick={handleRefresh}
                  aria-label={copy.refreshTip}
                  data-testid="sop-diff-refresh-btn"
                />
              </Tooltip>
              <Button
                size="small"
                icon={
                  copied ? (
                    <CheckOutlined style={{ color: token.colorSuccess }} />
                  ) : (
                    <CopyOutlined />
                  )
                }
                disabled={!diffResult}
                onClick={() => void handleCopyPatch()}
                data-testid="sop-diff-copy-patch-btn"
              >
                {copied ? copy.copied : copy.copyPatch}
              </Button>
            </Space>
          </div>

          {/* Row 2: Stats badges + Security status + Change navigation + Unified/Split toggle */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              flexWrap: 'wrap',
              paddingTop: 8,
              borderTop: `1px solid ${token.colorBorderSecondary}`,
            }}
          >
            <Space size={6} wrap align="center">
              <Tag
                color="success"
                data-testid="sop-diff-stat-added"
                style={{ marginInlineEnd: 0, fontFamily: FONT_STACKS.mono, fontWeight: 600 }}
              >
                +{addedLines}
              </Tag>
              <Tag
                color="error"
                data-testid="sop-diff-stat-removed"
                style={{ marginInlineEnd: 0, fontFamily: FONT_STACKS.mono, fontWeight: 600 }}
              >
                -{removedLines}
              </Tag>
              <Text
                type="secondary"
                style={{ fontSize: 12, fontFamily: FONT_STACKS.mono }}
                data-testid="sop-diff-stat-unchanged"
              >
                {copy.unchangedLines(unchangedLines)}
              </Text>

              {diffResult && sortedRiskAlerts.length === 0 ? (
                <Tag
                  color="success"
                  icon={<SafetyCertificateOutlined />}
                  style={{ marginInlineEnd: 0 }}
                  data-testid="sop-diff-security-clean"
                >
                  {copy.securityCleanTag}
                </Tag>
              ) : null}

              {!isDraftMode && (fromHash || toHash) ? (
                <Text
                  type="secondary"
                  style={{ fontSize: 11.5, fontFamily: FONT_STACKS.mono }}
                >
                  {fromHash ?? '—'} → {toHash ?? '—'}
                </Text>
              ) : null}
            </Space>

            <Space size={8} wrap align="center">
              <Space size={4} align="center">
                <Text
                  type="secondary"
                  style={{ fontSize: 12, fontFamily: FONT_STACKS.mono, marginRight: 2 }}
                  data-testid="sop-diff-change-indicator"
                >
                  {diffModel.totalChanges > 0
                    ? copy.changeCounter(
                        Math.max(0, activeChangeIndex) + 1,
                        diffModel.totalChanges,
                      )
                    : copy.noChangesCounter}
                </Text>
                <Tooltip title={copy.prevChangeTip}>
                  <Button
                    size="small"
                    icon={<UpOutlined />}
                    disabled={diffModel.totalChanges === 0}
                    onClick={handlePrevChange}
                    data-testid="sop-diff-prev-change"
                  >
                    {copy.prevChange}
                  </Button>
                </Tooltip>
                <Tooltip title={copy.nextChangeTip}>
                  <Button
                    size="small"
                    icon={<DownOutlined />}
                    disabled={diffModel.totalChanges === 0}
                    onClick={handleNextChange}
                    data-testid="sop-diff-next-change"
                  >
                    {copy.nextChange}
                  </Button>
                </Tooltip>
              </Space>

              <Segmented
                size="small"
                value={viewMode}
                onChange={(val) => setViewMode(val as SopDiffViewMode)}
                data-testid="sop-diff-view-mode"
                options={[
                  { label: copy.viewUnified, value: 'unified' },
                  { label: copy.viewSplit, value: 'split' },
                ]}
              />
            </Space>
          </div>
        </div>

        {/* Same-version informational banner */}
        {isSameVersion && !loading && !error ? (
          <Alert
            type="info"
            showIcon
            title={copy.sameVersionNotice}
            data-testid="sop-diff-same-version-alert"
          />
        ) : null}

        {/* Loading state */}
        {loading && !diffResult ? (
          <div
            data-testid="sop-diff-loading"
            style={{
              minHeight: 220,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 10,
            }}
          >
            <Spin />
            <Text type="secondary">{copy.loadingText}</Text>
          </div>
        ) : null}

        {/* Error state */}
        {error !== null && !loading ? (
          <StateError
            error={error}
            title={copy.loadErrorTitle}
            onRetry={handleRefresh}
          />
        ) : null}

        {/* Insufficient versions empty state */}
        {needsMoreVersions && !loading && error === null && !diffResult ? (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={copy.needTwoVersionsTitle}
            data-testid="sop-diff-insufficient-versions"
          />
        ) : null}

        {/* Diff Body */}
        {diffResult ? (
          <Spin spinning={loading}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              {/* Security Audit Risk Alerts Strip */}
              {sortedRiskAlerts.length > 0 ? (
                <section
                  data-testid="sop-diff-risk-alerts"
                  aria-label={copy.securityAuditTitle}
                  style={{
                    borderRadius: token.borderRadiusLG,
                    border: `1px solid ${riskBannerTone.border}`,
                    background: riskBannerTone.bg,
                    padding: '10px 14px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                      flexWrap: 'wrap',
                    }}
                  >
                    <Space size={8} align="center">
                      {riskBannerTone.icon}
                      <Text strong style={{ color: riskBannerTone.accent }}>
                        {riskBannerTone.summary}
                      </Text>
                    </Space>
                    <Space size={4} wrap>
                      {riskCounts.high > 0 ? (
                        <Tag color="error" style={{ marginInlineEnd: 0 }}>
                          {copy.riskHighBadge} {riskCounts.high}
                        </Tag>
                      ) : null}
                      {riskCounts.medium > 0 ? (
                        <Tag color="warning" style={{ marginInlineEnd: 0 }}>
                          {copy.riskMediumBadge} {riskCounts.medium}
                        </Tag>
                      ) : null}
                      {riskCounts.info > 0 ? (
                        <Tag color="processing" style={{ marginInlineEnd: 0 }}>
                          {copy.riskInfoBadge} {riskCounts.info}
                        </Tag>
                      ) : null}
                    </Space>
                  </div>

                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {sortedRiskAlerts.map((alert, idx) => {
                      const severityTagColor =
                        alert.severity === 'high'
                          ? 'error'
                          : alert.severity === 'medium'
                            ? 'warning'
                            : 'processing';
                      const severityLabel =
                        alert.severity === 'high'
                          ? copy.riskHighBadge
                          : alert.severity === 'medium'
                            ? copy.riskMediumBadge
                            : copy.riskInfoBadge;
                      const localizedMsg =
                        lang === 'zh'
                          ? alert.messageZh || alert.messageEn
                          : alert.messageEn || alert.messageZh;
                      return (
                        <div
                          key={`${alert.code}-${idx}`}
                          data-testid="sop-diff-risk-alert"
                          data-severity={alert.severity}
                          data-code={alert.code}
                          style={{
                            display: 'flex',
                            alignItems: 'flex-start',
                            gap: 8,
                            padding: '6px 10px',
                            borderRadius: token.borderRadiusSM,
                            background: token.colorBgContainer,
                            border: `1px solid ${
                              alert.severity === 'high'
                                ? token.colorErrorBorder
                                : alert.severity === 'medium'
                                  ? token.colorWarningBorder
                                  : token.colorInfoBorder
                            }`,
                          }}
                        >
                          <Tag
                            color={severityTagColor}
                            style={{ marginInlineEnd: 0, flexShrink: 0, fontWeight: 600 }}
                          >
                            {severityLabel}
                          </Tag>
                          <Tag
                            style={{
                              marginInlineEnd: 0,
                              flexShrink: 0,
                              fontFamily: FONT_STACKS.mono,
                              fontSize: 11.5,
                            }}
                          >
                            {alert.code}
                          </Tag>
                          <Text style={{ fontSize: 13, color: token.colorText }}>
                            {localizedMsg}
                          </Text>
                        </div>
                      );
                    })}
                  </div>
                </section>
              ) : null}

              {/* Structured Frontmatter Diff Table */}
              <section
                data-testid="sop-diff-frontmatter-section"
                style={{
                  borderRadius: token.borderRadiusLG,
                  border: `1px solid ${token.colorBorderSecondary}`,
                  background: token.colorBgContainer,
                  overflow: 'hidden',
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    padding: '8px 14px',
                    background: token.colorFillAlter,
                    borderBottom:
                      frontmatterRows.length > 0
                        ? `1px solid ${token.colorBorderSecondary}`
                        : undefined,
                  }}
                >
                  <Space size={8} align="center">
                    <AuditOutlined style={{ color: token.colorTextSecondary }} />
                    <Text strong style={{ fontSize: 13 }}>
                      {copy.frontmatterTitle}
                    </Text>
                    <Badge
                      count={frontmatterRows.length}
                      showZero
                      color={frontmatterRows.length > 0 ? token.colorPrimary : token.colorTextQuaternary}
                    />
                  </Space>
                  {frontmatterRows.length === 0 ? (
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      {copy.frontmatterEmpty}
                    </Text>
                  ) : null}
                </div>

                {frontmatterRows.length > 0 ? (
                  <Table<FrontmatterTableRow>
                    rowKey="__rowKey"
                    size="small"
                    pagination={false}
                    columns={frontmatterColumns}
                    dataSource={frontmatterRows}
                    scroll={{ x: 680 }}
                    data-testid="sop-diff-frontmatter-table"
                  />
                ) : null}
              </section>

              {/* Monospace Line-Numbered Diff Code Viewport */}
              <section
                data-testid="sop-diff-code-viewport"
                data-view-mode={viewMode}
                style={{
                  borderRadius: token.borderRadiusLG,
                  border: `1px solid ${token.colorBorderSecondary}`,
                  background: token.colorBgContainer,
                  overflow: 'hidden',
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    flexWrap: 'wrap',
                    padding: '7px 14px',
                    background: token.colorFillAlter,
                    borderBottom: `1px solid ${token.colorBorderSecondary}`,
                  }}
                >
                  <Space size={8} wrap>
                    <Text strong style={{ fontSize: 13 }}>
                      {copy.codeViewportTitle}
                    </Text>
                    <Text
                      type="secondary"
                      style={{ fontSize: 12, fontFamily: FONT_STACKS.mono }}
                    >
                      {copy.hunksCount(diffModel.hunkCount, diffModel.totalChanges)}
                    </Text>
                  </Space>

                  <Button
                    size="small"
                    type={wrapLines ? 'primary' : 'text'}
                    ghost={wrapLines}
                    onClick={() => setWrapLines((v) => !v)}
                    data-testid="sop-diff-wrap-toggle"
                  >
                    {copy.wrapLines}
                  </Button>
                </div>

                {diffModel.hunkCount === 0 ? (
                  <div style={{ padding: '24px 16px' }}>
                    <Empty
                      image={Empty.PRESENTED_IMAGE_SIMPLE}
                      description={copy.noLineChanges}
                      data-testid="sop-diff-empty-lines"
                    />
                  </div>
                ) : (
                  <div style={{ maxHeight: 460, overflow: 'auto' }}>
                    {viewMode === 'unified' ? (
                      <table
                        data-testid="sop-diff-unified-table"
                        style={{
                          width: '100%',
                          borderCollapse: 'collapse',
                          fontFamily: FONT_STACKS.mono,
                          fontSize: 12,
                          lineHeight: 1.6,
                        }}
                      >
                        <tbody>
                          {diffModel.unifiedRows.map((row) => {
                            if (row.kind === 'hunk') {
                              return (
                                <tr
                                  key={row.key}
                                  data-diff-line="hunk"
                                  style={{
                                    background: token.colorInfoBg,
                                    color: token.colorInfoText,
                                  }}
                                >
                                  <td
                                    colSpan={2}
                                    style={{
                                      width: 96,
                                      padding: '2px 8px',
                                      textAlign: 'right',
                                      userSelect: 'none',
                                      borderRight: `1px solid ${token.colorBorderSecondary}`,
                                      color: token.colorTextQuaternary,
                                    }}
                                  >
                                    @@
                                  </td>
                                  <td
                                    colSpan={2}
                                    style={{
                                      padding: '2px 10px',
                                      whiteSpace: 'pre',
                                      fontWeight: 500,
                                    }}
                                  >
                                    {row.hunkHeader}
                                  </td>
                                </tr>
                              );
                            }

                            const line = row.line!;
                            const isActive =
                              line.changeIndex !== null &&
                              line.changeIndex === activeChangeIndex;
                            const rowBg =
                              line.type === 'add'
                                ? token.colorSuccessBg
                                : line.type === 'remove'
                                  ? token.colorErrorBg
                                  : 'transparent';
                            const signColor =
                              line.type === 'add'
                                ? token.colorSuccessText
                                : line.type === 'remove'
                                  ? token.colorErrorText
                                  : token.colorTextQuaternary;
                            const prefix =
                              line.type === 'add'
                                ? '+'
                                : line.type === 'remove'
                                  ? '-'
                                  : ' ';

                            return (
                              <tr
                                key={row.key}
                                ref={registerChangeRef(line.changeIndex, line.isFirstInChange)}
                                data-diff-line={line.type}
                                data-change-index={
                                  line.changeIndex !== null ? line.changeIndex : undefined
                                }
                                data-active-change={isActive ? 'true' : undefined}
                                onClick={
                                  line.changeIndex !== null
                                    ? () => setActiveChangeIndex(line.changeIndex!)
                                    : undefined
                                }
                                style={{
                                  background: rowBg,
                                  color: token.colorText,
                                  cursor: line.changeIndex !== null ? 'pointer' : undefined,
                                  boxShadow: isActive
                                    ? `inset 3px 0 0 ${token.colorPrimary}`
                                    : undefined,
                                }}
                              >
                                <td
                                  style={{
                                    width: 48,
                                    minWidth: 48,
                                    padding: '0 8px',
                                    textAlign: 'right',
                                    userSelect: 'none',
                                    color: token.colorTextQuaternary,
                                    borderRight: `1px solid ${token.colorBorderSecondary}`,
                                  }}
                                >
                                  {line.baseLineNo ?? ''}
                                </td>
                                <td
                                  style={{
                                    width: 48,
                                    minWidth: 48,
                                    padding: '0 8px',
                                    textAlign: 'right',
                                    userSelect: 'none',
                                    color: token.colorTextQuaternary,
                                    borderRight: `1px solid ${token.colorBorderSecondary}`,
                                  }}
                                >
                                  {line.targetLineNo ?? ''}
                                </td>
                                <td
                                  style={{
                                    width: 22,
                                    minWidth: 22,
                                    padding: '0 4px',
                                    textAlign: 'center',
                                    userSelect: 'none',
                                    fontWeight: 600,
                                    color: signColor,
                                  }}
                                >
                                  {prefix}
                                </td>
                                <td
                                  style={{
                                    padding: '0 12px 0 4px',
                                    whiteSpace: wrapLines ? 'pre-wrap' : 'pre',
                                    wordBreak: wrapLines ? 'break-word' : undefined,
                                  }}
                                >
                                  {line.text}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    ) : (
                      <table
                        data-testid="sop-diff-split-table"
                        style={{
                          width: '100%',
                          borderCollapse: 'collapse',
                          tableLayout: 'fixed',
                          fontFamily: FONT_STACKS.mono,
                          fontSize: 12,
                          lineHeight: 1.6,
                        }}
                      >
                        <colgroup>
                          <col style={{ width: 48 }} />
                          <col style={{ width: 'calc(50% - 48px)' }} />
                          <col style={{ width: 48 }} />
                          <col style={{ width: 'calc(50% - 48px)' }} />
                        </colgroup>
                        <thead>
                          <tr
                            style={{
                              background: token.colorFillQuaternary,
                              borderBottom: `1px solid ${token.colorBorderSecondary}`,
                              color: token.colorTextSecondary,
                              fontSize: 11.5,
                            }}
                          >
                            <th
                              colSpan={2}
                              style={{ padding: '4px 10px', textAlign: 'left', fontWeight: 500 }}
                            >
                              {copy.splitBaseHeader(fromDisplayLabel)}
                            </th>
                            <th
                              colSpan={2}
                              style={{
                                padding: '4px 10px',
                                textAlign: 'left',
                                fontWeight: 500,
                                borderLeft: `1px solid ${token.colorBorderSecondary}`,
                              }}
                            >
                              {copy.splitTargetHeader(toDisplayLabel)}
                            </th>
                          </tr>
                        </thead>
                        <tbody>
                          {diffModel.splitRows.map((row) => {
                            if (row.kind === 'hunk') {
                              return (
                                <tr
                                  key={row.key}
                                  data-diff-line="hunk"
                                  style={{
                                    background: token.colorInfoBg,
                                    color: token.colorInfoText,
                                  }}
                                >
                                  <td
                                    colSpan={4}
                                    style={{
                                      padding: '2px 10px',
                                      whiteSpace: 'pre',
                                      fontWeight: 500,
                                    }}
                                  >
                                    {row.hunkHeader}
                                  </td>
                                </tr>
                              );
                            }

                            const left = row.left!;
                            const right = row.right!;
                            const isActive =
                              row.changeIndex !== null &&
                              row.changeIndex === activeChangeIndex;

                            return (
                              <tr
                                key={row.key}
                                ref={registerChangeRef(row.changeIndex, row.isFirstInChange)}
                                data-diff-line="split-pair"
                                data-change-index={
                                  row.changeIndex !== null ? row.changeIndex : undefined
                                }
                                data-active-change={isActive ? 'true' : undefined}
                                onClick={
                                  row.changeIndex !== null
                                    ? () => setActiveChangeIndex(row.changeIndex!)
                                    : undefined
                                }
                                style={{
                                  cursor: row.changeIndex !== null ? 'pointer' : undefined,
                                  boxShadow: isActive
                                    ? `inset 3px 0 0 ${token.colorPrimary}`
                                    : undefined,
                                }}
                              >
                                <td
                                  style={{
                                    padding: '0 6px',
                                    textAlign: 'right',
                                    userSelect: 'none',
                                    color: token.colorTextQuaternary,
                                    background: splitCellBg(left.kind, token),
                                    borderRight: `1px solid ${token.colorBorderSecondary}`,
                                  }}
                                >
                                  {left.lineNo ?? ''}
                                </td>
                                <td
                                  data-diff-side="left"
                                  data-diff-kind={left.kind}
                                  style={{
                                    padding: '0 8px',
                                    whiteSpace: wrapLines ? 'pre-wrap' : 'pre',
                                    overflowX: wrapLines ? undefined : 'auto',
                                    wordBreak: wrapLines ? 'break-word' : undefined,
                                    background: splitCellBg(left.kind, token),
                                    color: token.colorText,
                                    borderRight: `1px solid ${token.colorBorderSecondary}`,
                                  }}
                                >
                                  {left.kind === 'remove' ? (
                                    <span
                                      style={{
                                        color: token.colorErrorText,
                                        marginRight: 5,
                                        userSelect: 'none',
                                        fontWeight: 600,
                                      }}
                                    >
                                      -
                                    </span>
                                  ) : null}
                                  {left.text}
                                </td>
                                <td
                                  style={{
                                    padding: '0 6px',
                                    textAlign: 'right',
                                    userSelect: 'none',
                                    color: token.colorTextQuaternary,
                                    background: splitCellBg(right.kind, token),
                                    borderRight: `1px solid ${token.colorBorderSecondary}`,
                                  }}
                                >
                                  {right.lineNo ?? ''}
                                </td>
                                <td
                                  data-diff-side="right"
                                  data-diff-kind={right.kind}
                                  style={{
                                    padding: '0 8px',
                                    whiteSpace: wrapLines ? 'pre-wrap' : 'pre',
                                    overflowX: wrapLines ? undefined : 'auto',
                                    wordBreak: wrapLines ? 'break-word' : undefined,
                                    background: splitCellBg(right.kind, token),
                                    color: token.colorText,
                                  }}
                                >
                                  {right.kind === 'add' ? (
                                    <span
                                      style={{
                                        color: token.colorSuccessText,
                                        marginRight: 5,
                                        userSelect: 'none',
                                        fontWeight: 600,
                                      }}
                                    >
                                      +
                                    </span>
                                  ) : null}
                                  {right.text}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    )}
                  </div>
                )}
              </section>
            </div>
          </Spin>
        ) : null}
      </div>
    </Modal>
  );
}

export default SopRevisionDiffModal;

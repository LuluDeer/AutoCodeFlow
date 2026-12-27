// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1554 > 900、KbRetrievalInspectorDrawer@L733 函数体 909 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * RAG Retrieval & Chunk Inspector Drawer.
 *
 * Connects to `POST /kb-retrieval/inspect` to inspect hybrid vector + lexical
 * retrieval scoring, query tokenization, freshness decay penalties, sensitivity
 * masking, and matched snippet highlights.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import {
  Button,
  Collapse,
  Drawer,
  Empty,
  Input,
  InputNumber,
  Slider,
  Space,
  Spin,
  Switch,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import {
  CloseCircleOutlined,
  ClockCircleOutlined,
  ExperimentOutlined,
  ExportOutlined,
  FileSearchOutlined,
  LockOutlined,
  ReloadOutlined,
  SearchOutlined,
  SlidersOutlined,
  ThunderboltOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';

import { inspectKbRetrieval } from '../../api/kbRetrievalInspector';
import StateError from '../../components/StateError';
import { useReducedMotion } from '../../components/feedback/useReducedMotion';
import { useDrawerA11y } from '../../hooks/useDrawerA11y';
import { useIsMobile } from '../../hooks/useIsMobile';
import { useRaceGuard } from '../../utils/raceGuard';
import { formatDateTime } from '../../utils/timeFormat';
import {
  KB_RETRIEVAL_INSPECT_DEFAULTS,
  KB_RETRIEVAL_INSPECT_LIMITS,
  highlightSnippetTerms,
  type KbRetrievalInspectChunk,
  type KbRetrievalInspectRequest,
  type KbRetrievalInspectResponse,
  type KbRetrievalInspectorDrawerProps,
  type KbRetrievalTuningState,
} from './kbRetrievalInspectorTypes';

const { Text } = Typography;

// ─── Built-in bilingual dictionary [zh, en] (zero unregistered t() keys) ─────

const COPY = {
  drawerTitle: ['RAG 检索与分块诊断器', 'RAG Retrieval & Chunk Inspector'],
  drawerSubtitle: ['混合打分与片段溯源', 'Hybrid Scoring & Chunk Trace'],
  queryPlaceholder: [
    '输入检索词或自然语言问题（按 Enter 执行诊断）…',
    'Enter search terms or a natural-language query (press Enter to inspect)…',
  ],
  queryAriaLabel: ['检索诊断查询语句', 'Retrieval inspection query'],
  runInspectBtn: ['执行诊断', 'Run Inspect'],
  cancelBtn: ['取消', 'Cancel'],
  tuningTitle: ['检索调优参数', 'Tuning Controls'],
  tuningResetBtn: ['恢复默认', 'Reset Defaults'],
  tuningTopKLabel: ['返回分块数（Top K）', 'Top K Chunks'],
  tuningTopKHelp: [
    '最多返回按最终得分排序的前 N 个分块（1–30）。',
    'Maximum number of top-ranked chunks to return (1–30).',
  ],
  tuningMinScoreLabel: ['最低得分阈值（Min Score）', 'Minimum Score'],
  tuningMinScoreHelp: [
    '过滤最终得分低于该阈值的候选分块（0–1）。',
    'Filter out candidate chunks whose final score falls below this threshold (0–1).',
  ],
  tuningWeightBalanceLabel: ['向量 / 词法权重配比', 'Vector / Lexical Weight Balance'],
  tuningWeightBalanceHelp: [
    '拖动滑块调节向量语义与词法匹配权重，两者之和恒为 1.00。',
    'Balance semantic vector similarity against lexical matching (weights sum to 1.00).',
  ],
  tuningVectorLabel: ['向量 {{weight}}（{{pct}}%）', 'Vector {{weight}} ({{pct}}%)'],
  tuningLexicalLabel: ['词法 {{weight}}（{{pct}}%）', 'Lexical {{weight}} ({{pct}}%)'],
  tuningPenaltyLabel: ['启用未复核衰减（>30 天）', 'Unreviewed Freshness Penalty (>30d)'],
  tuningPenaltyHelp: [
    '开启后，超过 30 天未复核或从未复核的文档分块将施加 ×0.5 新鲜度乘子。',
    'When enabled, chunks unreviewed for over 30 days receive a x0.5 freshness multiplier.',
  ],
  summaryTopKChip: ['Top K {{k}}', 'Top K {{k}}'],
  summaryMinChip: ['阈值 {{score}}', 'Min {{score}}'],
  summaryWeightChip: ['向量 {{vec}}% / 词法 {{lex}}%', 'Vec {{vec}}% / Lex {{lex}}%'],
  summaryPenaltyOn: ['衰减开', 'Penalty ON'],
  summaryPenaltyOff: ['衰减关', 'Penalty OFF'],
  scopeProjectTag: ['项目范围 {{id}}', 'Project {{id}}'],
  scopeDocsTag: ['限定 {{count}} 篇文档', '{{count}} Scoped Docs'],
  kpiModeLabel: ['检索模式', 'Retrieval Mode'],
  modeHybrid: ['混合检索', 'Hybrid'],
  modeHybridSub: ['向量 + 词法融合', 'Vector + Lexical'],
  modeLexicalFallback: ['词法回退', 'Lexical Fallback'],
  modeLexicalFallbackSub: ['向量不可用，仅词法打分', 'Vector unavailable, lexical only'],
  kpiElapsedLabel: ['检索耗时', 'Elapsed Time'],
  kpiElapsedSub: ['服务端计算耗时', 'Server compute latency'],
  kpiCountsLabel: ['命中返回 / 候选', 'Returned / Candidates'],
  kpiCountsSub: ['经阈值与 Top K 筛选', 'After minScore & topK'],
  termsLabel: ['分词结果', 'Tokenized Terms'],
  termsEmpty: ['未切分出有效检索词元', 'No normalized terms extracted'],
  loadingTip: ['正在执行检索与分块打分诊断…', 'Running retrieval & chunk scoring inspection…'],
  errorTitle: ['检索诊断请求失败', 'Retrieval inspection failed'],
  idleTitle: ['输入查询以检查 RAG 召回与得分拆解', 'Enter a query to inspect RAG recall & score breakdown'],
  idleDesc: [
    '实时观察分词结果、混合向量/词法得分、未复核新鲜度衰减与机密脱敏策略。',
    'Inspect query tokenization, hybrid vector/lexical scoring, unreviewed freshness decay, and sensitivity masking in real time.',
  ],
  emptyChunksTitle: ['当前条件下未召回任何分块', 'No chunks matched the current filters'],
  emptyChunksDesc: [
    '可尝试降低最低得分阈值、调整向量/词法权重或更换检索关键词。',
    'Try lowering the minimum score threshold, adjusting vector/lexical weights, or broadening your query terms.',
  ],
  relaxMinScoreBtn: ['将最低阈值重置为 0 并重试', 'Reset Min Score to 0 & Retry'],
  chunkIndexBadge: ['分块 #{{index}}', 'Chunk #{{index}}'],
  openDocBtn: ['打开文档', 'Open Doc'],
  sensitivityPublic: ['公开', 'Public'],
  sensitivityInternal: ['内部', 'Internal'],
  sensitivityConfidential: ['机密', 'Confidential'],
  maskedBannerTitle: ['机密文档内容已脱敏锁定', 'Confidential content masked'],
  maskedBannerDesc: [
    '该分块受敏感级策略保护，片段正文已遮蔽以防未授权披露。',
    'This chunk is protected by confidential sensitivity policy; snippet text is redacted.',
  ],
  scoreFinal: ['最终得分', 'Final'],
  scoreVector: ['向量得分', 'Vector'],
  scoreLexical: ['词法得分', 'Lexical'],
  scoreVectorNA: ['未启用', 'N/A'],
  freshnessWarningBadge: ['新鲜度 ×{{mult}}（未复核 >30 天）', 'Freshness x{{mult}} (Unreviewed >30d)'],
  freshnessOkBadge: ['新鲜度 ×{{mult}}', 'Freshness x{{mult}}'],
  sensitivityMultBadge: ['敏感度 ×{{mult}}', 'Sensitivity x{{mult}}'],
  charCountMeta: ['{{count}} 字符', '{{count}} chars'],
  reviewedAtMeta: ['复核于 {{time}}', 'Reviewed {{time}}'],
  unreviewedMeta: ['未复核', 'Unreviewed'],
  matchedTermsMeta: ['命中词', 'Matched'],
  snippetEmpty: ['（空片段）', '(Empty snippet)'],
} as const;

type CopyKey = keyof typeof COPY;
type TextFn = (key: CopyKey, params?: Record<string, string | number>) => string;

function useInspectorText(): { isZh: boolean; tx: TextFn } {
  const { i18n } = useTranslation();
  const isZh = !(i18n.resolvedLanguage ?? i18n.language ?? 'zh')
    .toLowerCase()
    .startsWith('en');
  const tx = useCallback<TextFn>(
    (key, params) => {
      const tpl = COPY[key][isZh ? 0 : 1];
      if (!params) return tpl;
      return tpl.replace(/\{\{(\w+)\}\}/g, (_m, k: string) =>
        params[k] !== undefined ? String(params[k]) : `{{${k}}}`,
      );
    },
    [isZh],
  );
  return { isZh, tx };
}

// ─── Pure helpers ────────────────────────────────────────────────────────────

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function clamp(n: number, min: number, max: number): number {
  if (!Number.isFinite(n)) return min;
  return Math.min(max, Math.max(min, n));
}

function formatScore(value: number): string {
  if (!Number.isFinite(value)) return '0.000';
  return clamp(value, 0, 1).toFixed(3);
}

function formatMultiplier(value: number): string {
  if (!Number.isFinite(value)) return '1.0';
  const rounded = Math.round(value * 100) / 100;
  return Number.isInteger(rounded) ? `${rounded}.0` : String(rounded);
}

function formatElapsedMs(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '0 ms';
  if (ms > 0 && ms < 1) return '< 1 ms';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}

function isAbortLikeError(err: unknown): boolean {
  if (err === null || typeof err !== 'object') return false;
  const candidate = err as { code?: unknown; name?: unknown };
  return (
    candidate.code === 'ERR_CANCELED' ||
    candidate.name === 'AbortError' ||
    candidate.name === 'CanceledError'
  );
}

function normalizeSensitivity(raw: string): 'public' | 'internal' | 'confidential' | 'other' {
  const lower = (raw || '').trim().toLowerCase();
  if (lower === 'public') return 'public';
  if (lower === 'internal') return 'internal';
  if (lower === 'confidential') return 'confidential';
  return 'other';
}

// ─── Subcomponents ───────────────────────────────────────────────────────────

interface ScoreBarRowProps {
  label: string;
  value: number | null;
  naLabel: string;
  fillColor: string;
  emphasis?: boolean;
  reducedMotion: boolean;
  testId: string;
}

function ScoreBarRow({
  label,
  value,
  naLabel,
  fillColor,
  emphasis = false,
  reducedMotion,
  testId,
}: ScoreBarRowProps) {
  const isAvailable = typeof value === 'number' && Number.isFinite(value);
  const pct = isAvailable ? Math.round(clamp(value, 0, 1) * 100) : 0;

  return (
    <div
      data-testid={testId}
      style={{
        display: 'grid',
        gridTemplateColumns: '76px minmax(0, 1fr) 54px',
        alignItems: 'center',
        gap: 10,
      }}
    >
      <span
        style={{
          fontSize: 12,
          fontWeight: emphasis ? 600 : 500,
          color: emphasis ? 'var(--acf-color-text)' : 'var(--acf-color-text-secondary)',
        }}
      >
        {label}
      </span>
      <div
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={isAvailable ? pct : undefined}
        style={{
          height: emphasis ? 8 : 6,
          borderRadius: 999,
          background: 'var(--acf-color-surface-raised)',
          border: '1px solid var(--acf-color-border)',
          overflow: 'hidden',
        }}
      >
        <div
          style={{
            width: `${pct}%`,
            height: '100%',
            borderRadius: 999,
            background: isAvailable ? fillColor : 'transparent',
            transitionProperty: 'width',
            transitionDuration: reducedMotion ? '0ms' : '180ms',
            transitionTimingFunction: 'ease',
          }}
        />
      </div>
      <span
        style={{
          textAlign: 'right',
          fontFamily: 'var(--acf-font-family-mono)',
          fontVariantNumeric: 'tabular-nums',
          fontSize: 12,
          fontWeight: emphasis ? 700 : 500,
          color: isAvailable
            ? emphasis
              ? 'var(--acf-color-text)'
              : 'var(--acf-color-text-secondary)'
            : 'var(--acf-color-text-tertiary)',
        }}
      >
        {isAvailable ? formatScore(value) : naLabel}
      </span>
    </div>
  );
}

interface ChunkResultCardProps {
  chunk: KbRetrievalInspectChunk;
  rank: number;
  tx: TextFn;
  reducedMotion: boolean;
  onOpenDoc?: (docId: string) => void;
}

function ChunkResultCard({
  chunk,
  rank,
  tx,
  reducedMotion,
  onOpenDoc,
}: ChunkResultCardProps) {
  const sensitivityKind = normalizeSensitivity(chunk.sensitivity);
  const sensitivityLabel =
    sensitivityKind === 'confidential'
      ? tx('sensitivityConfidential')
      : sensitivityKind === 'public'
        ? tx('sensitivityPublic')
        : sensitivityKind === 'internal'
          ? tx('sensitivityInternal')
          : chunk.sensitivity || tx('sensitivityInternal');

  const sensitivityStyle: CSSProperties =
    sensitivityKind === 'confidential'
      ? {
          background: 'var(--acf-color-danger-bg)',
          borderColor: 'var(--acf-color-danger-border)',
          color: 'var(--acf-color-danger-text)',
        }
      : sensitivityKind === 'public'
        ? {
            background: 'var(--acf-color-success-bg)',
            borderColor: 'var(--acf-color-success-border)',
            color: 'var(--acf-color-success-text)',
          }
        : {
            background: 'var(--acf-color-neutral-bg)',
            borderColor: 'var(--acf-color-neutral-border)',
            color: 'var(--acf-color-neutral-text)',
          };

  const hasFreshnessPenalty =
    typeof chunk.scores.freshnessMultiplier === 'number' &&
    chunk.scores.freshnessMultiplier < 0.999;

  const hasSensitivityPenalty =
    typeof chunk.scores.sensitivityMultiplier === 'number' &&
    chunk.scores.sensitivityMultiplier < 0.999;

  const snippetSegments = useMemo(
    () => highlightSnippetTerms(chunk.snippet, chunk.matchedTerms ?? []),
    [chunk.snippet, chunk.matchedTerms],
  );

  const reviewedLabel = chunk.reviewedAt
    ? tx('reviewedAtMeta', { time: formatDateTime(chunk.reviewedAt) })
    : tx('unreviewedMeta');

  return (
    <article
      data-testid={`kb-inspect-chunk-card-${chunk.chunkId}`}
      style={{
        background: 'var(--acf-color-surface)',
        border: `1px solid ${
          chunk.isMasked ? 'var(--acf-color-danger-border)' : 'var(--acf-color-border)'
        }`,
        borderRadius: 'var(--acf-radius-md)',
        padding: 14,
        display: 'flex',
        flexDirection: 'column',
        gap: 12,
      }}
    >
      {/* Header row: rank, title, chunk index, sensitivity tag, open doc action */}
      <div
        style={{
          display: 'flex',
          alignItems: 'flex-start',
          justifyContent: 'space-between',
          gap: 10,
          flexWrap: 'wrap',
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            flexWrap: 'wrap',
            minWidth: 0,
            flex: '1 1 260px',
          }}
        >
          <span
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              minWidth: 26,
              height: 22,
              padding: '0 6px',
              borderRadius: 'var(--acf-radius-sm)',
              background: 'var(--acf-color-accent-soft)',
              border: '1px solid var(--acf-color-accent-line)',
              color: 'var(--acf-color-primary)',
              fontFamily: 'var(--acf-font-family-mono)',
              fontSize: 11,
              fontWeight: 700,
              fontVariantNumeric: 'tabular-nums',
            }}
          >
            #{rank}
          </span>

          <Text
            strong
            style={{
              fontSize: 14,
              color: 'var(--acf-color-text)',
              wordBreak: 'break-word',
            }}
          >
            {chunk.docTitle}
          </Text>

          <Tag
            style={{
              marginInlineEnd: 0,
              fontFamily: 'var(--acf-font-family-mono)',
              fontSize: 11,
              background: 'var(--acf-color-surface-raised)',
              borderColor: 'var(--acf-color-border)',
              color: 'var(--acf-color-text-secondary)',
            }}
          >
            {tx('chunkIndexBadge', { index: chunk.chunkIndex })}
          </Tag>

          <Tag
            data-testid={`kb-inspect-sensitivity-${chunk.chunkId}`}
            icon={sensitivityKind === 'confidential' ? <LockOutlined /> : undefined}
            style={{
              marginInlineEnd: 0,
              fontSize: 11,
              ...sensitivityStyle,
            }}
          >
            {sensitivityLabel}
          </Tag>
        </div>

        {onOpenDoc ? (
          <Button
            size="small"
            type="link"
            icon={<ExportOutlined />}
            onClick={() => onOpenDoc(chunk.docId)}
            data-testid={`kb-inspect-open-doc-${chunk.chunkId}`}
            style={{ paddingInline: 4 }}
          >
            {tx('openDocBtn')}
          </Button>
        ) : null}
      </div>

      {/* Confidential masked lock banner */}
      {chunk.isMasked ? (
        <div
          role="note"
          data-testid={`kb-inspect-masked-banner-${chunk.chunkId}`}
          style={{
            display: 'flex',
            alignItems: 'flex-start',
            gap: 10,
            padding: '10px 12px',
            borderRadius: 'var(--acf-radius-sm)',
            background: 'var(--acf-color-danger-bg)',
            border: '1px solid var(--acf-color-danger-border)',
            color: 'var(--acf-color-danger-text)',
          }}
        >
          <LockOutlined style={{ fontSize: 15, marginTop: 2, flexShrink: 0 }} />
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            <span style={{ fontSize: 13, fontWeight: 600 }}>
              {tx('maskedBannerTitle')}
            </span>
            <span style={{ fontSize: 12, opacity: 0.9 }}>
              {tx('maskedBannerDesc')}
            </span>
          </div>
        </div>
      ) : null}

      {/* Visual Score Decomposition Bars */}
      <div
        data-testid={`kb-inspect-scores-${chunk.chunkId}`}
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 7,
          padding: '10px 12px',
          borderRadius: 'var(--acf-radius-sm)',
          background: 'var(--acf-color-surface-raised)',
          border: '1px solid var(--acf-color-border)',
        }}
      >
        <ScoreBarRow
          label={tx('scoreFinal')}
          value={chunk.scores.finalScore}
          naLabel={tx('scoreVectorNA')}
          fillColor="var(--acf-color-primary)"
          emphasis
          reducedMotion={reducedMotion}
          testId={`kb-inspect-score-final-${chunk.chunkId}`}
        />
        <ScoreBarRow
          label={tx('scoreVector')}
          value={chunk.scores.vectorScore}
          naLabel={tx('scoreVectorNA')}
          fillColor="var(--acf-color-info)"
          reducedMotion={reducedMotion}
          testId={`kb-inspect-score-vector-${chunk.chunkId}`}
        />
        <ScoreBarRow
          label={tx('scoreLexical')}
          value={chunk.scores.lexicalScore}
          naLabel={tx('scoreVectorNA')}
          fillColor="var(--acf-color-success)"
          reducedMotion={reducedMotion}
          testId={`kb-inspect-score-lexical-${chunk.chunkId}`}
        />

        {/* Freshness & sensitivity multipliers */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            flexWrap: 'wrap',
            paddingTop: 4,
            borderTop: '1px dashed var(--acf-color-border)',
          }}
        >
          {hasFreshnessPenalty ? (
            <span
              data-testid={`kb-inspect-freshness-warning-${chunk.chunkId}`}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                padding: '2px 8px',
                borderRadius: 999,
                fontSize: 11,
                fontWeight: 600,
                background: 'var(--acf-color-warning-bg)',
                border: '1px solid var(--acf-color-warning-border)',
                color: 'var(--acf-color-warning-text)',
              }}
            >
              <WarningOutlined />
              {tx('freshnessWarningBadge', {
                mult: formatMultiplier(chunk.scores.freshnessMultiplier),
              })}
            </span>
          ) : (
            <span
              data-testid={`kb-inspect-freshness-ok-${chunk.chunkId}`}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                padding: '2px 8px',
                borderRadius: 999,
                fontSize: 11,
                background: 'var(--acf-color-surface)',
                border: '1px solid var(--acf-color-border)',
                color: 'var(--acf-color-text-secondary)',
                fontFamily: 'var(--acf-font-family-mono)',
              }}
            >
              {tx('freshnessOkBadge', {
                mult: formatMultiplier(chunk.scores.freshnessMultiplier),
              })}
            </span>
          )}

          <span
            data-testid={`kb-inspect-sensitivity-mult-${chunk.chunkId}`}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              padding: '2px 8px',
              borderRadius: 999,
              fontSize: 11,
              fontFamily: 'var(--acf-font-family-mono)',
              background: hasSensitivityPenalty
                ? 'var(--acf-color-warning-bg)'
                : 'var(--acf-color-surface)',
              border: `1px solid ${
                hasSensitivityPenalty
                  ? 'var(--acf-color-warning-border)'
                  : 'var(--acf-color-border)'
              }`,
              color: hasSensitivityPenalty
                ? 'var(--acf-color-warning-text)'
                : 'var(--acf-color-text-secondary)',
            }}
          >
            {tx('sensitivityMultBadge', {
              mult: formatMultiplier(chunk.scores.sensitivityMultiplier),
            })}
          </span>
        </div>
      </div>

      {/* Highlighted snippet preview (safe React spans, zero innerHTML) */}
      <div
        data-testid={`kb-inspect-snippet-${chunk.chunkId}`}
        style={{
          padding: '10px 12px',
          borderRadius: 'var(--acf-radius-sm)',
          background: 'var(--acf-color-bg)',
          border: '1px solid var(--acf-color-border)',
          fontSize: 13,
          lineHeight: 1.6,
          color: chunk.isMasked
            ? 'var(--acf-color-text-tertiary)'
            : 'var(--acf-color-text)',
          whiteSpace: 'pre-wrap',
          wordBreak: 'break-word',
          fontStyle: chunk.isMasked ? 'italic' : 'normal',
        }}
      >
        {snippetSegments.length === 0 ? (
          <span style={{ color: 'var(--acf-color-text-tertiary)' }}>
            {tx('snippetEmpty')}
          </span>
        ) : (
          snippetSegments.map((seg, i) =>
            seg.matched ? (
              <span
                key={i}
                data-testid="kb-inspect-highlight"
                data-matched="true"
                style={{
                  background: 'var(--acf-color-warning-bg)',
                  color: 'var(--acf-color-warning-text)',
                  border: '1px solid var(--acf-color-warning-border)',
                  borderRadius: 3,
                  padding: '0 3px',
                  fontWeight: 600,
                }}
              >
                {seg.text}
              </span>
            ) : (
              <span key={i}>{seg.text}</span>
            ),
          )
        )}
      </div>

      {/* Footer metadata: charCount, reviewedAt (via formatDateTime), matchedTerms */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          flexWrap: 'wrap',
          fontSize: 12,
          color: 'var(--acf-color-text-tertiary)',
        }}
      >
        <Space size={12} wrap>
          <span style={{ fontFamily: 'var(--acf-font-family-mono)' }}>
            {tx('charCountMeta', { count: chunk.charCount })}
          </span>
          <span
            data-testid={`kb-inspect-reviewed-${chunk.chunkId}`}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}
          >
            <ClockCircleOutlined />
            {reviewedLabel}
          </span>
        </Space>

        {chunk.matchedTerms.length > 0 ? (
          <Space size={4} wrap align="center">
            <span style={{ fontSize: 11 }}>{tx('matchedTermsMeta')}</span>
            {chunk.matchedTerms.map((term) => (
              <Tag
                key={term}
                style={{
                  marginInlineEnd: 0,
                  fontSize: 11,
                  fontFamily: 'var(--acf-font-family-mono)',
                  background: 'var(--acf-color-accent-soft)',
                  borderColor: 'var(--acf-color-accent-line)',
                  color: 'var(--acf-color-primary)',
                }}
              >
                {term}
              </Tag>
            ))}
          </Space>
        ) : null}
      </div>
    </article>
  );
}

// ─── Main Drawer Component ───────────────────────────────────────────────────

export function KbRetrievalInspectorDrawer({
  open,
  onClose,
  projectId,
  kbDocIds,
  initialQuery,
  onOpenDoc,
}: KbRetrievalInspectorDrawerProps) {
  const { tx } = useInspectorText();
  const isMobile = useIsMobile();
  const reducedMotion = useReducedMotion();
  const drawerA11y = useDrawerA11y();
  const raceGuard = useRaceGuard();
  const abortRef = useRef<AbortController | null>(null);

  const [query, setQuery] = useState(initialQuery ?? '');
  const [tuning, setTuning] = useState<KbRetrievalTuningState>(() => ({
    ...KB_RETRIEVAL_INSPECT_DEFAULTS,
  }));
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<KbRetrievalInspectResponse | null>(null);
  const [error, setError] = useState<unknown>(null);

  const runInspect = useCallback(
    async (
      overrideQuery?: string,
      overrideTuning?: KbRetrievalTuningState,
    ) => {
      const effectiveQuery = (overrideQuery ?? query).trim();
      if (!effectiveQuery) return;
      const effectiveTuning = overrideTuning ?? tuning;

      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      const seq = raceGuard.next();

      setLoading(true);
      setError(null);

      const payload: KbRetrievalInspectRequest = {
        query: effectiveQuery,
        topK: clamp(
          Math.round(effectiveTuning.topK),
          KB_RETRIEVAL_INSPECT_LIMITS.topKMin,
          KB_RETRIEVAL_INSPECT_LIMITS.topKMax,
        ),
        minScore: round2(
          clamp(
            effectiveTuning.minScore,
            KB_RETRIEVAL_INSPECT_LIMITS.minScoreMin,
            KB_RETRIEVAL_INSPECT_LIMITS.minScoreMax,
          ),
        ),
        vectorWeight: round2(clamp(effectiveTuning.vectorWeight, 0, 1)),
        lexicalWeight: round2(clamp(effectiveTuning.lexicalWeight, 0, 1)),
        includeUnreviewedPenalty: effectiveTuning.includeUnreviewedPenalty,
      };
      if (projectId) payload.projectId = projectId;
      if (kbDocIds && kbDocIds.length > 0) payload.kbDocIds = kbDocIds;

      try {
        const response = await inspectKbRetrieval(payload, controller.signal);
        if (controller.signal.aborted || !raceGuard.isLatest(seq)) return;
        setResult(response);
      } catch (err: unknown) {
        if (
          controller.signal.aborted ||
          isAbortLikeError(err) ||
          !raceGuard.isLatest(seq)
        ) {
          return;
        }
        setError(err);
      } finally {
        if (raceGuard.isLatest(seq)) {
          setLoading(false);
        }
      }
    },
    [kbDocIds, projectId, query, raceGuard, tuning],
  );

  const handleCancelRequest = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    raceGuard.next();
    setLoading(false);
  }, [raceGuard]);

  // Abort any in-flight inspection when the drawer closes or unmounts.
  // When opening with a non-empty `initialQuery`, prefill and auto-run once.
  const prevOpenRef = useRef(false);
  useEffect(() => {
    const wasOpen = prevOpenRef.current;
    prevOpenRef.current = open;

    if (!open) {
      abortRef.current?.abort();
      abortRef.current = null;
      raceGuard.next();
      setLoading(false);
      return undefined;
    }

    if (!wasOpen && initialQuery !== undefined) {
      setQuery(initialQuery);
      if (initialQuery.trim().length > 0) {
        void runInspect(initialQuery);
      }
    }

    return () => {
      abortRef.current?.abort();
      abortRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialQuery]);

  const handleVectorWeightChange = useCallback((rawVal: number | null) => {
    if (rawVal === null || !Number.isFinite(rawVal)) return;
    const vectorWeight = round2(clamp(rawVal, 0, 1));
    const lexicalWeight = round2(1 - vectorWeight);
    setTuning((prev) => ({ ...prev, vectorWeight, lexicalWeight }));
  }, []);

  const handleTopKChange = useCallback((rawVal: number | null) => {
    if (rawVal === null || !Number.isFinite(rawVal)) return;
    const topK = clamp(
      Math.round(rawVal),
      KB_RETRIEVAL_INSPECT_LIMITS.topKMin,
      KB_RETRIEVAL_INSPECT_LIMITS.topKMax,
    );
    setTuning((prev) => ({ ...prev, topK }));
  }, []);

  const handleMinScoreChange = useCallback((rawVal: number | null) => {
    if (rawVal === null || !Number.isFinite(rawVal)) return;
    const minScore = round2(
      clamp(
        rawVal,
        KB_RETRIEVAL_INSPECT_LIMITS.minScoreMin,
        KB_RETRIEVAL_INSPECT_LIMITS.minScoreMax,
      ),
    );
    setTuning((prev) => ({ ...prev, minScore }));
  }, []);

  const handleResetTuning = useCallback(() => {
    setTuning({ ...KB_RETRIEVAL_INSPECT_DEFAULTS });
  }, []);

  const handleRelaxMinScore = useCallback(() => {
    const nextTuning: KbRetrievalTuningState = { ...tuning, minScore: 0 };
    setTuning(nextTuning);
    void runInspect(query, nextTuning);
  }, [query, runInspect, tuning]);

  const vectorPct = Math.round(tuning.vectorWeight * 100);
  const lexicalPct = Math.round(tuning.lexicalWeight * 100);
  const canSubmit = query.trim().length > 0;

  const tuningCollapseItems = useMemo(
    () => [
      {
        key: 'tuning',
        label: (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              flexWrap: 'wrap',
              width: '100%',
            }}
          >
            <Space size={6}>
              <SlidersOutlined style={{ color: 'var(--acf-color-primary)' }} />
              <span style={{ fontWeight: 600, color: 'var(--acf-color-text)' }}>
                {tx('tuningTitle')}
              </span>
            </Space>
            <Space size={4} wrap>
              <Tag
                style={{
                  marginInlineEnd: 0,
                  fontSize: 11,
                  fontFamily: 'var(--acf-font-family-mono)',
                }}
              >
                {tx('summaryTopKChip', { k: tuning.topK })}
              </Tag>
              <Tag
                style={{
                  marginInlineEnd: 0,
                  fontSize: 11,
                  fontFamily: 'var(--acf-font-family-mono)',
                }}
              >
                {tx('summaryMinChip', { score: tuning.minScore.toFixed(2) })}
              </Tag>
              <Tag
                style={{
                  marginInlineEnd: 0,
                  fontSize: 11,
                  fontFamily: 'var(--acf-font-family-mono)',
                }}
              >
                {tx('summaryWeightChip', { vec: vectorPct, lex: lexicalPct })}
              </Tag>
              <Tag
                color={tuning.includeUnreviewedPenalty ? 'warning' : 'default'}
                style={{ marginInlineEnd: 0, fontSize: 11 }}
              >
                {tuning.includeUnreviewedPenalty
                  ? tx('summaryPenaltyOn')
                  : tx('summaryPenaltyOff')}
              </Tag>
            </Space>
          </div>
        ),
        children: (
          <div
            data-testid="kb-inspect-tuning-body"
            style={{ display: 'flex', flexDirection: 'column', gap: 16 }}
          >
            {/* Top K Slider (1..30) */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                }}
              >
                <Text strong style={{ fontSize: 13 }}>
                  {tx('tuningTopKLabel')}
                </Text>
                <InputNumber
                  size="small"
                  min={KB_RETRIEVAL_INSPECT_LIMITS.topKMin}
                  max={KB_RETRIEVAL_INSPECT_LIMITS.topKMax}
                  step={1}
                  value={tuning.topK}
                  onChange={handleTopKChange}
                  aria-label={tx('tuningTopKLabel')}
                  data-testid="kb-inspect-topk-input"
                  style={{ width: 72 }}
                />
              </div>
              <Slider
                min={KB_RETRIEVAL_INSPECT_LIMITS.topKMin}
                max={KB_RETRIEVAL_INSPECT_LIMITS.topKMax}
                step={1}
                value={tuning.topK}
                onChange={handleTopKChange}
                marks={{ 1: '1', 10: '10', 20: '20', 30: '30' }}
                tooltip={{ open: false }}
              />
              <Text type="secondary" style={{ fontSize: 12 }}>
                {tx('tuningTopKHelp')}
              </Text>
            </div>

            {/* Min Score Slider (0..1) */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                }}
              >
                <Text strong style={{ fontSize: 13 }}>
                  {tx('tuningMinScoreLabel')}
                </Text>
                <InputNumber
                  size="small"
                  min={KB_RETRIEVAL_INSPECT_LIMITS.minScoreMin}
                  max={KB_RETRIEVAL_INSPECT_LIMITS.minScoreMax}
                  step={KB_RETRIEVAL_INSPECT_LIMITS.minScoreStep}
                  value={tuning.minScore}
                  onChange={handleMinScoreChange}
                  aria-label={tx('tuningMinScoreLabel')}
                  data-testid="kb-inspect-minscore-input"
                  style={{ width: 72 }}
                />
              </div>
              <Slider
                min={KB_RETRIEVAL_INSPECT_LIMITS.minScoreMin}
                max={KB_RETRIEVAL_INSPECT_LIMITS.minScoreMax}
                step={KB_RETRIEVAL_INSPECT_LIMITS.minScoreStep}
                value={tuning.minScore}
                onChange={handleMinScoreChange}
                marks={{ 0: '0.0', 0.25: '0.25', 0.5: '0.5', 0.75: '0.75', 1: '1.0' }}
                tooltip={{ open: false }}
              />
              <Text type="secondary" style={{ fontSize: 12 }}>
                {tx('tuningMinScoreHelp')}
              </Text>
            </div>

            {/* Vector / Lexical Weight Balance Slider */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  flexWrap: 'wrap',
                }}
              >
                <Text strong style={{ fontSize: 13 }}>
                  {tx('tuningWeightBalanceLabel')}
                </Text>
                <InputNumber
                  size="small"
                  min={0}
                  max={1}
                  step={KB_RETRIEVAL_INSPECT_LIMITS.weightStep}
                  value={tuning.vectorWeight}
                  onChange={handleVectorWeightChange}
                  aria-label={tx('tuningWeightBalanceLabel')}
                  data-testid="kb-inspect-vector-weight-input"
                  style={{ width: 72 }}
                />
              </div>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  fontSize: 12,
                  fontFamily: 'var(--acf-font-family-mono)',
                }}
              >
                <span
                  data-testid="kb-inspect-vector-weight-label"
                  style={{ color: 'var(--acf-color-info-text)', fontWeight: 600 }}
                >
                  {tx('tuningVectorLabel', {
                    weight: tuning.vectorWeight.toFixed(2),
                    pct: vectorPct,
                  })}
                </span>
                <span
                  data-testid="kb-inspect-lexical-weight-label"
                  style={{ color: 'var(--acf-color-success-text)', fontWeight: 600 }}
                >
                  {tx('tuningLexicalLabel', {
                    weight: tuning.lexicalWeight.toFixed(2),
                    pct: lexicalPct,
                  })}
                </span>
              </div>
              {/* Visual split ratio bar */}
              <div
                aria-hidden="true"
                style={{
                  display: 'flex',
                  width: '100%',
                  height: 6,
                  borderRadius: 999,
                  overflow: 'hidden',
                  border: '1px solid var(--acf-color-border)',
                  background: 'var(--acf-color-surface-raised)',
                }}
              >
                <div
                  style={{
                    width: `${vectorPct}%`,
                    background: 'var(--acf-color-info)',
                    transitionProperty: 'width',
                    transitionDuration: reducedMotion ? '0ms' : '160ms',
                    transitionTimingFunction: 'ease',
                  }}
                />
                <div
                  style={{
                    width: `${lexicalPct}%`,
                    background: 'var(--acf-color-success)',
                    transitionProperty: 'width',
                    transitionDuration: reducedMotion ? '0ms' : '160ms',
                    transitionTimingFunction: 'ease',
                  }}
                />
              </div>
              <Slider
                min={0}
                max={1}
                step={KB_RETRIEVAL_INSPECT_LIMITS.weightStep}
                value={tuning.vectorWeight}
                onChange={handleVectorWeightChange}
                marks={{ 0: '0 / 1', 0.5: '0.5 / 0.5', 1: '1 / 0' }}
                tooltip={{ open: false }}
              />
              <Text type="secondary" style={{ fontSize: 12 }}>
                {tx('tuningWeightBalanceHelp')}
              </Text>
            </div>

            {/* Unreviewed Freshness Penalty Switch + Reset */}
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 12,
                paddingTop: 10,
                borderTop: '1px solid var(--acf-color-border)',
                flexWrap: 'wrap',
              }}
            >
              <div style={{ display: 'flex', flexDirection: 'column', gap: 2, flex: '1 1 240px' }}>
                <Text strong style={{ fontSize: 13 }}>
                  {tx('tuningPenaltyLabel')}
                </Text>
                <Text type="secondary" style={{ fontSize: 12 }}>
                  {tx('tuningPenaltyHelp')}
                </Text>
              </div>
              <Space size={10}>
                <Switch
                  checked={tuning.includeUnreviewedPenalty}
                  onChange={(checked) =>
                    setTuning((prev) => ({
                      ...prev,
                      includeUnreviewedPenalty: checked,
                    }))
                  }
                  aria-label={tx('tuningPenaltyLabel')}
                  data-testid="kb-inspect-penalty-switch"
                />
                <Button
                  size="small"
                  icon={<ReloadOutlined />}
                  onClick={handleResetTuning}
                  data-testid="kb-inspect-reset-tuning-btn"
                >
                  {tx('tuningResetBtn')}
                </Button>
              </Space>
            </div>
          </div>
        ),
      },
    ],
    [
      handleMinScoreChange,
      handleResetTuning,
      handleTopKChange,
      handleVectorWeightChange,
      lexicalPct,
      reducedMotion,
      tuning.includeUnreviewedPenalty,
      tuning.lexicalWeight,
      tuning.minScore,
      tuning.topK,
      tuning.vectorWeight,
      tx,
      vectorPct,
    ],
  );

  const kpiCardStyle: CSSProperties = {
    background: 'var(--acf-color-surface)',
    border: '1px solid var(--acf-color-border)',
    borderRadius: 'var(--acf-radius-md)',
    padding: '10px 12px',
    display: 'flex',
    flexDirection: 'column',
    gap: 4,
    minWidth: 0,
  };

  return (
    <Drawer
      open={open}
      onClose={onClose}
      afterOpenChange={drawerA11y.afterOpenChange}
      size={isMobile ? '100%' : 760}
      destroyOnHidden
      data-testid="kb-retrieval-inspector-drawer"
      title={
        <Space size={8} wrap align="center">
          <ExperimentOutlined style={{ color: 'var(--acf-color-primary)' }} />
          <span>{tx('drawerTitle')}</span>
          <Tag
            style={{
              marginInlineEnd: 0,
              fontSize: 11,
              fontWeight: 400,
              background: 'var(--acf-color-accent-soft)',
              borderColor: 'var(--acf-color-accent-line)',
              color: 'var(--acf-color-primary)',
            }}
          >
            {tx('drawerSubtitle')}
          </Tag>
        </Space>
      }
    >
      <div
        data-testid="kb-retrieval-inspector-body"
        data-reduced-motion={reducedMotion ? 'true' : 'false'}
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 16,
          color: 'var(--acf-color-text)',
        }}
      >
        {/* Active scope tags (when scoped to project or specific KB docs) */}
        {projectId || (kbDocIds && kbDocIds.length > 0) ? (
          <Space size={6} wrap data-testid="kb-inspect-scope-bar">
            {projectId ? (
              <Tag
                color="blue"
                style={{ marginInlineEnd: 0, fontFamily: 'var(--acf-font-family-mono)', fontSize: 11 }}
              >
                {tx('scopeProjectTag', { id: projectId })}
              </Tag>
            ) : null}
            {kbDocIds && kbDocIds.length > 0 ? (
              <Tag
                color="purple"
                style={{ marginInlineEnd: 0, fontSize: 11 }}
              >
                {tx('scopeDocsTag', { count: kbDocIds.length })}
              </Tag>
            ) : null}
          </Space>
        ) : null}

        {/* Search input + Run Inspect / Cancel controls */}
        <div
          style={{
            display: 'flex',
            gap: 8,
            alignItems: 'center',
            flexWrap: isMobile ? 'wrap' : 'nowrap',
          }}
        >
          <Input
            allowClear
            size="large"
            prefix={<SearchOutlined style={{ color: 'var(--acf-color-text-tertiary)' }} />}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onPressEnter={() => void runInspect()}
            placeholder={tx('queryPlaceholder')}
            aria-label={tx('queryAriaLabel')}
            data-testid="kb-inspect-query-input"
            style={{ flex: '1 1 260px' }}
          />
          <Button
            type="primary"
            size="large"
            icon={<FileSearchOutlined />}
            disabled={!canSubmit}
            onClick={() => void runInspect()}
            data-testid="kb-inspect-run-btn"
          >
            {tx('runInspectBtn')}
          </Button>
          {loading ? (
            <Button
              size="large"
              danger
              icon={<CloseCircleOutlined />}
              onClick={handleCancelRequest}
              data-testid="kb-inspect-cancel-btn"
            >
              {tx('cancelBtn')}
            </Button>
          ) : null}
        </div>

        {/* Collapsible Tuning Controls */}
        <Collapse
          size="small"
          items={tuningCollapseItems}
          data-testid="kb-inspect-tuning-collapse"
          style={{
            background: 'var(--acf-color-surface)',
            borderColor: 'var(--acf-color-border)',
          }}
        />

        {/* Error state */}
        {error !== null ? (
          <StateError
            error={error}
            title={tx('errorTitle')}
            onRetry={() => void runInspect()}
          />
        ) : null}

        {/* First-load spinner vs results */}
        {loading && result === null ? (
          <div
            role="status"
            aria-live="polite"
            aria-busy="true"
            data-testid="kb-inspect-loading"
            style={{
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 12,
              padding: '44px 16px',
              borderRadius: 'var(--acf-radius-md)',
              background: 'var(--acf-color-surface-raised)',
              border: '1px solid var(--acf-color-border)',
            }}
          >
            <Spin />
            <Text type="secondary">{tx('loadingTip')}</Text>
          </div>
        ) : result === null && error === null ? (
          <div
            data-testid="kb-inspect-idle"
            style={{
              padding: '36px 20px',
              borderRadius: 'var(--acf-radius-md)',
              background: 'var(--acf-color-surface-raised)',
              border: '1px dashed var(--acf-color-border-strong)',
              textAlign: 'center',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: 8,
            }}
          >
            <FileSearchOutlined
              style={{ fontSize: 28, color: 'var(--acf-color-primary)' }}
            />
            <Text strong style={{ fontSize: 14, color: 'var(--acf-color-text)' }}>
              {tx('idleTitle')}
            </Text>
            <Text
              type="secondary"
              style={{
                fontSize: 13,
                maxWidth: 520,
                color: 'var(--acf-color-text-secondary)',
              }}
            >
              {tx('idleDesc')}
            </Text>
          </div>
        ) : result !== null ? (
          <Spin spinning={loading}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              {/* Summary KPI strip */}
              <section
                aria-label={tx('drawerSubtitle')}
                data-testid="kb-inspect-summary"
                style={{ display: 'flex', flexDirection: 'column', gap: 10 }}
              >
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: isMobile
                      ? 'minmax(0, 1fr)'
                      : 'repeat(3, minmax(0, 1fr))',
                    gap: 10,
                  }}
                >
                  {/* KPI 1: Mode badge */}
                  <div style={kpiCardStyle}>
                    <span
                      style={{
                        fontSize: 11,
                        color: 'var(--acf-color-text-tertiary)',
                        fontWeight: 500,
                      }}
                    >
                      {tx('kpiModeLabel')}
                    </span>
                    <div>
                      <Tooltip
                        title={
                          result.mode === 'hybrid'
                            ? tx('modeHybridSub')
                            : tx('modeLexicalFallbackSub')
                        }
                      >
                        <Tag
                          data-testid="kb-inspect-mode-badge"
                          icon={
                            result.mode === 'hybrid' ? (
                              <ThunderboltOutlined />
                            ) : (
                              <WarningOutlined />
                            )
                          }
                          style={{
                            marginInlineEnd: 0,
                            fontWeight: 600,
                            background:
                              result.mode === 'hybrid'
                                ? 'var(--acf-color-info-bg)'
                                : 'var(--acf-color-warning-bg)',
                            borderColor:
                              result.mode === 'hybrid'
                                ? 'var(--acf-color-info-border)'
                                : 'var(--acf-color-warning-border)',
                            color:
                              result.mode === 'hybrid'
                                ? 'var(--acf-color-info-text)'
                                : 'var(--acf-color-warning-text)',
                          }}
                        >
                          {result.mode === 'hybrid'
                            ? tx('modeHybrid')
                            : tx('modeLexicalFallback')}
                        </Tag>
                      </Tooltip>
                    </div>
                    <span
                      style={{
                        fontSize: 11,
                        color: 'var(--acf-color-text-secondary)',
                      }}
                    >
                      {result.mode === 'hybrid'
                        ? tx('modeHybridSub')
                        : tx('modeLexicalFallbackSub')}
                    </span>
                  </div>

                  {/* KPI 2: Elapsed ms */}
                  <div style={kpiCardStyle}>
                    <span
                      style={{
                        fontSize: 11,
                        color: 'var(--acf-color-text-tertiary)',
                        fontWeight: 500,
                      }}
                    >
                      {tx('kpiElapsedLabel')}
                    </span>
                    <span
                      data-testid="kb-inspect-elapsed"
                      style={{
                        fontSize: 20,
                        fontWeight: 700,
                        lineHeight: 1.2,
                        fontFamily: 'var(--acf-font-family-mono)',
                        fontVariantNumeric: 'tabular-nums',
                        color: 'var(--acf-color-text)',
                      }}
                    >
                      {formatElapsedMs(result.elapsedMs)}
                    </span>
                    <span
                      style={{
                        fontSize: 11,
                        color: 'var(--acf-color-text-secondary)',
                      }}
                    >
                      {tx('kpiElapsedSub')}
                    </span>
                  </div>

                  {/* KPI 3: Returned vs Candidate count */}
                  <div style={kpiCardStyle}>
                    <span
                      style={{
                        fontSize: 11,
                        color: 'var(--acf-color-text-tertiary)',
                        fontWeight: 500,
                      }}
                    >
                      {tx('kpiCountsLabel')}
                    </span>
                    <span
                      data-testid="kb-inspect-counts"
                      style={{
                        fontSize: 20,
                        fontWeight: 700,
                        lineHeight: 1.2,
                        fontFamily: 'var(--acf-font-family-mono)',
                        fontVariantNumeric: 'tabular-nums',
                        color: 'var(--acf-color-text)',
                      }}
                    >
                      {result.returnedCount} / {result.candidateCount}
                    </span>
                    <span
                      style={{
                        fontSize: 11,
                        color: 'var(--acf-color-text-secondary)',
                      }}
                    >
                      {tx('kpiCountsSub')}
                    </span>
                  </div>
                </div>

                {/* Tokenized query term chips */}
                <div
                  data-testid="kb-inspect-terms"
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    flexWrap: 'wrap',
                    padding: '8px 12px',
                    borderRadius: 'var(--acf-radius-sm)',
                    background: 'var(--acf-color-surface-raised)',
                    border: '1px solid var(--acf-color-border)',
                  }}
                >
                  <span
                    style={{
                      fontSize: 12,
                      fontWeight: 600,
                      color: 'var(--acf-color-text-secondary)',
                    }}
                  >
                    {tx('termsLabel')}
                  </span>
                  {result.normalizedTerms.length > 0 ? (
                    result.normalizedTerms.map((term, idx) => (
                      <Tag
                        key={`${term}-${idx}`}
                        data-testid="kb-inspect-term-chip"
                        style={{
                          marginInlineEnd: 0,
                          fontFamily: 'var(--acf-font-family-mono)',
                          fontSize: 12,
                          background: 'var(--acf-color-surface)',
                          borderColor: 'var(--acf-color-border-strong)',
                          color: 'var(--acf-color-text)',
                        }}
                      >
                        {term}
                      </Tag>
                    ))
                  ) : (
                    <span
                      style={{
                        fontSize: 12,
                        color: 'var(--acf-color-text-tertiary)',
                      }}
                    >
                      {tx('termsEmpty')}
                    </span>
                  )}
                </div>
              </section>

              {/* Per-chunk cards or no-match empty state */}
              {result.chunks.length === 0 ? (
                <div
                  data-testid="kb-inspect-empty-chunks"
                  style={{
                    padding: '28px 16px',
                    borderRadius: 'var(--acf-radius-md)',
                    background: 'var(--acf-color-surface)',
                    border: '1px solid var(--acf-color-border)',
                  }}
                >
                  <Empty
                    image={Empty.PRESENTED_IMAGE_SIMPLE}
                    description={
                      <Space orientation="vertical" size={4}>
                        <Text strong>{tx('emptyChunksTitle')}</Text>
                        <Text type="secondary" style={{ fontSize: 12 }}>
                          {tx('emptyChunksDesc')}
                        </Text>
                      </Space>
                    }
                  >
                    {tuning.minScore > 0 ? (
                      <Button
                        size="small"
                        onClick={handleRelaxMinScore}
                        data-testid="kb-inspect-relax-minscore-btn"
                      >
                        {tx('relaxMinScoreBtn')}
                      </Button>
                    ) : null}
                  </Empty>
                </div>
              ) : (
                <div
                  data-testid="kb-inspect-chunk-list"
                  style={{ display: 'flex', flexDirection: 'column', gap: 12 }}
                >
                  {result.chunks.map((chunk, idx) => (
                    <ChunkResultCard
                      key={chunk.chunkId}
                      chunk={chunk}
                      rank={idx + 1}
                      tx={tx}
                      reducedMotion={reducedMotion}
                      onOpenDoc={onOpenDoc}
                    />
                  ))}
                </div>
              )}
            </div>
          </Spin>
        ) : null}
      </div>
    </Drawer>
  );
}

export default KbRetrievalInspectorDrawer;

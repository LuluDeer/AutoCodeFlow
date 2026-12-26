import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { Alert, Button, Empty, Modal, Space, Spin, Typography } from 'antd';
import {
  CheckOutlined, CheckSquareOutlined, CopyOutlined,
  DownloadOutlined, ReloadOutlined, SafetyCertificateOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import '../../i18n';
import { downloadBlobSafely, fetchSessionRawTranscript, formatReportBytes } from '../../api/sessionExport';
import { stripActorPrefix } from '../../pages/workbench/format';
import { copyText } from '../../utils/clipboard';
import { getErrMsg } from '../../utils/error';
import { prefersReducedMotion } from '../../utils/scroll-reduced';
import { message } from '../../utils/toast';
import { maskSecretsInText } from './composer-smart-paste.util';

export interface SelectiveExportStepInput {
  seq: number;
  role: string;
  content?: string | null;
  contentPreview?: string | null;
  reasoning?: string | null;
  summary?: string | null;
  toolCallsJson?: unknown[] | null;
  createdAt?: string | null;
  model?: string | null;
}

export interface SelectiveExportModalProps {
  open: boolean;
  sessionId: string;
  sessionTitle?: string | null;
  /** Pre-loaded session steps; when omitted, fetches the session transcript on open. */
  steps?: readonly SelectiveExportStepInput[];
  onClose: () => void;
}

type SelectiveRoleKind = 'user' | 'assistant' | 'tool' | 'approval' | 'error' | 'system';

interface NormalizedSelectiveStep {
  seq: number;
  role: string;
  roleKind: SelectiveRoleKind;
  isQa: boolean;
  body: string;
  preview: string;
  redactedCount: number;
  createdAt: string | null;
}

interface SelectiveCopy {
  modalTitle: string;
  pickAll: string;
  pickQa: string;
  pickLatest4: string;
  pickClear: string;
  selectedCount: (selected: number, total: number) => string;
  shiftHint: string;
  stepListTitle: string;
  previewTitle: string;
  loadingSteps: string;
  loadErrorTitle: string;
  loadErrorFallback: string;
  retry: string;
  emptySteps: string;
  emptySelection: string;
  emptyStepBody: string;
  redactedActive: string;
  redactedCount: (n: number) => string;
  footerNotice: string;
  close: string;
  copyMarkdown: string;
  copied: string;
  downloadMd: string;
  toastCopied: string;
  toastCopyFailed: string;
  toastDownloaded: (filename: string) => string;
  defaultSessionHeading: string;
  metaLine: (shortId: string, selected: number, total: number, exportedAt: string) => string;
  toolCallsHeading: string;
  roles: Record<SelectiveRoleKind, string>;
}

const COPY_ZH: SelectiveCopy = {
  modalTitle: '精选步骤导出',
  pickAll: '全选',
  pickQa: '仅问答',
  pickLatest4: '最近 4 轮',
  pickClear: '清空',
  selectedCount: (selected, total) => `已选 ${selected} / ${total} 步`,
  shiftHint: '支持 Shift+点击 连选区间',
  stepListTitle: '选择要导出的步骤',
  previewTitle: '脱敏 Markdown 实时预览',
  loadingSteps: '正在加载会话步骤…',
  loadErrorTitle: '加载会话步骤失败',
  loadErrorFallback: '无法获取会话步骤列表，请稍后重试。',
  retry: '重试',
  emptySteps: '当前会话暂无可导出的步骤',
  emptySelection: '请从左侧至少勾选 1 个步骤以生成 Markdown 摘要',
  emptyStepBody: '（无文本正文）',
  redactedActive: '客户端实时脱敏保护中',
  redactedCount: (n) => `已自动脱敏 ${n} 处敏感凭据`,
  footerNotice: '客户端实时脱敏凭据与密钥 · 适用于工单 / 事故复盘 / 群聊同步',
  close: '关闭',
  copyMarkdown: '复制 Markdown',
  copied: '已复制',
  downloadMd: '下载 .md',
  toastCopied: '已复制精选 Markdown 到剪贴板',
  toastCopyFailed: '写入剪贴板失败，请检查浏览器权限或手动从右侧复制',
  toastDownloaded: (filename) => `已开始下载 ${filename}`,
  defaultSessionHeading: '会话精选记录',
  metaLine: (shortId, selected, total, exportedAt) =>
    `> 会话：\`${shortId}\` · 精选步骤：${selected}/${total} · 导出时间：${exportedAt}`,
  toolCallsHeading: '工具调用',
  roles: { user: '用户', assistant: '助手', tool: '工具', approval: '审批', error: '错误', system: '系统' },
};

const COPY_EN: SelectiveCopy = {
  modalTitle: 'Selective Step Export',
  pickAll: 'Select All',
  pickQa: 'Q&A Only',
  pickLatest4: 'Latest 4',
  pickClear: 'Clear',
  selectedCount: (selected, total) => `Selected ${selected} / ${total}`,
  shiftHint: 'Shift+Click to select a range',
  stepListTitle: 'Pick steps to export',
  previewTitle: 'Live Redacted Markdown Preview',
  loadingSteps: 'Loading session steps…',
  loadErrorTitle: 'Failed to load session steps',
  loadErrorFallback: 'Unable to load session steps. Please try again.',
  retry: 'Retry',
  emptySteps: 'This session has no exportable steps yet',
  emptySelection: 'Select at least 1 step on the left to generate Markdown',
  emptyStepBody: '(No text content)',
  redactedActive: 'Client-side secret redaction active',
  redactedCount: (n) => `Redacted ${n} secret(s)`,
  footerNotice: 'Secrets scrubbed client-side · Ready for Jira, postmortems, or chat',
  close: 'Close',
  copyMarkdown: 'Copy Markdown',
  copied: 'Copied',
  downloadMd: 'Download .md',
  toastCopied: 'Selected Markdown copied to clipboard',
  toastCopyFailed: 'Clipboard copy failed. Check browser permissions or copy from preview.',
  toastDownloaded: (filename) => `Downloading ${filename}`,
  defaultSessionHeading: 'Selected Session Excerpt',
  metaLine: (shortId, selected, total, exportedAt) =>
    `> Session: \`${shortId}\` · Selected: ${selected}/${total} steps · Exported: ${exportedAt}`,
  toolCallsHeading: 'Tool calls',
  roles: { user: 'User', assistant: 'Assistant', tool: 'Tool', approval: 'Approval', error: 'Error', system: 'System' },
};

const ROLE_BADGE_TOKENS: Record<SelectiveRoleKind, { bg: string; border: string; text: string }> = {
  user: { bg: 'var(--acf-color-info-bg)', border: 'var(--acf-color-info-border)', text: 'var(--acf-color-info-text)' },
  assistant: { bg: 'var(--acf-color-success-bg)', border: 'var(--acf-color-success-border)', text: 'var(--acf-color-success-text)' },
  tool: { bg: 'var(--acf-color-warning-bg)', border: 'var(--acf-color-warning-border)', text: 'var(--acf-color-warning-text)' },
  approval: { bg: 'var(--acf-color-neutral-bg)', border: 'var(--acf-color-neutral-border)', text: 'var(--acf-color-neutral-text)' },
  error: { bg: 'var(--acf-color-danger-bg)', border: 'var(--acf-color-danger-border)', text: 'var(--acf-color-danger-text)' },
  system: { bg: 'var(--acf-color-neutral-bg)', border: 'var(--acf-color-neutral-border)', text: 'var(--acf-color-neutral-text)' },
};

const PANE_SHELL_STYLE: CSSProperties = {
  display: 'flex', flexDirection: 'column', border: '1px solid var(--acf-color-border)',
  borderRadius: 'var(--acf-radius-md)', background: 'var(--acf-color-surface)', overflow: 'hidden',
};

const PANE_HEADER_STYLE: CSSProperties = {
  padding: '8px 12px', borderBottom: '1px solid var(--acf-color-border)',
  background: 'var(--acf-color-surface-raised)', display: 'flex',
  alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap',
};

const PREVIEW_CHAR_LIMIT = 140;

function asString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function formatToolCallsSummary(toolCallsJson: unknown[] | null | undefined): string {
  if (!Array.isArray(toolCallsJson) || toolCallsJson.length === 0) return '';
  const names: string[] = [];
  for (const entry of toolCallsJson) {
    if (!entry || typeof entry !== 'object') continue;
    const rec = entry as Record<string, unknown>;
    const fn = rec.function && typeof rec.function === 'object' ? (rec.function as Record<string, unknown>) : null;
    const name = asString(rec.name) || asString(rec.toolName) || asString(fn?.name);
    if (name) names.push(`\`${name}\``);
  }
  return names.length > 0 ? names.join(', ') : `${toolCallsJson.length} tool call(s)`;
}

function classifyRoleKind(rawRole: string, hasTextBody: boolean, hasToolCalls: boolean): SelectiveRoleKind {
  const role = rawRole.trim().toLowerCase();
  if (role === 'user') return 'user';
  if (role.includes('error') || role.includes('fail')) return 'error';
  if (role.includes('approval')) return 'approval';
  if (role === 'tool' || role === 'tool_call' || role === 'tool_result' || role === 'function') return 'tool';
  if (role === 'assistant' || role === 'final' || role === 'answer' || role === 'conclusion') {
    return !hasTextBody && hasToolCalls ? 'tool' : 'assistant';
  }
  return 'system';
}

function toSingleLinePreview(text: string): string {
  const compact = text.replace(/\s+/g, ' ').trim();
  if (!compact) return '';
  const chars = Array.from(compact);
  return chars.length <= PREVIEW_CHAR_LIMIT ? compact : `${chars.slice(0, PREVIEW_CHAR_LIMIT).join('')}…`;
}

function normalizeStepRecord(raw: unknown, fallbackIndex: number, toolCallsHeading: string): NormalizedSelectiveStep | null {
  if (!raw || typeof raw !== 'object') return null;
  const rec = raw as Record<string, unknown>;
  const seqNum = typeof rec.seq === 'number' && Number.isFinite(rec.seq) ? Math.trunc(rec.seq) : fallbackIndex + 1;
  const role = asString(rec.role)?.trim() || 'system';
  const rawText = asString(rec.content) || asString(rec.contentPreview) || asString(rec.summary) || '';
  const cleanedText = stripActorPrefix(role, rawText).trim();
  const toolCalls = Array.isArray(rec.toolCallsJson) ? rec.toolCallsJson : null;
  const hasToolCalls = Boolean(toolCalls && toolCalls.length > 0);
  const roleKind = classifyRoleKind(role, Boolean(cleanedText), hasToolCalls);
  const toolLine = hasToolCalls ? `${toolCallsHeading}: ${formatToolCallsSummary(toolCalls)}` : '';
  const maskedResult = maskSecretsInText(cleanedText || toolLine);

  return {
    seq: seqNum, role, roleKind,
    isQa: roleKind === 'user' || roleKind === 'assistant',
    body: maskedResult.masked,
    preview: toSingleLinePreview(maskedResult.masked),
    redactedCount: maskedResult.count,
    createdAt: asString(rec.createdAt),
  };
}

function normalizeStepsList(rawList: readonly unknown[], toolCallsHeading: string): NormalizedSelectiveStep[] {
  const bySeq = new Map<number, NormalizedSelectiveStep>();
  rawList.forEach((item, idx) => {
    const normalized = normalizeStepRecord(item, idx, toolCallsHeading);
    if (normalized) bySeq.set(normalized.seq, normalized);
  });
  return Array.from(bySeq.values()).sort((a, b) => a.seq - b.seq);
}

function formatShortTime(iso: string | null, locale: string): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  try {
    return date.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
  } catch {
    return '';
  }
}

function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { code?: unknown; name?: unknown };
  return e.code === 'ERR_CANCELED' || e.name === 'AbortError' || e.name === 'CanceledError';
}

function useReducedMotionPreference(): boolean {
  const [reduced, setReduced] = useState<boolean>(() => prefersReducedMotion());
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined;
    const mql = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = () => setReduced(prefersReducedMotion());
    if (typeof mql.addEventListener === 'function') {
      mql.addEventListener('change', onChange);
      return () => mql.removeEventListener('change', onChange);
    }
    return undefined;
  }, []);
  return reduced;
}

function setsEqual(a: ReadonlySet<number>, b: readonly number[]): boolean {
  if (a.size !== b.length) return false;
  for (let i = 0; i < b.length; i += 1) {
    if (!a.has(b[i])) return false;
  }
  return true;
}

function buildRangeFilenameSuffix(selectedSteps: readonly NormalizedSelectiveStep[]): string {
  if (selectedSteps.length === 0) return 'empty';
  const first = selectedSteps[0].seq;
  const last = selectedSteps[selectedSteps.length - 1].seq;
  return first === last ? `step-${first}` : `steps-${first}-${last}`;
}

function buildSelectiveMarkdownOutput(params: {
  selectedSteps: readonly NormalizedSelectiveStep[];
  totalSteps: number;
  sessionId: string;
  effectiveTitle: string;
  exportedAtIso: string;
  locale: string;
  copy: SelectiveCopy;
}): { markdown: string; redactedCount: number } {
  const { selectedSteps, totalSteps, sessionId, effectiveTitle, exportedAtIso, locale, copy } = params;
  if (selectedSteps.length === 0) return { markdown: '', redactedCount: 0 };

  const shortId = sessionId.slice(0, 8) || 'session';
  const heading = effectiveTitle || copy.defaultSessionHeading;
  const exportedLabel = formatShortTime(exportedAtIso, locale) || exportedAtIso;
  const lines: string[] = [
    `# ${heading}`, '',
    copy.metaLine(shortId, selectedSteps.length, totalSteps, exportedLabel), '', '---',
  ];

  let stepSecrets = 0;
  for (const step of selectedSteps) {
    stepSecrets += step.redactedCount;
    const roleLabel = copy.roles[step.roleKind];
    const timePart = formatShortTime(step.createdAt, locale);
    const header = timePart ? `### #${step.seq} · ${roleLabel} · ${timePart}` : `### #${step.seq} · ${roleLabel}`;
    lines.push('', header, '', step.body || copy.emptyStepBody);
  }

  const finalMask = maskSecretsInText(`${lines.join('\n')}\n`);
  return { markdown: finalMask.masked, redactedCount: stepSecrets + finalMask.count };
}

interface QuickPickBarProps {
  totalCount: number;
  qaCount: number;
  selectedCount: number;
  activePreset: 'all' | 'qa' | 'latest4' | 'clear' | null;
  copy: SelectiveCopy;
  rowTransition: string;
  onPickAll: () => void;
  onPickQa: () => void;
  onPickLatest4: () => void;
  onPickClear: () => void;
}

function SelectiveQuickPickBar({
  totalCount, qaCount, selectedCount, activePreset, copy, rowTransition,
  onPickAll, onPickQa, onPickLatest4, onPickClear,
}: QuickPickBarProps) {
  const makeChipStyle = (active: boolean): CSSProperties => ({
    borderRadius: 'var(--acf-radius-sm)',
    border: `1px solid ${active ? 'var(--acf-color-accent-line)' : 'var(--acf-color-border)'}`,
    background: active ? 'var(--acf-color-accent-soft)' : 'var(--acf-color-surface)',
    color: active ? 'var(--acf-color-primary)' : 'var(--acf-color-text)',
    fontSize: 'var(--acf-font-xs)', fontWeight: active ? 600 : 500,
    padding: '4px 10px', cursor: 'pointer', lineHeight: 1.4, transition: rowTransition,
  });

  return (
    <div
      style={{
        display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between',
        gap: 'var(--acf-space-2)', padding: '8px 12px', borderRadius: 'var(--acf-radius-md)',
        background: 'var(--acf-color-surface-raised)', border: '1px solid var(--acf-color-border)',
      }}
    >
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
        <button type="button" aria-pressed={activePreset === 'all'} style={makeChipStyle(activePreset === 'all')} onClick={onPickAll} data-testid="selective-export-pick-all">
          {copy.pickAll} ({totalCount})
        </button>
        <button type="button" aria-pressed={activePreset === 'qa'} style={makeChipStyle(activePreset === 'qa')} onClick={onPickQa} data-testid="selective-export-pick-qa">
          {copy.pickQa} ({qaCount})
        </button>
        <button type="button" aria-pressed={activePreset === 'latest4'} style={makeChipStyle(activePreset === 'latest4')} onClick={onPickLatest4} data-testid="selective-export-pick-latest4">
          {copy.pickLatest4}
        </button>
        <button type="button" aria-pressed={activePreset === 'clear'} style={makeChipStyle(activePreset === 'clear')} onClick={onPickClear} data-testid="selective-export-pick-clear">
          {copy.pickClear}
        </button>
      </div>
      <div style={{ display: 'inline-flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <span style={{ fontSize: 'var(--acf-font-xs)', color: 'var(--acf-color-text-tertiary)' }}>{copy.shiftHint}</span>
        <span
          data-testid="selective-export-count"
          style={{
            fontSize: 'var(--acf-font-xs)', fontWeight: 600, padding: '2px 8px',
            borderRadius: 'var(--acf-radius-sm)', background: 'var(--acf-color-accent-soft)',
            border: '1px solid var(--acf-color-accent-line)', color: 'var(--acf-color-primary)',
          }}
        >
          {copy.selectedCount(selectedCount, totalCount)}
        </span>
      </div>
    </div>
  );
}

interface SelectiveStepListPaneProps {
  steps: readonly NormalizedSelectiveStep[];
  selectedSeqs: ReadonlySet<number>;
  locale: string;
  copy: SelectiveCopy;
  rowTransition: string;
  onToggleStep: (index: number, shiftKey: boolean) => void;
}

function SelectiveStepListPane({
  steps, selectedSeqs, locale, copy, rowTransition, onToggleStep,
}: SelectiveStepListPaneProps) {
  const checkboxShiftRef = useRef(false);

  return (
    <div style={PANE_SHELL_STYLE}>
      <div style={PANE_HEADER_STYLE}>
        <span style={{ fontSize: 'var(--acf-font-xs)', fontWeight: 600, color: 'var(--acf-color-text-secondary)' }}>
          {copy.stepListTitle}
        </span>
      </div>
      <div
        role="list"
        data-testid="selective-export-step-list"
        style={{ height: 416, overflowY: 'auto', padding: 'var(--acf-space-2)', display: 'flex', flexDirection: 'column', gap: 6 }}
      >
        {steps.map((step, idx) => {
          const isChecked = selectedSeqs.has(step.seq);
          const badge = ROLE_BADGE_TOKENS[step.roleKind];
          const roleLabel = copy.roles[step.roleKind];
          const timeStr = formatShortTime(step.createdAt, locale);

          return (
            <div
              key={step.seq}
              role="listitem"
              data-testid={`selective-export-step-${step.seq}`}
              onMouseDown={(e) => { if (e.shiftKey) e.preventDefault(); }}
              onClick={(e) => onToggleStep(idx, e.shiftKey)}
              style={{
                display: 'flex', alignItems: 'flex-start', gap: 10, padding: '8px 10px',
                borderRadius: 'var(--acf-radius-sm)', cursor: 'pointer', transition: rowTransition,
                border: `1px solid ${isChecked ? 'var(--acf-color-accent-line)' : 'var(--acf-color-border)'}`,
                background: isChecked ? 'var(--acf-color-accent-soft)' : 'var(--acf-color-surface)',
              }}
            >
              <input
                type="checkbox"
                checked={isChecked}
                data-testid={`selective-export-checkbox-${step.seq}`}
                aria-label={`#${step.seq} ${roleLabel} ${step.preview}`}
                onClick={(e) => { e.stopPropagation(); checkboxShiftRef.current = e.shiftKey; }}
                onKeyDown={(e) => { if (e.key === ' ') checkboxShiftRef.current = e.shiftKey; }}
                onChange={(e) => {
                  const native = e.nativeEvent as MouseEvent | KeyboardEvent | undefined;
                  const useShift = checkboxShiftRef.current || Boolean(native?.shiftKey);
                  checkboxShiftRef.current = false;
                  onToggleStep(idx, useShift);
                }}
                style={{
                  marginTop: 3, flexShrink: 0, width: 15, height: 15, cursor: 'pointer',
                  accentColor: 'var(--acf-color-primary)', outlineColor: 'var(--acf-color-focus-ring)',
                }}
              />
              <div style={{ minWidth: 0, flex: 1 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginBottom: 4 }}>
                  <span style={{ fontFamily: 'var(--acf-font-family-mono)', fontSize: 11, color: 'var(--acf-color-text-tertiary)', fontWeight: 600 }}>
                    #{step.seq}
                  </span>
                  <span
                    data-testid={`selective-export-role-${step.seq}`}
                    style={{
                      fontSize: 11, fontWeight: 600, padding: '1px 6px', borderRadius: 'var(--acf-radius-sm)',
                      background: badge.bg, border: `1px solid ${badge.border}`, color: badge.text, lineHeight: 1.4,
                    }}
                  >
                    {roleLabel}
                  </span>
                  {timeStr ? (
                    <span style={{ fontFamily: 'var(--acf-font-family-mono)', fontSize: 11, color: 'var(--acf-color-text-tertiary)' }}>
                      {timeStr}
                    </span>
                  ) : null}
                </div>
                <div
                  style={{
                    fontSize: 'var(--acf-font-xs)', lineHeight: 1.45,
                    color: step.preview ? 'var(--acf-color-text)' : 'var(--acf-color-text-tertiary)',
                    display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical',
                    overflow: 'hidden', wordBreak: 'break-word',
                  }}
                >
                  {step.preview || copy.emptyStepBody}
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function SelectivePreviewPane({
  markdownOutput, redactedCount, outputBytes, copy,
}: { markdownOutput: string; redactedCount: number; outputBytes: number; copy: SelectiveCopy }) {
  const hasRedactions = redactedCount > 0;
  return (
    <div style={PANE_SHELL_STYLE}>
      <div style={PANE_HEADER_STYLE}>
        <span style={{ fontSize: 'var(--acf-font-xs)', fontWeight: 600, color: 'var(--acf-color-text-secondary)' }}>
          {copy.previewTitle}
        </span>
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
          <span
            data-testid="selective-export-redacted-badge"
            style={{
              fontSize: 11, fontWeight: 500, padding: '1px 6px', borderRadius: 'var(--acf-radius-sm)',
              background: hasRedactions ? 'var(--acf-color-warning-bg)' : 'var(--acf-color-success-bg)',
              border: `1px solid ${hasRedactions ? 'var(--acf-color-warning-border)' : 'var(--acf-color-success-border)'}`,
              color: hasRedactions ? 'var(--acf-color-warning-text)' : 'var(--acf-color-success-text)',
            }}
          >
            {hasRedactions ? copy.redactedCount(redactedCount) : copy.redactedActive}
          </span>
          {outputBytes > 0 ? (
            <span style={{ fontFamily: 'var(--acf-font-family-mono)', fontSize: 11, color: 'var(--acf-color-text-tertiary)' }}>
              {formatReportBytes(outputBytes)}
            </span>
          ) : null}
        </div>
      </div>

      {!markdownOutput ? (
        <div
          data-testid="selective-export-empty-preview"
          style={{ height: 416, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 'var(--acf-space-4)' }}
        >
          <Empty description={copy.emptySelection} />
        </div>
      ) : (
        <pre
          data-testid="selective-export-preview"
          style={{
            margin: 0, height: 416, overflowY: 'auto', padding: '12px 14px',
            fontFamily: 'var(--acf-font-family-mono)', fontSize: 12, lineHeight: 1.6,
            whiteSpace: 'pre-wrap', wordBreak: 'break-word',
            color: 'var(--acf-color-text)', background: 'var(--acf-color-log-bg)',
          }}
        >
          {markdownOutput}
        </pre>
      )}
    </div>
  );
}

export function SelectiveExportModal({
  open, sessionId, sessionTitle, steps: providedSteps, onClose,
}: SelectiveExportModalProps) {
  const { i18n } = useTranslation();
  const isEn = (i18n.language || 'zh').toLowerCase().startsWith('en');
  const locale = isEn ? 'en-US' : 'zh-CN';
  const copy = isEn ? COPY_EN : COPY_ZH;
  const reducedMotion = useReducedMotionPreference();

  const [fetchedSteps, setFetchedSteps] = useState<readonly unknown[] | null>(null);
  const [fetchedTitle, setFetchedTitle] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [selectedSeqs, setSelectedSeqs] = useState<Set<number>>(() => new Set());
  const [copied, setCopied] = useState(false);

  const anchorIndexRef = useRef<number | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const requestSeqRef = useRef(0);
  const copiedTimerRef = useRef<number | null>(null);
  const exportedAtRef = useRef<string>(new Date().toISOString());

  const cleanSessionId = sessionId.trim();
  const hasProvidedSteps = providedSteps !== undefined;

  const normalizedSteps = useMemo(() => {
    const source = hasProvidedSteps ? providedSteps : (fetchedSteps ?? []);
    return normalizeStepsList(source, copy.toolCallsHeading);
  }, [copy.toolCallsHeading, fetchedSteps, hasProvidedSteps, providedSteps]);

  const loadTranscriptSteps = useCallback(async () => {
    if (!cleanSessionId) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++requestSeqRef.current;
    setLoading(true);
    setErrorMsg(null);
    setFetchedSteps(null);

    try {
      const raw = await fetchSessionRawTranscript(cleanSessionId, controller.signal);
      if (seq !== requestSeqRef.current || controller.signal.aborted) return;
      const list = Array.isArray(raw?.steps) ? raw.steps : [];
      const remoteTitle = raw?.session && typeof raw.session === 'object'
        ? asString((raw.session as Record<string, unknown>).title) : null;
      setFetchedSteps(list);
      setFetchedTitle(remoteTitle);
    } catch (err: unknown) {
      if (seq !== requestSeqRef.current || controller.signal.aborted || isAbortError(err)) return;
      setErrorMsg(getErrMsg(err, copy.loadErrorFallback));
    } finally {
      if (seq === requestSeqRef.current) setLoading(false);
    }
  }, [cleanSessionId, copy.loadErrorFallback]);

  useEffect(() => {
    if (!open) {
      abortRef.current?.abort();
      abortRef.current = null;
      requestSeqRef.current += 1;
      setLoading(false);
      setErrorMsg(null);
      setCopied(false);
      anchorIndexRef.current = null;
      return;
    }
    exportedAtRef.current = new Date().toISOString();
    setCopied(false);
    anchorIndexRef.current = null;
    if (!hasProvidedSteps) void loadTranscriptSteps();
    else { setErrorMsg(null); setLoading(false); }
    return () => {
      abortRef.current?.abort();
      if (copiedTimerRef.current !== null) { window.clearTimeout(copiedTimerRef.current); copiedTimerRef.current = null; }
    };
  }, [cleanSessionId, hasProvidedSteps, loadTranscriptSteps, open]);

  useEffect(() => {
    if (!open) return;
    setSelectedSeqs(new Set(normalizedSteps.map((s) => s.seq)));
    anchorIndexRef.current = null;
  }, [normalizedSteps, open]);

  const handleToggleStep = useCallback((index: number, shiftKey: boolean) => {
    const target = normalizedSteps[index];
    if (!target) return;
    setSelectedSeqs((prev) => {
      const next = new Set(prev);
      const shouldSelect = !prev.has(target.seq);
      if (shiftKey && anchorIndexRef.current !== null) {
        const start = Math.min(anchorIndexRef.current, index);
        const end = Math.max(anchorIndexRef.current, index);
        for (let i = start; i <= end; i += 1) {
          const seq = normalizedSteps[i]?.seq;
          if (seq !== undefined) {
            if (shouldSelect) next.add(seq);
            else next.delete(seq);
          }
        }
      } else if (shouldSelect) next.add(target.seq);
      else next.delete(target.seq);
      return next;
    });
    if (!shiftKey || anchorIndexRef.current === null) anchorIndexRef.current = index;
  }, [normalizedSteps]);

  const allSeqs = useMemo(() => normalizedSteps.map((s) => s.seq), [normalizedSteps]);
  const qaSeqs = useMemo(() => normalizedSteps.filter((s) => s.isQa).map((s) => s.seq), [normalizedSteps]);
  const latest4Seqs = useMemo(() => normalizedSteps.slice(-4).map((s) => s.seq), [normalizedSteps]);
  const selectedSteps = useMemo(() => normalizedSteps.filter((s) => selectedSeqs.has(s.seq)), [normalizedSteps, selectedSeqs]);
  const effectiveTitle = (sessionTitle?.trim() || fetchedTitle?.trim() || '').trim();

  const activePreset = useMemo<'all' | 'qa' | 'latest4' | 'clear' | null>(() => {
    if (selectedSeqs.size === 0) return 'clear';
    if (setsEqual(selectedSeqs, allSeqs)) return 'all';
    if (qaSeqs.length > 0 && setsEqual(selectedSeqs, qaSeqs)) return 'qa';
    if (setsEqual(selectedSeqs, latest4Seqs)) return 'latest4';
    return null;
  }, [allSeqs, latest4Seqs, qaSeqs, selectedSeqs]);

  const { markdown: markdownOutput, redactedCount } = useMemo(
    () => buildSelectiveMarkdownOutput({
      selectedSteps, totalSteps: normalizedSteps.length, sessionId: cleanSessionId,
      effectiveTitle, exportedAtIso: exportedAtRef.current, locale, copy,
    }),
    [cleanSessionId, copy, effectiveTitle, locale, normalizedSteps.length, selectedSteps],
  );

  const outputBytes = useMemo(() => {
    if (!markdownOutput) return 0;
    return typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(markdownOutput).length : markdownOutput.length;
  }, [markdownOutput]);

  const handleCopyMarkdown = useCallback(async () => {
    if (!markdownOutput) return;
    const ok = await copyText(markdownOutput);
    if (!ok) { message.error(copy.toastCopyFailed); return; }
    setCopied(true);
    message.success(copy.toastCopied);
    if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
    copiedTimerRef.current = window.setTimeout(() => { setCopied(false); copiedTimerRef.current = null; }, 2200);
  }, [copy.toastCopied, copy.toastCopyFailed, markdownOutput]);

  const handleDownloadMarkdown = useCallback(() => {
    if (!markdownOutput) return;
    const shortId = cleanSessionId.slice(0, 8) || 'session';
    const rangeTag = buildRangeFilenameSuffix(selectedSteps);
    const filename = downloadBlobSafely(markdownOutput, `agent-session-${shortId}-${rangeTag}.md`, 'text/markdown; charset=utf-8');
    message.success(copy.toastDownloaded(filename));
  }, [cleanSessionId, copy, markdownOutput, selectedSteps]);

  const rowTransition = reducedMotion
    ? 'none'
    : 'background-color var(--acf-dur-fast) var(--acf-ease), border-color var(--acf-dur-fast) var(--acf-ease)';

  const footer = (
    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 'var(--acf-space-3)' }}>
      <span style={{ fontSize: 'var(--acf-font-xs)', color: 'var(--acf-color-text-secondary)', display: 'inline-flex', alignItems: 'center', gap: 6 }}>
        <SafetyCertificateOutlined aria-hidden />
        <span>{copy.footerNotice}</span>
      </span>
      <Space size={8} wrap>
        <Button onClick={onClose}>{copy.close}</Button>
        <Button icon={<DownloadOutlined aria-hidden />} disabled={!markdownOutput} onClick={handleDownloadMarkdown} data-testid="selective-export-download-md">
          {copy.downloadMd}
        </Button>
        <Button type="primary" icon={copied ? <CheckOutlined aria-hidden /> : <CopyOutlined aria-hidden />} disabled={!markdownOutput} onClick={() => void handleCopyMarkdown()} data-testid="selective-export-copy-md">
          {copied ? copy.copied : copy.copyMarkdown}
        </Button>
      </Space>
    </div>
  );

  return (
    <Modal
      open={open}
      onCancel={onClose}
      width={980}
      destroyOnHidden
      centered
      footer={footer}
      styles={{ body: { paddingTop: 12 } }}
      title={
        <Space size={8} wrap>
          <CheckSquareOutlined aria-hidden />
          <span>{copy.modalTitle}</span>
          {effectiveTitle ? (
            <Typography.Text type="secondary" ellipsis style={{ fontWeight: 400, fontSize: 13, maxWidth: 360 }}>
              · {effectiveTitle}
            </Typography.Text>
          ) : cleanSessionId ? (
            <Typography.Text code style={{ fontWeight: 400, fontSize: 12, fontFamily: 'var(--acf-font-family-mono)' }}>
              {cleanSessionId.slice(0, 8)}
            </Typography.Text>
          ) : null}
        </Space>
      }
    >
      {loading ? (
        <div data-testid="selective-export-loading" style={{ minHeight: 340, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 'var(--acf-space-3)' }}>
          <Spin size="large" />
          <span style={{ color: 'var(--acf-color-text-secondary)', fontSize: 'var(--acf-font-sm)' }}>{copy.loadingSteps}</span>
        </div>
      ) : errorMsg ? (
        <div style={{ paddingBlock: 'var(--acf-space-6)' }} data-testid="selective-export-error">
          <Alert
            type="error"
            showIcon
            title={copy.loadErrorTitle}
            description={errorMsg}
            action={<Button size="small" icon={<ReloadOutlined aria-hidden />} onClick={() => void loadTranscriptSteps()} data-testid="selective-export-retry">{copy.retry}</Button>}
          />
        </div>
      ) : normalizedSteps.length === 0 ? (
        <div data-testid="selective-export-empty" style={{ minHeight: 280, display: 'flex', alignItems: 'center', justifyContent: 'center', border: '1px solid var(--acf-color-border)', borderRadius: 'var(--acf-radius-md)', background: 'var(--acf-color-surface)' }}>
          <Empty description={copy.emptySteps} />
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--acf-space-3)' }}>
          <SelectiveQuickPickBar
            totalCount={normalizedSteps.length}
            qaCount={qaSeqs.length}
            selectedCount={selectedSteps.length}
            activePreset={activePreset}
            copy={copy}
            rowTransition={rowTransition}
            onPickAll={() => { setSelectedSeqs(new Set(allSeqs)); anchorIndexRef.current = null; }}
            onPickQa={() => { setSelectedSeqs(new Set(qaSeqs)); anchorIndexRef.current = null; }}
            onPickLatest4={() => { setSelectedSeqs(new Set(latest4Seqs)); anchorIndexRef.current = null; }}
            onPickClear={() => { setSelectedSeqs(new Set()); anchorIndexRef.current = null; }}
          />
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))', gap: 'var(--acf-space-3)', alignItems: 'stretch' }}>
            <SelectiveStepListPane
              steps={normalizedSteps}
              selectedSeqs={selectedSeqs}
              locale={locale}
              copy={copy}
              rowTransition={rowTransition}
              onToggleStep={handleToggleStep}
            />
            <SelectivePreviewPane
              markdownOutput={markdownOutput}
              redactedCount={redactedCount}
              outputBytes={outputBytes}
              copy={copy}
            />
          </div>
        </div>
      )}
    </Modal>
  );
}

export default SelectiveExportModal;

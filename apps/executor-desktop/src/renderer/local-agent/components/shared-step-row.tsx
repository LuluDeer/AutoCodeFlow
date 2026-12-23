/**
 * StepRow 及其复制按钮、纯文本/差分辅助函数（从 shared.tsx 抽取；props、testid 与行为不变）。
 */
import React, { useState } from 'react';
import {
  Check,
  CheckCircle2,
  ChevronRight,
  Copy,
  FileDiff,
  FilePenLine,
  FileText,
  Search,
  Sparkles,
  Terminal,
  Wrench,
  XCircle,
} from 'lucide-react';
import { Button, cn } from '../../ui';
import {
  conclusionCopyText,
  formatDiff,
  formatStepArgs,
  hasChange,
  isConclusionStep,
  isToolPart,
  sanitizeToolText,
} from '../view-model';
import { copyConclusionText, hasClipboardBridge } from '../api';
import { lt } from '../texts';
import { tResult } from '../texts-result';
import { ctxNumber, tCtx } from '../texts-context';
import type { LocalStep } from '../types';
import { renderStepRowDetails, buildUnifiedDiffLines } from './step-row-parts';

type CfgText = (key: string, ...args: (string | number | boolean)[]) => string;
export function ConclusionCopyButton({ step }: { step: LocalStep }): React.JSX.Element {
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const bridgeReady = hasClipboardBridge();

  async function run(): Promise<void> {
    if (busy || !bridgeReady) return;
    setBusy(true);
    setFeedback(null);
    const result = await copyConclusionText(conclusionCopyText(step));
    setBusy(false);
    setFeedback(result.ok
      ? { tone: 'ok', text: tResult('result.copy.ok') }
      : { tone: 'error', text: `${tResult('result.copy.fail')}${result.error ? `：${result.error}` : ''}` });
  }

  return (
    <span className="localwb-result-copy inline-flex items-center gap-1.5">
      <Button
        type="button"
        variant="ghost"
        size="xs"
        data-testid="conclusion-copy"
        disabled={!bridgeReady || busy}
        title={bridgeReady ? undefined : tResult('result.copy.noBridge')}
        onClick={() => void run()}
      >
        <Copy className="size-3" />
        {busy ? tResult('result.copy.busy') : tResult('result.copy.button')}
      </Button>
      {feedback ? (
        <span
          className={cn('text-xs', feedback.tone === 'error' ? 'text-danger' : 'text-success')}
          role={feedback.tone === 'error' ? 'alert' : 'status'}
          data-testid="conclusion-copy-feedback"
        >{feedback.text}</span>
      ) : null}
    </span>
  );
}
function clipCodePoints(value: string, max: number): string {
  if (value.length <= max) return value;
  let chars = 0;
  let end = 0;
  for (const ch of value) {
    if (chars === max) return value.slice(0, end);
    chars += 1;
    end += ch.length;
  }
  return value;
}
export function ToolOutputCopyButton({ text }: { text: string }): React.JSX.Element {
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const bridgeReady = hasClipboardBridge();

  async function run(): Promise<void> {
    if (busy || !bridgeReady) return;
    setBusy(true);
    setFeedback(null);
    const result = await copyConclusionText(text);
    setBusy(false);
    setFeedback(result.ok
      ? { tone: 'ok', text: lt('localWb2.tool.copyOk') }
      : { tone: 'error', text: `${lt('localWb2.tool.copyFail')}${result.error ? `: ${result.error}` : ''}` });
  }

  return (
    <span className="localwb-result-copy inline-flex items-center gap-1.5 mt-1">
      <Button
        type="button"
        variant="ghost"
        size="xs"
        data-testid="tool-output-copy"
        disabled={!bridgeReady || busy}
        title={bridgeReady ? undefined : tResult('result.copy.noBridge')}
        onClick={() => void run()}
      >
        <Copy className="size-3" />
        {busy ? tResult('result.copy.busy') : lt('localWb2.tool.copyOutput')}
      </Button>
      {feedback ? (
        <span
          className={cn('text-xs', feedback.tone === 'error' ? 'text-danger' : 'text-success')}
          role={feedback.tone === 'error' ? 'alert' : 'status'}
          data-testid="tool-output-copy-feedback"
        >{feedback.text}</span>
      ) : null}
    </span>
  );
}
export function looksBinaryText(value: string): boolean {
  if (!value) return false;
  if (value.includes('\u0000')) return true;
  let total = 0;
  let suspicious = 0;
  for (const ch of value) {
    total += 1;
    const code = ch.codePointAt(0) ?? 0;
    if (code === 0xfffd || code === 0x7f || (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d)) {
      suspicious += 1;
    }
  }
  return total > 0 && suspicious / total >= 0.1;
}

export function clipPreviewText(
  value: string,
  maxChars = 4000,
): { content: string; truncated: boolean; totalChars: number } {
  const chars = Array.from(value);
  return {
    content: chars.slice(0, maxChars).join(''),
    truncated: chars.length > maxChars,
    totalChars: chars.length,
  };
}

export function formatFileSize(size: number): string {
  if (!Number.isFinite(size) || size < 0) return '—';
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}
async function copyStepSnippet(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    const win = typeof window !== 'undefined'
      ? (window as unknown as { electronAPI?: { writeClipboardText?: (value: string) => Promise<unknown> } })
      : null;
    if (typeof win?.electronAPI?.writeClipboardText === 'function') {
      const res = await win.electronAPI.writeClipboardText(text);
      if (res && typeof res === 'object' && 'ok' in res && (res as { ok?: boolean }).ok === false) return false;
      return true;
    }
    if (typeof navigator !== 'undefined' && typeof navigator.clipboard?.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    return false;
  }
  return false;
}
function renderSemanticStepIcon(step: LocalStep): React.JSX.Element {
  const hint = `${step.toolName ?? ''} ${step.summary ?? ''}`.toLowerCase();
  if (step.kind === 'verify') {
    return (
      <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-success-soft/80 text-success" aria-hidden="true">
        <CheckCircle2 className="size-3" />
      </span>
    );
  }
  if (step.kind === 'trial' || /(run_command|exec|shell|bash|terminal|cmd|npm|pnpm|yarn|node|pytest|cargo|make\b)/.test(hint)) {
    return (
      <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-subtle text-fg-secondary" aria-hidden="true">
        <Terminal className="size-3" />
      </span>
    );
  }
  if (step.kind === 'file' || /(edit_file|write_file|\bedit\b|\bwrite\b|patch|create_file|delete_file|rename|modify|\bdiff\b)/.test(hint)) {
    return (
      <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-info-soft/80 text-info" aria-hidden="true">
        <FilePenLine className="size-3" />
      </span>
    );
  }
  if (/(explore|grep|search|\bfind\b|\bglob\b|query|codegraph|list_dir|lookup)/.test(hint)) {
    return (
      <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-accent-soft text-fg-secondary" aria-hidden="true">
        <Search className="size-3" />
      </span>
    );
  }
  if (/(read|view|cat|open|inspect|head|tail)/.test(hint)) {
    return (
      <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-subtle text-fg-muted" aria-hidden="true">
        <FileText className="size-3" />
      </span>
    );
  }
  return (
    <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-subtle text-fg-muted" aria-hidden="true">
      <Wrench className="size-3" />
    </span>
  );
}

function splitToolRowTitle(step: LocalStep, diffPath?: string): { name: string; target: string } {
  const summary = (step.summary || '').trim();
  const tool = (step.toolName || '').trim();
  const fallbackTarget = (diffPath || '').trim();
  if (tool && summary) {
    if (summary.toLowerCase().startsWith(tool.toLowerCase())) {
      const rest = summary.slice(tool.length).replace(/^[\s:：·\-–—]+/, '').trim();
      return { name: tool, target: rest || fallbackTarget };
    }
    return { name: tool, target: summary };
  }
  if (tool) return { name: tool, target: fallbackTarget };
  if (summary) {
    return {
      name: summary,
      target: fallbackTarget && !summary.includes(fallbackTarget) ? fallbackTarget : '',
    };
  }
  return { name: step.kind, target: fallbackTarget };
}

function formatStepDuration(step: LocalStep): string | null {
  const stepRec = step as unknown as Record<string, unknown>;
  const partRec = step.toolPart as unknown as Record<string, unknown> | undefined;
  const raw = typeof stepRec.durationMs === 'number'
    ? stepRec.durationMs
    : typeof partRec?.durationMs === 'number'
      ? partRec.durationMs
      : null;
  if (raw === null || !Number.isFinite(raw) || raw < 0) return null;
  if (raw < 1000) return `${Math.round(raw)}ms`;
  if (raw < 60_000) return `${(raw / 1000).toFixed(1)}s`;
  const mins = Math.floor(raw / 60_000);
  const secs = Math.round((raw % 60_000) / 1000);
  return `${mins}m${secs}s`;
}

function PlanStepRow({
  step,
  sessionId,
  actions,
}: {
  step: LocalStep;
  sessionId?: string;
  actions?: React.ReactNode;
}): React.JSX.Element {
  const planTitle = step.summary && step.summary.length <= 72 ? step.summary : lt('localWb2.tool.thinking');
  const planBody = typeof step.detail === 'string' && step.detail.trim() !== '' ? step.detail : step.summary;
  return (
    <article
      className={cn('localwb-step py-0.5 text-xs', `kind-${step.kind}`)}
      data-session-id={sessionId ?? ''}
    >
      <div className="flex items-start gap-1.5 min-w-0">
        <details className="group min-w-0 flex-1">
          <summary className="inline-flex max-w-full cursor-pointer list-none items-center gap-1.5 rounded-md px-1.5 py-1 text-left text-sm text-fg-muted transition-colors hover:bg-subtle/50 hover:text-fg-secondary select-none [&::-webkit-details-marker]:hidden">
            <Sparkles className="size-3.5 shrink-0 text-fg-muted" aria-hidden="true" />
            <span className="truncate font-medium">{planTitle}</span>
            <ChevronRight
              className="size-3 shrink-0 text-fg-subtle transition-transform duration-150 group-open:rotate-90"
              aria-hidden="true"
            />
          </summary>
          {planBody ? (
            <div className="ml-2 mt-1 border-l-2 border-border-default pl-3.5 py-1 text-sm leading-relaxed text-fg-muted whitespace-pre-wrap break-words">
              {planBody}
            </div>
          ) : null}
        </details>
        {actions ? <div className="shrink-0 pt-0.5">{actions}</div> : null}
      </div>
    </article>
  );
}

export function StepRow({
  step,
  texts,
  sessionId,
  actions,
}: {
  step: LocalStep;
  texts: CfgText;
  sessionId?: string;
  actions?: React.ReactNode;
}): React.JSX.Element {
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const args = formatStepArgs(step.toolArgs);
  const isPlan = step.kind === 'plan';
  const isTool = step.kind === 'tool';
  const isConclusion = isConclusionStep(step);
  const hasDetail = typeof step.detail === 'string' && step.detail.trim() !== '';
  const part = isToolPart(step.toolPart) ? step.toolPart : null;
  const diff = hasChange(step) ? formatDiff(step.toolPart?.change) : null;
  const diffBinary = diff ? looksBinaryText(diff.before) || looksBinaryText(diff.after) : false;
  const inputText = part ? (sanitizeToolText(part.input, 1000) || '') : args;
  const outputText = part
    ? clipCodePoints(sanitizeToolText(part.output, Number.MAX_SAFE_INTEGER), 2000)
    : '';
  const unifiedDiff = diff && !diffBinary ? buildUnifiedDiffLines(diff.before, diff.after) : null;

  const canExpand = Boolean(
    isPlan
      ? (hasDetail || (step.summary && step.summary.length > 0))
      : (part || diff || hasDetail || args !== '' || isTool),
  );

  function handleCopy(id: string, value: string): void {
    void copyStepSnippet(value).then((ok) => {
      if (!ok) return;
      setCopiedId(id);
      if (typeof setTimeout === 'function') {
        setTimeout(() => setCopiedId((curr) => (curr === id ? null : curr)), 1500);
      }
    });
  }

  // Whisper-quiet Claude-style collapsible thinking / plan row
  if (isPlan) return <PlanStepRow step={step} sessionId={sessionId} actions={actions} />;

  // 高密度可折叠工具调用行（ToolCallBlock）
  const { name: rowName, target: rowTarget } = splitToolRowTitle(step, diff?.path);
  const durationLabel = formatStepDuration(step);
  const statusIcon = part?.status === 'error'
    ? <XCircle className="size-3.5 shrink-0 text-danger" aria-label={lt('localWb2.tool.error')} />
    : part?.status === 'running'
      ? (
        <span
          className="inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center"
          aria-label={lt('localWb2.tool.running')}
        >
          <span className="h-2 w-2 rounded-full bg-info animate-pulse" aria-hidden="true" />
        </span>
      )
      : part?.status === 'ok'
        ? <Check className="size-3.5 shrink-0 text-success" aria-label={lt('localWb2.tool.ok')} />
        : null;

  const rowHeaderContent = (
    <>
      {renderSemanticStepIcon(step)}
      <div className="flex min-w-0 flex-1 items-baseline gap-1.5">
        <span className={cn('text-ui-sm font-medium text-fg-primary', rowTarget ? 'shrink-0' : 'truncate')}>
          {rowName}
        </span>
        {rowTarget ? (
          <span className="min-w-0 flex-1 truncate font-mono text-ui-xs text-fg-muted" title={rowTarget}>
            {rowTarget}
          </span>
        ) : null}
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {diff ? (
          <span className="inline-flex shrink-0 items-center gap-1 font-mono text-ui-xs tabular-nums text-fg-muted">
            <FileDiff className="size-3 text-fg-subtle" aria-hidden="true" />
            {unifiedDiff ? (
              <>
                {unifiedDiff.added > 0 ? <span className="text-success">+{unifiedDiff.added}</span> : null}
                {unifiedDiff.removed > 0 ? <span className="text-danger">-{unifiedDiff.removed}</span> : null}
              </>
            ) : null}
          </span>
        ) : null}
        {durationLabel ? (
          <span className="shrink-0 font-mono text-ui-xs text-fg-subtle tabular-nums">
            {durationLabel}
          </span>
        ) : null}
        {step.usage ? (
          <span className="hidden sm:inline shrink-0 text-ui-xs text-fg-subtle tabular-nums" title={tCtx('ctx.usage.title')}>
            {ctxNumber(step.usage.totalTokens)} tok
          </span>
        ) : null}
        {statusIcon}
        {canExpand ? (
          <ChevronRight
            className="size-3.5 shrink-0 text-fg-subtle transition-transform duration-150 group-open:rotate-90"
            aria-hidden="true"
          />
        ) : null}
      </div>
    </>
  );

  return (
    <article
      className={cn(
        'localwb-step text-ui-xs',
        `kind-${step.kind}`,
        isConclusion && 'is-conclusion',
      )}
      data-session-id={sessionId ?? ''}
    >
      <div className="flex items-start gap-1.5 min-w-0">
        {canExpand ? (
          <details className="group min-w-0 flex-1 overflow-hidden rounded-lg border border-border-subtle/80 bg-card/70 transition-colors hover:bg-card open:bg-card">
            <summary className="flex min-w-0 cursor-pointer list-none items-center gap-2 px-2.5 py-1.5 text-left select-none [&::-webkit-details-marker]:hidden">
              {rowHeaderContent}
            </summary>

            {renderStepRowDetails({
              step,
              part,
              isConclusion,
              hasDetail,
              copiedId,
              onCopy: handleCopy,
              inputText,
              outputText,
              args,
              diff,
              unifiedDiff,
              diffBinary,
              texts,
            })}
          </details>
        ) : (
          <div className="flex min-w-0 flex-1 items-center gap-2 rounded-lg border border-border-subtle/80 bg-card/70 px-2.5 py-1.5 text-left transition-colors hover:bg-card">
            {rowHeaderContent}
          </div>
        )}

        {isConclusion ? <ConclusionCopyButton step={step} /> : null}
        {actions ? <div className="shrink-0 pt-0.5">{actions}</div> : null}
      </div>
    </article>
  );
}

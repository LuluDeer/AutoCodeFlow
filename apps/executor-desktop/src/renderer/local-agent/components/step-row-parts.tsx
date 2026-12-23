/**
 * StepRow 的展开详情与统一 diff 构造（从 shared-step-row.tsx 抽出；DOM/testid 原样保留）。
 */
import React from 'react';
import { Check, Copy, FileDiff } from 'lucide-react';
import { cn } from '../../ui';
import { lt } from '../texts';
import { messageRenderT } from '../message-render-texts';
import { tStepRow } from '../texts-step-row';
import type { FormattedDiff } from '../view-model';
import type { LocalStep, LocalToolPart } from '../types';

type StepRowTexts = (key: string, ...args: (string | number | boolean)[]) => string;

type UnifiedDiffLine = { kind: 'ctx' | 'del' | 'add'; text: string };

export function buildUnifiedDiffLines(before: string, after: string): { lines: UnifiedDiffLine[]; added: number; removed: number } {
  const a = before ? before.split('\n') : [];
  const b = after ? after.split('\n') : [];
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let endA = a.length - 1;
  let endB = b.length - 1;
  while (endA >= start && endB >= start && a[endA] === b[endB]) {
    endA -= 1;
    endB -= 1;
  }

  const lines: UnifiedDiffLine[] = [];
  const ctxBeforeStart = Math.max(0, start - 2);
  for (let i = ctxBeforeStart; i < start; i += 1) {
    lines.push({ kind: 'ctx', text: a[i] });
  }

  const midA = a.slice(start, endA + 1);
  const midB = b.slice(start, endB + 1);
  let added = 0;
  let removed = 0;

  if (midA.length * midB.length <= 20000 && midA.length > 0 && midB.length > 0) {
    const m = midA.length;
    const n = midB.length;
    const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
    for (let i = m - 1; i >= 0; i -= 1) {
      for (let j = n - 1; j >= 0; j -= 1) {
        dp[i][j] = midA[i] === midB[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (midA[i] === midB[j]) {
        lines.push({ kind: 'ctx', text: midA[i] });
        i += 1;
        j += 1;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        lines.push({ kind: 'del', text: midA[i] });
        removed += 1;
        i += 1;
      } else {
        lines.push({ kind: 'add', text: midB[j] });
        added += 1;
        j += 1;
      }
    }
    while (i < m) {
      lines.push({ kind: 'del', text: midA[i] });
      removed += 1;
      i += 1;
    }
    while (j < n) {
      lines.push({ kind: 'add', text: midB[j] });
      added += 1;
      j += 1;
    }
  } else {
    for (const line of midA) {
      lines.push({ kind: 'del', text: line });
      removed += 1;
    }
    for (const line of midB) {
      lines.push({ kind: 'add', text: line });
      added += 1;
    }
  }

  const ctxAfterEnd = Math.min(a.length, endA + 3);
  for (let i = endA + 1; i < ctxAfterEnd; i += 1) {
    lines.push({ kind: 'ctx', text: a[i] });
  }

  return { lines, added, removed };
}

function toolOutputTruncatedText(max: number, shownText: string, totalChars?: number): string {
  const lines = shownText ? shownText.split('\n').length : 0;
  return lt('localWb2.tool.outputTruncated', max, lines, totalChars ?? 0);
}

/** W3：开发者字段（工具名/路径/命令/耗时/token/增删行）只进展开详情层。 */
export interface StepRowMeta {
  toolName?: string;
  target?: string;
  durationLabel?: string | null;
  usageLabel?: string | null;
  changesLabel?: string | null;
}

function renderStepRowMeta(meta?: StepRowMeta): React.JSX.Element | null {
  const rows: Array<[string, string]> = [];
  if (meta?.toolName) rows.push([tStepRow('stepRow.meta.tool'), meta.toolName]);
  if (meta?.target) rows.push([tStepRow('stepRow.meta.target'), meta.target]);
  if (meta?.durationLabel) rows.push([tStepRow('stepRow.meta.duration'), meta.durationLabel]);
  if (meta?.usageLabel) rows.push([tStepRow('stepRow.meta.usage'), meta.usageLabel]);
  if (meta?.changesLabel) rows.push([tStepRow('stepRow.meta.changes'), meta.changesLabel]);
  if (rows.length === 0) return null;
  return (
    <div data-testid="step-row-meta" className="rounded-md border border-border-subtle bg-app/85 px-2.5 py-1.5">
      <p className="text-ui-xs font-medium text-fg-muted">{tStepRow('stepRow.meta.title')}</p>
      <dl className="mt-1 space-y-0.5">
        {rows.map(([label, value]) => (
          <div key={label} className="flex min-w-0 items-baseline gap-2 text-ui-xs">
            <dt className="w-10 shrink-0 text-fg-subtle">{label}</dt>
            <dd className="min-w-0 flex-1 truncate font-mono text-fg-secondary" title={value}>{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

export function renderStepRowDetails({
  step,
  part,
  isConclusion,
  hasDetail,
  copiedId,
  onCopy,
  inputText,
  outputText,
  args,
  diff,
  unifiedDiff,
  diffBinary,
  texts,
  meta,
}: {
  step: LocalStep;
  part: LocalToolPart | null;
  isConclusion: boolean;
  hasDetail: boolean;
  copiedId: string | null;
  onCopy: (id: string, value: string) => void;
  inputText: string;
  outputText: string;
  args: string;
  diff: FormattedDiff | null;
  unifiedDiff: { lines: UnifiedDiffLine[]; added: number; removed: number } | null;
  diffBinary: boolean;
  texts: StepRowTexts;
  meta?: StepRowMeta;
}): React.JSX.Element {
  return (
    <div className="space-y-2 border-t border-border-subtle/75 bg-subtle/20 px-2.5 py-2">
      {renderStepRowMeta(meta)}
      {isConclusion && hasDetail ? (
        <div className="overflow-hidden rounded-md border border-border-subtle bg-app/85">
          <div className="flex items-center justify-between gap-2 border-b border-border-subtle/80 bg-subtle/45 px-2.5 py-1">
            <span className="text-ui-xs font-medium text-fg-muted">{lt('localWb2.conclusion.details')}</span>
            <button
              type="button"
              className={cn(
                'inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-ui-xs transition-colors cursor-pointer',
                copiedId === 'detail' ? 'text-success' : 'text-fg-muted hover:bg-subtle hover:text-fg-primary',
              )}
              onClick={() => onCopy('detail', step.detail ?? '')}
            >
              {copiedId === 'detail' ? <Check className="size-3" /> : <Copy className="size-3" />}
              <span>{copiedId === 'detail' ? messageRenderT('messageRender.copied') : messageRenderT('messageRender.copy')}</span>
            </button>
          </div>
          <pre className="max-h-60 overflow-auto px-2.5 py-2 font-mono text-ui-xs leading-relaxed text-fg-primary whitespace-pre-wrap break-words">
            {step.detail}
          </pre>
        </div>
      ) : null}

      {part ? (
        <>
          <div className="overflow-hidden rounded-md border border-border-subtle bg-app/85">
            <div className="flex items-center justify-between gap-2 border-b border-border-subtle/80 bg-subtle/45 px-2.5 py-1">
              <span className="text-ui-xs font-medium text-fg-muted">{lt('localWb2.tool.input')}</span>
              {inputText ? (
                <button
                  type="button"
                  className={cn(
                    'inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-ui-xs transition-colors cursor-pointer',
                    copiedId === 'input' ? 'text-success' : 'text-fg-muted hover:bg-subtle hover:text-fg-primary',
                  )}
                  onClick={() => onCopy('input', inputText)}
                >
                  {copiedId === 'input' ? <Check className="size-3" /> : <Copy className="size-3" />}
                  <span>{copiedId === 'input' ? messageRenderT('messageRender.copied') : messageRenderT('messageRender.copy')}</span>
                </button>
              ) : null}
            </div>
            <pre className="max-h-48 overflow-auto px-2.5 py-2 font-mono text-ui-xs leading-relaxed text-fg-secondary whitespace-pre-wrap break-words">
              {inputText || texts('localWb.timeline.noArgs')}
            </pre>
          </div>

          <div className="overflow-hidden rounded-md border border-border-subtle bg-app/85">
            <div className="flex items-center justify-between gap-2 border-b border-border-subtle/80 bg-subtle/45 px-2.5 py-1">
              <span className="text-ui-xs font-medium text-fg-muted">{lt('localWb2.tool.output')}</span>
              {outputText ? (
                <button
                  type="button"
                  data-testid="tool-output-copy"
                  className={cn(
                    'inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-ui-xs transition-colors cursor-pointer',
                    copiedId === 'output' ? 'text-success' : 'text-fg-muted hover:bg-subtle hover:text-fg-primary',
                  )}
                  onClick={() => onCopy('output', outputText)}
                >
                  {copiedId === 'output' ? <Check className="size-3" /> : <Copy className="size-3" />}
                  <span>{copiedId === 'output' ? messageRenderT('messageRender.copied') : messageRenderT('messageRender.copy')}</span>
                </button>
              ) : null}
            </div>
            <pre
              data-testid="tool-output-text"
              className="max-h-60 overflow-auto px-2.5 py-2 font-mono text-ui-xs leading-relaxed text-fg-primary whitespace-pre-wrap break-words"
            >
              {outputText || (part.outputTruncated ? '' : lt('localWb2.tool.noOutput'))}
            </pre>
          </div>

          {part.outputTruncated ? (
            <p className="text-ui-xs text-fg-muted" role="note" data-testid="tool-output-truncated">
              {toolOutputTruncatedText(2000, outputText, part.outputChars)}
            </p>
          ) : null}
        </>
      ) : (!isConclusion && (args !== '' || hasDetail)) ? (
        <>
          {args !== '' ? (
            <div className="overflow-hidden rounded-md border border-border-subtle bg-app/85">
              <div className="flex items-center justify-between gap-2 border-b border-border-subtle/80 bg-subtle/45 px-2.5 py-1">
                <span className="text-ui-xs font-medium text-fg-muted">{texts('localWb.timeline.args')}</span>
                <button
                  type="button"
                  className={cn(
                    'inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-ui-xs transition-colors cursor-pointer',
                    copiedId === 'args' ? 'text-success' : 'text-fg-muted hover:bg-subtle hover:text-fg-primary',
                  )}
                  onClick={() => onCopy('args', args)}
                >
                  {copiedId === 'args' ? <Check className="size-3" /> : <Copy className="size-3" />}
                  <span>{copiedId === 'args' ? messageRenderT('messageRender.copied') : messageRenderT('messageRender.copy')}</span>
                </button>
              </div>
              <pre className="max-h-48 overflow-auto px-2.5 py-2 font-mono text-ui-xs leading-relaxed text-fg-secondary whitespace-pre-wrap break-words">
                {args}
              </pre>
            </div>
          ) : null}
          {hasDetail ? (
            <div className="overflow-hidden rounded-md border border-border-subtle bg-app/85">
              <div className="flex items-center justify-between gap-2 border-b border-border-subtle/80 bg-subtle/45 px-2.5 py-1">
                <span className="text-ui-xs font-medium text-fg-muted">{texts('localWb.timeline.detail')}</span>
                <button
                  type="button"
                  className={cn(
                    'inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-ui-xs transition-colors cursor-pointer',
                    copiedId === 'detail' ? 'text-success' : 'text-fg-muted hover:bg-subtle hover:text-fg-primary',
                  )}
                  onClick={() => onCopy('detail', step.detail ?? '')}
                >
                  {copiedId === 'detail' ? <Check className="size-3" /> : <Copy className="size-3" />}
                  <span>{copiedId === 'detail' ? messageRenderT('messageRender.copied') : messageRenderT('messageRender.copy')}</span>
                </button>
              </div>
              <pre className="max-h-60 overflow-auto px-2.5 py-2 font-mono text-ui-xs leading-relaxed text-fg-primary whitespace-pre-wrap break-words">
                {step.detail}
              </pre>
            </div>
          ) : null}
        </>
      ) : null}

      {diff ? (
        <div className="overflow-hidden rounded-md border border-border-subtle bg-app/85">
          <div className="flex items-center justify-between gap-2 border-b border-border-subtle/80 bg-subtle/45 px-2.5 py-1.5">
            <div className="flex min-w-0 items-center gap-1.5">
              <FileDiff className="size-3 shrink-0 text-fg-muted" aria-hidden="true" />
              <code className="truncate font-mono text-ui-xs text-fg-primary">{diff.path}</code>
            </div>
            {unifiedDiff ? (
              <div className="flex shrink-0 items-center gap-2 font-mono text-ui-xs tabular-nums">
                {unifiedDiff.added > 0 ? <span className="text-success">+{unifiedDiff.added}</span> : null}
                {unifiedDiff.removed > 0 ? <span className="text-danger">-{unifiedDiff.removed}</span> : null}
              </div>
            ) : null}
          </div>

          {diffBinary ? (
            <p className="px-2.5 py-2 text-ui-xs text-fg-muted" role="note" data-testid="diff-binary">
              {lt('localWb2.diff.binary')}
            </p>
          ) : unifiedDiff ? (
            <div className="max-h-64 overflow-auto py-1 font-mono text-ui-xs leading-[1.55]">
              {unifiedDiff.lines.map((line, idx) => (
                <div
                  key={idx}
                  className={cn(
                    'flex px-2.5 whitespace-pre',
                    line.kind === 'del' && 'bg-danger-soft/50 text-danger',
                    line.kind === 'add' && 'bg-success-soft/50 text-success',
                    line.kind === 'ctx' && 'text-fg-muted',
                  )}
                >
                  <span className="w-4 shrink-0 select-none opacity-75">
                    {line.kind === 'del' ? '-' : line.kind === 'add' ? '+' : ' '}
                  </span>
                  <span className="min-w-0 flex-1">{line.text || ' '}</span>
                </div>
              ))}
            </div>
          ) : null}

          {(diff.redacted || diff.truncated) ? (
            <div className="border-t border-border-subtle px-2.5 py-1.5 space-y-0.5 text-ui-xs text-fg-muted">
              {diff.redacted ? <p role="note">{lt('localWb2.diff.redacted')}</p> : null}
              {diff.truncated ? <p>{lt('localWb2.diff.truncated')}</p> : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

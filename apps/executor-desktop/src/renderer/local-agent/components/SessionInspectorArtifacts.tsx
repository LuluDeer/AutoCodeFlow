/**
 * 会话详情 · 产物 Tab（R385 WB-01）。
 */
import React from 'react';
import { Eye, FileText } from 'lucide-react';
import { Button, cn } from '../../ui';
import { lt } from '../texts';
import { tResult } from '../texts-result';
import type { LocalSession, LocalStep } from '../types';

const MAX_ARTIFACTS = 50;
type ArtifactsFeedback = { tone: 'ok' | 'error'; text: string } | null;

function artifactPathOf(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const value = raw.trim();
  if (!value || value.length > 200) return '';
  if (value.startsWith('/') || value.startsWith('\\')) return '';
  if (/^[A-Za-z]:/.test(value) || value.includes('://')) return '';
  if (value.split(/[\\/]+/).some((segment) => segment === '..')) return '';
  return value;
}

export function aggregateArtifacts(steps: readonly LocalStep[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const step of Array.isArray(steps) ? steps : []) {
    const record = step as unknown as Record<string, unknown>;
    const candidates: unknown[] = [];
    if (Array.isArray(record.writtenFiles)) candidates.push(...record.writtenFiles);
    const rawPart = record.toolPart;
    if (rawPart && typeof rawPart === 'object' && Array.isArray((rawPart as { writtenFiles?: unknown }).writtenFiles)) {
      candidates.push(...((rawPart as { writtenFiles: unknown[] }).writtenFiles));
    }
    for (const raw of candidates) {
      const path = artifactPathOf(raw);
      if (!path || seen.has(path)) continue;
      seen.add(path);
      out.push(path);
      if (out.length >= MAX_ARTIFACTS) return out;
    }
  }
  return out;
}

export interface SessionInspectorArtifactsProps {
  activeSession: LocalSession;
  revealReady: boolean;
  revealFeedback: ArtifactsFeedback;
  onReveal: (path: string) => void;
}

export default function SessionInspectorArtifacts({
  activeSession,
  revealReady,
  revealFeedback,
  onReveal,
}: SessionInspectorArtifactsProps): React.JSX.Element {
  const artifacts = aggregateArtifacts(activeSession.steps);
  return (
    <section className="space-y-3 text-xs" data-testid="inspector-artifacts">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-fg-muted">{lt('localWb4.inspector.artifacts.title')}</h3>
        <span className="text-xs font-medium text-fg-muted tabular-nums" data-testid="inspector-artifacts-count">
          {lt('localWb4.inspector.artifacts.count', artifacts.length)}
        </span>
      </div>
      {artifacts.length === 0 ? (
        <p className="py-2 text-xs text-fg-muted" data-testid="inspector-artifacts-empty">
          {lt('localWb4.inspector.artifacts.empty')}
        </p>
      ) : (
        <ul className="divide-y divide-border-subtle/70" data-testid="inspector-artifact-list">
          {artifacts.map((path) => (
            <li
              key={path}
              className="group flex items-center justify-between gap-2 py-2 first:pt-0 last:pb-0"
              data-path={path}
              data-testid="inspector-artifact-row"
            >
              <span className="flex min-w-0 items-center gap-2 font-mono text-xs text-fg-primary" title={path}>
                <FileText className="size-3.5 shrink-0 text-fg-muted" />
                <span className="truncate">{path}</span>
              </span>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                className="shrink-0 text-fg-muted hover:text-fg-primary"
                data-testid="inspector-artifact-locate"
                disabled={!revealReady}
                title={revealReady ? undefined : tResult('result.files.noBridge')}
                onClick={() => onReveal(path)}
              >
                <Eye className="size-3" />
                {lt('localWb4.inspector.artifacts.locate')}
              </Button>
            </li>
          ))}
        </ul>
      )}
      {revealFeedback ? (
        <p
          className={cn('text-xs', revealFeedback.tone === 'error' ? 'text-danger' : 'text-success')}
          role={revealFeedback.tone === 'error' ? 'alert' : 'status'}
          data-testid="inspector-artifacts-feedback"
        >
          {revealFeedback.text}
        </p>
      ) : null}
    </section>
  );
}

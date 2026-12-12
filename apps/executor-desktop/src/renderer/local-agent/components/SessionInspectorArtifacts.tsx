/**
 * 会话详情 · 产物 Tab（R385 WB-01）。
 *
 * 只读清单：聚合 steps[].writtenFiles 与 toolPart.writtenFiles（旧桥/异常载荷兼容），
 * 按路径去重并截断到 50 条；每项只提供「定位」入口，不做勾选/上下文注入。
 */
import React from 'react';
import Icon from '../../components/Icon';
import { lt } from '../texts';
import { tResult } from '../texts-result';
import type { LocalSession, LocalStep } from '../types';

const MAX_ARTIFACTS = 50;
type ArtifactsFeedback = { tone: 'ok' | 'error'; text: string } | null;

/** 与 preload writtenFiles 白名单同口径：只收相对路径，拒绝绝对路径 / 盘符 / 协议 / .. 段。 */
function artifactPathOf(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const value = raw.trim();
  if (!value || value.length > 200) return '';
  if (value.startsWith('/') || value.startsWith('\\')) return '';
  if (/^[A-Za-z]:/.test(value) || value.includes('://')) return '';
  if (value.split(/[\\/]+/).some((segment) => segment === '..')) return '';
  return value;
}

/** 产物聚合：step 与 toolPart 两层 writtenFiles 去重，保持首次出现顺序，最多 50 条。 */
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
    <section className="wb-inspector-block" data-testid="inspector-artifacts">
      <h3>
        {lt('localWb4.inspector.artifacts.title')}
        <span className="wb-inspector-count" data-testid="inspector-artifacts-count">
          {lt('localWb4.inspector.artifacts.count', artifacts.length)}
        </span>
      </h3>
      {artifacts.length === 0 ? (
        <p className="wb-state-card is-inline" data-testid="inspector-artifacts-empty">
          {lt('localWb4.inspector.artifacts.empty')}
        </p>
      ) : (
        <ul className="wb-artifact-list" data-testid="inspector-artifact-list">
          {artifacts.map((path) => (
            <li key={path} className="wb-artifact-row" data-path={path} data-testid="inspector-artifact-row">
              <span className="wb-artifact-path" title={path}>{path}</span>
              <button
                type="button"
                className="btn btn-xs btn-outline"
                data-testid="inspector-artifact-locate"
                disabled={!revealReady}
                title={revealReady ? undefined : tResult('result.files.noBridge')}
                onClick={() => onReveal(path)}
              >
                <Icon name="eye" className="icon-xs" />
                {lt('localWb4.inspector.artifacts.locate')}
              </button>
            </li>
          ))}
        </ul>
      )}
      {revealFeedback ? (
        <p
          className={`wb-feedback is-${revealFeedback.tone}`}
          role={revealFeedback.tone === 'error' ? 'alert' : 'status'}
          data-testid="inspector-artifacts-feedback"
        >
          {revealFeedback.text}
        </p>
      ) : null}
    </section>
  );
}

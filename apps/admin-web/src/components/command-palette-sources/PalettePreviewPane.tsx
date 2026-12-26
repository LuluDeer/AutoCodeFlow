/**
 * UX-OPT-4: 桌面端右侧上下文预览窗（≥768px 分栏展示）。
 *
 * 展示当前高亮条目的图标、分组 badge、状态、完整标题与描述、目标路由路径、
 * 任务行内操作说明与键帽提示；切换高亮项时通过 `key={entry.key}` 触发
 * 140ms `opacity, transform` 轻交叉过渡（遵守 `prefers-reduced-motion`）。
 */
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { theme } from 'antd';
import type { EntityKind } from '../palette-sections';
import { renderSnippetHighlight } from '../palette-workspace-sources';
import { PaletteHighlightText } from './palette-highlight';

export type PalettePreviewStatusTone = 'neutral' | 'success' | 'warning' | 'danger' | 'info';

export interface PalettePreviewEntry {
  key: string;
  kind: EntityKind | 'recent';
  sourceKind?: EntityKind;
  icon: ReactNode;
  groupLabel: string;
  title: string;
  description?: string;
  statusText?: string;
  statusTone?: PalettePreviewStatusTone;
  targetPath: string;
  inlineActionLabels?: string[];
  isRecent?: boolean;
  hasSessionSnippet?: boolean;
}

export interface PalettePreviewPaneProps {
  entry: PalettePreviewEntry | null;
  query: string;
}

const SUCCESS_STATUSES = new Set(['active', 'online', 'success', 'succeeded', 'healthy', 'ready']);
const WARNING_STATUSES = new Set(['paused', 'busy', 'degraded', 'cancelled', 'canceled', 'pending']);
const DANGER_STATUSES = new Set(['failed', 'error', 'offline', 'timeout', 'timed_out', 'rejected']);
const INFO_STATUSES = new Set(['running', 'queued', 'in_progress', 'team', '团队共享']);

function resolveStatusTone(raw: string): PalettePreviewStatusTone {
  const normalized = raw.trim().toLowerCase();
  if (SUCCESS_STATUSES.has(normalized)) return 'success';
  if (WARNING_STATUSES.has(normalized)) return 'warning';
  if (DANGER_STATUSES.has(normalized)) return 'danger';
  if (INFO_STATUSES.has(normalized)) return 'info';
  return 'neutral';
}

/** 从分组类型与描述摘要中提取可展示的状态标签与语义色。 */
export function extractPreviewStatus(
  kind: EntityKind,
  description?: string,
  explicitStatus?: string,
): { text: string; tone: PalettePreviewStatusTone } | undefined {
  if (explicitStatus?.trim()) {
    const clean = explicitStatus.trim();
    return { text: clean, tone: resolveStatusTone(clean) };
  }
  const parts = (description ?? '')
    .split(' · ')
    .map((p) => p.trim())
    .filter(Boolean);

  if (kind === 'task' || kind === 'execution') {
    const first = parts[0];
    if (first) return { text: first, tone: resolveStatusTone(first) };
  }
  if (kind === 'executor') {
    const last = parts[parts.length - 1];
    if (last) return { text: last, tone: resolveStatusTone(last) };
  }
  if (kind === 'runPreset') {
    const first = parts[0];
    if (first) return { text: first, tone: resolveStatusTone(first) };
  }
  if (kind === 'pendingApproval') {
    return { text: 'pending', tone: 'warning' };
  }
  return undefined;
}

export function PalettePreviewPane({ entry, query }: PalettePreviewPaneProps) {
  const { t } = useTranslation();
  const { token } = theme.useToken();

  return (
    <aside
      className="acf-palette-preview"
      aria-label={t('palette.preview.aria')}
      data-testid="palette-preview-pane"
    >
      {!entry ? (
        <div className="acf-palette-preview-empty" data-testid="palette-preview-empty">
          {t('palette.preview.empty')}
        </div>
      ) : (
        <div
          key={entry.key}
          className="acf-palette-preview-body"
          data-testid="palette-preview-body"
          data-preview-key={entry.key}
        >
          <div className="acf-palette-preview-main">
            <div className="acf-palette-preview-head">
              <span className="acf-palette-preview-icon" aria-hidden="true">
                {entry.icon}
              </span>
              <div className="acf-palette-preview-badges">
                <span className="acf-palette-preview-group" data-testid="palette-preview-group">
                  {entry.groupLabel}
                </span>
                {entry.statusText && (
                  <span
                    className={`acf-palette-preview-status acf-palette-preview-status--${entry.statusTone ?? 'neutral'}`}
                    data-testid="palette-preview-status"
                  >
                    <span className="acf-palette-preview-status-dot" aria-hidden="true" />
                    {entry.statusText}
                  </span>
                )}
              </div>
            </div>

            <h3 className="acf-palette-preview-title" data-testid="palette-preview-title">
              {entry.isRecent ? entry.title : <PaletteHighlightText text={entry.title} query={query} />}
            </h3>

            <p className="acf-palette-preview-desc" data-testid="palette-preview-desc">
              {entry.description ? (
                entry.hasSessionSnippet ? (
                  renderSnippetHighlight(entry.description, token.colorPrimaryBg, token.colorPrimaryText)
                ) : entry.isRecent ? (
                  entry.description
                ) : (
                  <PaletteHighlightText text={entry.description} query={query} />
                )
              ) : (
                t('palette.preview.noDesc')
              )}
            </p>

            <div className="acf-palette-preview-card">
              <span className="acf-palette-preview-label">{t('palette.preview.target')}</span>
              <code className="acf-palette-preview-path" data-testid="palette-preview-path">
                {entry.targetPath}
              </code>
            </div>

            {entry.inlineActionLabels && entry.inlineActionLabels.length > 0 && (
              <div className="acf-palette-preview-card" data-testid="palette-preview-actions">
                <span className="acf-palette-preview-label">{t('palette.preview.actions')}</span>
                <div className="acf-palette-preview-action-tags">
                  {entry.inlineActionLabels.map((label) => (
                    <span key={label} className="acf-palette-preview-action-tag">
                      {label}
                    </span>
                  ))}
                </div>
                <span className="acf-palette-preview-hint">{t('palette.preview.actionsHint')}</span>
              </div>
            )}

            {entry.isRecent && (
              <div className="acf-palette-preview-recent-note" data-testid="palette-preview-recent-note">
                {t('palette.preview.recentHint')}
              </div>
            )}
          </div>

          <div className="acf-palette-preview-keys" data-testid="palette-preview-keys">
            <span className="acf-palette-preview-key-item">
              <kbd className="acf-palette-kbd">Enter</kbd>
              <span>{t('palette.hint.openShort')}</span>
            </span>
            <span className="acf-palette-preview-key-item">
              <kbd className="acf-palette-kbd">Tab</kbd>
              <span>{t('palette.hint.groupJumpShort')}</span>
            </span>
            {entry.inlineActionLabels && entry.inlineActionLabels.length > 0 && (
              <span className="acf-palette-preview-key-item">
                <kbd className="acf-palette-kbd">→</kbd>
                <span>{t('palette.preview.inlineNavHint')}</span>
              </span>
            )}
          </div>
        </div>
      )}
    </aside>
  );
}

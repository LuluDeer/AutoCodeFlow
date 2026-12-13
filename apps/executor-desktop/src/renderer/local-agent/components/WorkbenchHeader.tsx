/**
 * 工作台顶栏（产品级重构）：≤56px 的轻量条。
 * 左侧产品标识 + 工作台；右侧模型/provider 选择、会话 token 总量、连接状态 pill
 * （点击展开高级连接面板）、新会话主按钮、设置入口、窄屏会话菜单。
 * WB-17：模型选择与落地页共用 controller.model；token 只报真实用量总和，不造窗口占比。
 * R391：待审批入口只消费 controller.sessions 的真实状态（status === 'waiting_approval'），
 * 数量为 0 时不渲染；不新增假通知数据源。
 */
import React from 'react';
import Icon from '../../components/Icon';
import { lt } from '../texts';
import type { LocalProviderView } from '../types';
import type { Drawer } from './shared';

/** R391：顶栏待审批入口图标（bell）。Icon.tsx 不在本切片边界内，这里用同风格线性 SVG。 */
function PendingApprovalsIcon({ className }: { className?: string }): React.JSX.Element {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M6 8a6 6 0 0 1 12 0c0 7 3 7 3 9H3c0-2 3-2 3-9" />
      <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
    </svg>
  );
}

export interface WorkbenchHeaderProps {
  connectionText: string;
  connectionTone: 'ok' | 'local' | 'warn' | 'off';
  connectionOpen: boolean;
  hasSession: boolean;
  busy: boolean;
  drawer: Drawer;
  railId: string;
  connectionId: string;
  models: readonly LocalProviderView[];
  model: string;
  relayReady: boolean;
  onModelChange: (value: string) => void;
  /** activeSession 的 step.usage.totalTokens 总和；无任何用量记录时为 null。 */
  usageTotal: number | null;
  /** 待审批会话数；仅 > 0 时渲染入口。 */
  pendingApprovals: number;
  /** 待审批会话前 3 个标题；多会话时用于 title。 */
  pendingApprovalTitles?: readonly string[];
  onOpenPendingApprovals: () => void;
  onToggleConnection: () => void;
  onNewSession: () => void;
  onOpenConfig: () => void;
  onToggleRail: () => void;
}

export default function WorkbenchHeader({
  connectionText,
  connectionTone,
  connectionOpen,
  hasSession,
  busy,
  drawer,
  railId,
  connectionId,
  models,
  model,
  relayReady,
  onModelChange,
  usageTotal,
  pendingApprovals = 0,
  pendingApprovalTitles = [],
  onOpenPendingApprovals,
  onToggleConnection,
  onNewSession,
  onOpenConfig,
  onToggleRail,
}: WorkbenchHeaderProps): React.JSX.Element {
  const modelList = Array.isArray(models) ? models : [];
  const current = modelList.find((item) => item.id === model) ?? null;
  const currentLabel = model === '__relay__'
    ? lt('localWb2.model.relay')
    : current ? `${current.label} · ${current.model}` : model;
  const noModels = modelList.length === 0 && !relayReady;
  const hasUsage = typeof usageTotal === 'number' && Number.isFinite(usageTotal);
  const usageText = hasUsage ? usageTotal.toLocaleString('en-US') : '—';
  const usageTitle = !hasUsage
    ? lt('localWb4.header.usage.emptyTitle')
    : lt('localWb4.header.usage.title', usageTotal.toLocaleString('en-US'));
  const pendingAria = lt('localWb4.header.pendingApprovals.aria', pendingApprovals);
  const pendingTitles = pendingApprovals > 0 ? pendingApprovalTitles.slice(0, 3) : [];
  const pendingTitle = pendingTitles.length > 0
    ? lt('localWb4.header.pendingApprovals.title', pendingApprovals, pendingTitles.join(lt('localWb4.header.pendingApprovals.separator')))
    : pendingAria;

  return (
    <header className="wb-head">
      <div className="wb-head-brand">
        <span className="wb-brand-mark" aria-hidden="true">
          <Icon name="spark" className="wb-brand-icon" />
        </span>
        <strong className="wb-brand-name">{lt('localWb.title')}</strong>
        <span className="wb-brand-sub">{lt('localWb4.brand.sub')}</span>
      </div>

      <div className="wb-head-actions">
        <div className="wb-head-context">
          {noModels ? (
            <span className="wb-model-empty" data-testid="wb-model-empty">
              <span>{lt('localWb4.header.model.empty')}</span>
              <button
                type="button"
                className="btn btn-xs btn-outline"
                data-testid="wb-model-config"
                onClick={onOpenConfig}
              >{lt('localWb4.header.model.configure')}</button>
            </span>
          ) : (
            <label className="wb-model-picker">
              <span className="wb-model-picker-label">{lt('localWb4.header.model.label')}</span>
              <select
                className="wb-model-select"
                data-testid="wb-model-select"
                aria-label={lt('localWb4.header.model.label')}
                value={model}
                title={currentLabel || undefined}
                onChange={(event) => onModelChange(event.target.value)}
              >
                {relayReady ? <option value="__relay__">{lt('localWb2.model.relay')}</option> : null}
                {modelList.map((item) => (
                  <option key={item.id} value={item.id}>{item.label} · {item.model}</option>
                ))}
                {model && model !== '__relay__' && !current ? <option value={model}>{model}</option> : null}
              </select>
            </label>
          )}
          {hasSession ? (
            <span className="wb-usage" data-testid="wb-header-usage" title={usageTitle}>
              <span className="wb-usage-label">{lt('localWb4.header.usage.label')}</span>
              <span className="wb-usage-value" data-empty={hasUsage ? 'false' : 'true'}>{usageText}</span>
            </span>
          ) : null}
        </div>

        <button
          type="button"
          className={`wb-conn-pill is-${connectionTone}`}
          data-testid="wb-connection-status"
          aria-expanded={connectionOpen}
          aria-controls={connectionOpen ? connectionId : undefined}
          aria-label={`${lt('localWb4.connection.expand')}: ${connectionText}`}
          onClick={onToggleConnection}
        >
          <span className="wb-conn-dot" aria-hidden="true" />
          <span className="wb-conn-text">{connectionText}</span>
          <Icon name="expand" className="wb-conn-caret" />
        </button>

        {pendingApprovals > 0 ? (
          <button
            type="button"
            className="btn btn-sm btn-ghost wb-icon-btn wb-pending-btn"
            data-testid="wb-pending-approvals"
            aria-label={pendingAria}
            title={pendingTitle}
            onClick={onOpenPendingApprovals}
          >
            <PendingApprovalsIcon className="icon-sm" />
            <span className="wb-pending-badge" aria-hidden="true">
              {pendingApprovals > 99 ? '99+' : pendingApprovals}
            </span>
          </button>
        ) : null}

        <button
          type="button"
          className="btn btn-sm btn-primary wb-new-btn"
          data-testid="wb-new-session"
          disabled={busy}
          onClick={onNewSession}
        >
          <Icon name="spark" className="icon-xs" />
          <span>{lt('localWb4.action.newSession')}</span>
        </button>

        <button
          type="button"
          className="btn btn-sm btn-ghost wb-icon-btn"
          aria-label={lt('localWb4.action.settings')}
          title={lt('localWb4.action.settings')}
          onClick={onOpenConfig}
        >
          <Icon name="gear" className="icon-sm" />
        </button>

        <button
          type="button"
          className="btn btn-sm btn-ghost wb-icon-btn wb-rail-toggle"
          aria-controls={railId}
          aria-expanded={drawer === 'rail'}
          aria-label={lt('localWb4.action.sessions')}
          title={lt('localWb4.action.sessions')}
          onClick={onToggleRail}
        >
          <Icon name="folder" className="icon-sm" />
          {hasSession ? null : <span className="wb-rail-toggle-dot" aria-hidden="true" />}
        </button>
      </div>
    </header>
  );
}

/**
 * 工作台顶栏（产品级重构）：≤56px 的轻量条。
 * 左侧产品标识 + 工作台；右侧模型/provider 选择、会话 token 总量、连接状态 pill
 * （点击展开高级连接面板）、新会话主按钮、设置入口、窄屏会话菜单。
 * WB-17：模型选择与落地页共用 controller.model；token 只报真实用量总和，不造窗口占比。
 * 通知：当前渲染层没有真实通知数据源，按审计允许的产品决策不新增假通知入口。
 */
import React from 'react';
import Icon from '../../components/Icon';
import { lt } from '../texts';
import type { LocalProviderView } from '../types';
import type { Drawer } from './shared';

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

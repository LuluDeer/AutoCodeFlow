/**
 * 工作台顶栏（产品级重构）：≤56px 的轻量条。
 * 左侧产品标识 + 工作台；右侧连接状态 pill（点击展开高级连接面板）、新会话主按钮、
 * 设置入口、窄屏会话菜单。旧顶部连接工具带已移除。
 */
import React from 'react';
import Icon from '../../components/Icon';
import { lt } from '../texts';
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
  onToggleConnection,
  onNewSession,
  onOpenConfig,
  onToggleRail,
}: WorkbenchHeaderProps): React.JSX.Element {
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

/**
 * 首屏着陆页（产品级重构）：无会话时的默认主区。
 * 居中 hero + 大输入框 + 主按钮「开始」+ 5 张业务语言起步卡；点击卡片把文案放进输入框，
 * 一键开始。工作区/模型/权限等高阶配置折叠在「更多选项」里，默认收起。
 * 首启不要求填写四个字段，一句话即可开工。
 */
import React, { useRef, useState } from 'react';
import Icon from '../../components/Icon';
import type { LocalProviderView } from '../types';
import { lt, type LtKey } from '../texts';
import { tWs } from '../texts-workspace';
import { t } from './shared';
import type { CreateMissingItem } from './useLocalWorkbenchController';

/** 缺项 → 错误条动作按钮文案与 testid（动作出口由父级提供：选目录 / 去配置）。 */
const MISSING_ACTION_TEXT: Record<CreateMissingItem['action'], LtKey> = {
  'pick-workspace': 'localWb4.setup.pickWorkspace',
  'open-config': 'localWb4.setup.connectModel',
};

const EMPTY_MISSING: CreateMissingItem[] = [];

const QUICK_STARTS = [
  { key: 'localWb4.quick.plan', prompt: 'localWb4.quick.planPrompt', icon: 'spark' },
  { key: 'localWb4.quick.risk', prompt: 'localWb4.quick.riskPrompt', icon: 'shield' },
  { key: 'localWb4.quick.weekly', prompt: 'localWb4.quick.weeklyPrompt', icon: 'doc' },
  { key: 'localWb4.quick.explain', prompt: 'localWb4.quick.explainPrompt', icon: 'eye' },
  { key: 'localWb4.quick.test', prompt: 'localWb4.quick.testPrompt', icon: 'check' },
] as const satisfies readonly { key: LtKey; prompt: LtKey; icon: string }[];

export interface WorkbenchLandingProps {
  busy: boolean;
  error: string | null;
  onDismissError: () => void;
  /** 选中会话详情加载失败（getSession 失败）；与 actionError 不同源，独立提示 + 重试。可省略。 */
  detailError?: string | null;
  onRetryDetail?: () => void;
  /**
   * 与 error 配对的结构化缺项（缺工作区 / 缺模型）。非空时错误条为每一项渲染可点击的下一步，
   * 而不是只有一句话 + 关闭；为空时保持纯文案错误条。可省略，旧调用方无需改动。
   */
  missingItems?: readonly CreateMissingItem[];
  onStart: (prompt: string) => void;
  models: LocalProviderView[];
  model: string;
  onModelChange: (value: string) => void;
  workspace: string;
  recentWorkspaces: string[];
  onUseRecent: (path: string) => void;
  onPick: () => void;
  execOff: boolean;
  onEnableExec: () => void;
  relayReady: boolean;
  relayHint: string | null;
  /** 高级表单兼容路径：保留 c.create() 能力，默认不展示。 */
  advancedGoal: string;
  onAdvancedGoalChange: (value: string) => void;
  onAdvancedCreate: () => void;
  canAdvancedCreate: boolean;
  onOpenConfig: () => void;
}

export default function WorkbenchLanding({
  busy,
  error,
  onDismissError,
  detailError = null,
  onRetryDetail,
  missingItems = EMPTY_MISSING,
  onStart,
  models,
  model,
  onModelChange,
  workspace,
  recentWorkspaces,
  onUseRecent,
  onPick,
  execOff,
  onEnableExec,
  relayReady,
  relayHint,
  advancedGoal,
  onAdvancedGoalChange,
  onAdvancedCreate,
  canAdvancedCreate,
  onOpenConfig,
}: WorkbenchLandingProps): React.JSX.Element {
  const [prompt, setPrompt] = useState('');
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const submittingRef = useRef(false);
  // 父级 setBusy 异步生效；本地 ref 同 tick 挡住双击/连按 Ctrl+Enter。
  if (!busy && submittingRef.current) submittingRef.current = false;

  function submit(): void {
    const value = prompt.trim();
    if (!value || busy || submittingRef.current) return;
    submittingRef.current = true;
    onStart(value);
  }

  function useQuick(promptKey: LtKey): void {
    setPrompt(lt(promptKey));
    inputRef.current?.focus();
  }

  // FV-03：清单直接消费 controller 派生的 actionMissing（与错误条同源），不另做判定。
  const missingFields = new Set(missingItems.map((item) => item.field));
  const workspaceDone = !missingFields.has('workspace');
  const modelDone = !missingFields.has('model');
  const permissionDone = !execOff;
  const setupDone = workspaceDone && modelDone && permissionDone;
  const modelLabel = models.find((item) => item.id === model)?.label
    ?? (model === '__relay__' ? lt('localWb2.model.relay') : lt('localWb4.setup.model'));

  return (
    <div className="wb-landing" data-testid="first-run-guide">
      <section className="wb-hero" aria-labelledby="wb-hero-title">
        <span className="wb-hero-mark" aria-hidden="true"><Icon name="spark" className="wb-hero-icon" /></span>
        <h1 className="wb-hero-title" id="wb-hero-title">{lt('localWb4.landing.title')}</h1>
        <p className="wb-hero-sub">{lt('localWb4.landing.subtitle')}</p>
      </section>

      {/* FV-03：常驻就绪清单——完成一项后其余项与下一步仍在，不再随错误条一次性消失。 */}
      <section
        className="wb-setup"
        data-testid="wb-readiness"
        data-ready={setupDone ? 'true' : 'false'}
        aria-label={lt('localWb4.setup.checklistAria')}
      >
        <span className="wb-setup-lead">{lt('localWb4.setup.checklistLead')}</span>
        <span className="wb-setup-items">
          <button
            type="button"
            className={`wb-setup-item ${workspaceDone ? 'is-done' : 'is-missing'}`}
            data-testid="wb-check-workspace"
            data-done={workspaceDone ? 'true' : 'false'}
            disabled={busy || workspaceDone}
            title={workspace || undefined}
            onClick={onPick}
          >
            <span className="wb-setup-mark" aria-hidden="true">{workspaceDone ? '✓' : '○'}</span>
            <span>{lt('localWb4.setup.workspace')}</span>
            <span className="wb-setup-value">
              {workspaceDone ? (workspace.split(/[\\/]/).pop() || workspace) : lt('localWb4.setup.pickWorkspace')}
            </span>
            <span className="sr-only">{workspaceDone ? lt('localWb4.setup.itemDone') : lt('localWb4.setup.itemTodo')}</span>
          </button>
          <button
            type="button"
            className={`wb-setup-item ${modelDone ? 'is-done' : 'is-missing'}`}
            data-testid="wb-check-model"
            data-done={modelDone ? 'true' : 'false'}
            disabled={busy || modelDone}
            onClick={onOpenConfig}
          >
            <span className="wb-setup-mark" aria-hidden="true">{modelDone ? '✓' : '○'}</span>
            <span>{lt('localWb4.setup.model')}</span>
            <span className="wb-setup-value">{modelDone ? modelLabel : lt('localWb4.setup.connectModel')}</span>
            <span className="sr-only">{modelDone ? lt('localWb4.setup.itemDone') : lt('localWb4.setup.itemTodo')}</span>
          </button>
          <button
            type="button"
            className={`wb-setup-item ${permissionDone ? 'is-done' : 'is-missing'}`}
            data-testid="wb-check-permission"
            data-done={permissionDone ? 'true' : 'false'}
            disabled={busy || permissionDone}
            onClick={onOpenConfig}
          >
            <span className="wb-setup-mark" aria-hidden="true">{permissionDone ? '✓' : '○'}</span>
            <span>{lt('localWb4.setup.permission')}</span>
            <span className="wb-setup-value">
              {permissionDone ? lt('localWb4.setup.permissionSandbox') : lt('localWb4.setup.permissionReadonly')}
            </span>
            <span className="sr-only">{permissionDone ? lt('localWb4.setup.itemDone') : lt('localWb4.setup.itemTodo')}</span>
          </button>
        </span>
        <span className={`wb-setup-status ${setupDone ? 'is-ready' : ''}`} data-testid="wb-readiness-status" role="status">
          {setupDone ? lt('localWb4.setup.checklistDone') : lt('localWb4.setup.checklistTodo')}
        </span>
      </section>

      {error ? (
        <div className="wb-alert is-error wb-landing-error" role="alert">
          <span className="wb-landing-error-text">{error}</span>
          {missingItems.length > 0 ? (
            <span className="wb-landing-error-actions">
              {missingItems.map((item) => (
                <button
                  key={item.action}
                  type="button"
                  className={`btn btn-xs ${item.action === 'open-config' ? 'btn-primary' : 'btn-outline'}`}
                  data-testid={`wb-missing-${item.action}`}
                  disabled={busy}
                  onClick={() => (item.action === 'pick-workspace' ? onPick() : onOpenConfig())}
                >
                  {lt(MISSING_ACTION_TEXT[item.action])}
                </button>
              ))}
            </span>
          ) : null}
          <button type="button" className="btn btn-xs btn-outline" onClick={onDismissError}>{t('localWb.action.dismiss')}</button>
        </div>
      ) : null}

      {detailError ? (
        <article className="wb-notice is-warn" role="alert">
          <Icon name="clock" className="wb-notice-icon" />
          <div className="wb-notice-body">
            <strong>{lt('localWb4.notice.detail')}</strong>
            <p>{detailError}</p>
          </div>
          {onRetryDetail ? (
            <button type="button" className="btn btn-sm btn-outline" onClick={onRetryDetail}>
              {t('localWb.action.retry')}
            </button>
          ) : null}
        </article>
      ) : null}

      <div className="wb-start-box">
        <textarea
          ref={inputRef}
          className="wb-start-input"
          data-testid="wb-start-input"
          rows={3}
          value={prompt}
          placeholder={lt('localWb4.landing.placeholder')}
          aria-label={lt('localWb4.landing.inputLabel')}
          disabled={busy}
          onChange={(e) => setPrompt(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              submit();
            }
          }}
        />
        <div className="wb-start-actions">
          <span className="wb-hint">{lt('localWb4.composer.hint')}</span>
          <button
            type="button"
            className="btn btn-sm btn-primary wb-start-submit"
            data-testid="wb-start-submit"
            disabled={!prompt.trim() || busy || submittingRef.current}
            aria-busy={busy || submittingRef.current}
            onClick={submit}
          >
            <Icon name="play" className="icon-xs" />
            {busy ? lt('localWb4.landing.starting') : lt('localWb4.landing.start')}
          </button>
        </div>

        <details className="wb-more-options">
          <summary>{lt('localWb4.landing.more')}</summary>
          <p className="wb-hint">{lt('localWb4.landing.moreHint')}</p>
          {execOff ? (
            <div className="wb-alert is-warn" role="status">
              <span className="wb-landing-error-text">{lt('localWb2.exec.offHint')}</span>
              <span className="wb-landing-error-actions">
                <button type="button" className="btn btn-xs btn-outline" onClick={onOpenConfig}>{lt('localWb4.action.settings')}</button>
                <button type="button" className="btn btn-xs btn-primary" onClick={onEnableExec}>{lt('localWb2.exec.enableStandard')}</button>
              </span>
            </div>
          ) : null}
          <div className="wb-option-fields">
            <label className="wb-field">
              <span>{t('localWb.new.workspace')}</span>
              <span className="wb-pick-row">
                <input value={workspace} readOnly placeholder={t('localWb.new.workspacePlaceholder')} title={workspace || undefined} />
                <button type="button" className="btn btn-xs btn-outline" onClick={onPick} disabled={busy}>{t('localWb.new.pick')}</button>
              </span>
            </label>
            {recentWorkspaces.length > 0 ? (
              <label className="wb-field">
                <span>{tWs('ws.recent.label')}</span>
                <select value="" disabled={busy} aria-label={tWs('ws.recent.label')} onChange={(e) => { if (e.target.value) onUseRecent(e.target.value); }}>
                  <option value="">{tWs('ws.recent.placeholder')}</option>
                  {recentWorkspaces.map((item) => <option key={item} value={item} title={item}>{item.split(/[\\/]/).pop() || item}</option>)}
                </select>
              </label>
            ) : null}
            <label className="wb-field">
              <span>{t('localWb.new.model')}</span>
              {models.length === 0 && !relayReady ? (
                /* 没有任何可用模型：不再渲染一个灰掉的「暂无可用本地模型」下拉，
                   改成一句说明 + 可点的「接入模型」，让新用户知道下一步去哪。 */
                <span className="wb-pick-row">
                  <input readOnly disabled aria-label={lt('localWb4.setup.noModelHint')} value={lt('localWb4.setup.noModelHint')} />
                  <button type="button" className="btn btn-xs btn-primary" data-testid="wb-model-connect" disabled={busy} onClick={onOpenConfig}>{lt('localWb4.setup.connectModel')}</button>
                </span>
              ) : (
                <select
                  value={model}
                  aria-label={t('localWb.new.model')}
                  disabled={busy}
                  onChange={(e) => onModelChange(e.target.value)}
                >
                  {relayReady ? <option value="__relay__">{lt('localWb2.model.relay')}</option> : null}
                  {models.map((item) => <option key={item.id} value={item.id}>{item.label} · {item.model}</option>)}
                </select>
              )}
            </label>
            {relayHint ? <p className="wb-hint is-warn">{relayHint}</p> : null}
          </div>

          {/* 高级表单兼容路径：默认收起，保留 c.create() 的完整字段能力。 */}
          <details className="wb-advanced-form">
            <summary>{lt('localWb4.landing.advanced')}</summary>
            <label className="wb-field">
              <span>{lt('localWb4.landing.advancedGoal')}</span>
              <textarea rows={2} value={advancedGoal} onChange={(e) => onAdvancedGoalChange(e.target.value)} />
            </label>
            <div className="wb-start-actions">
              <button type="button" className="btn btn-xs btn-outline" onClick={onOpenConfig}>{lt('localWb4.action.settings')}</button>
              <button type="button" className="btn btn-xs btn-primary" disabled={!canAdvancedCreate} onClick={onAdvancedCreate}>{lt('localWb4.landing.createAndStart')}</button>
            </div>
          </details>
        </details>
      </div>

      <div className="wb-quick-grid">
        {QUICK_STARTS.map((card) => (
          <button
            key={card.key}
            type="button"
            className="wb-quick-card"
            data-testid={`wb-quick-start-${card.key.replace('localWb4.quick.', '')}`}
            onClick={() => useQuick(card.prompt)}
          >
            <Icon name={card.icon} className="wb-quick-icon" />
            <strong>{lt(card.key)}</strong>
            <span className="wb-quick-arrow" aria-hidden="true">→</span>
          </button>
        ))}
      </div>
    </div>
  );
}

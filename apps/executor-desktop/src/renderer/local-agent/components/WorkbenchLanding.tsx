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
import { t } from './shared';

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

  return (
    <div className="wb-landing" data-testid="first-run-guide">
      <section className="wb-hero" aria-labelledby="wb-hero-title">
        <span className="wb-hero-mark" aria-hidden="true"><Icon name="spark" className="wb-hero-icon" /></span>
        <h1 className="wb-hero-title" id="wb-hero-title">{lt('localWb4.landing.title')}</h1>
        <p className="wb-hero-sub">{lt('localWb4.landing.subtitle')}</p>
      </section>

      {error ? (
        <div className="wb-alert is-error wb-landing-error" role="alert">
          <span>{error}</span>
          <button type="button" className="btn btn-xs btn-outline" onClick={onDismissError}>{t('localWb.action.dismiss')}</button>
        </div>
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
              <span>{lt('localWb2.exec.offHint')}</span>
              <button type="button" className="btn btn-xs btn-outline" onClick={onEnableExec}>{lt('localWb2.exec.enableStandard')}</button>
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
                <span>{t('ws.recent.label')}</span>
                <select value="" disabled={busy} aria-label={t('ws.recent.label')} onChange={(e) => { if (e.target.value) onUseRecent(e.target.value); }}>
                  <option value="">{t('ws.recent.placeholder')}</option>
                  {recentWorkspaces.map((item) => <option key={item} value={item} title={item}>{item.split(/[\\/]/).pop() || item}</option>)}
                </select>
              </label>
            ) : null}
            <label className="wb-field">
              <span>{t('localWb.new.model')}</span>
              <select
                value={model}
                aria-label={t('localWb.new.model')}
                disabled={busy || (models.length === 0 && !relayReady)}
                onChange={(e) => onModelChange(e.target.value)}
              >
                {models.length === 0 && !relayReady ? <option value="">{t('localWb.new.noModel')}</option> : null}
                {relayReady ? <option value="__relay__">{lt('localWb2.model.relay')}</option> : null}
                {models.map((item) => <option key={item.id} value={item.id}>{item.label} · {item.model}</option>)}
              </select>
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

/**
 * WorkbenchLanding 的展示子组件抽取：就绪清单、更多选项、错误/详情告警。
 * 保持 testid 与交互契约不变，仅为把主组件函数体压到体量上限以内。
 */
import React from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  FolderOpen,
} from 'lucide-react';
import { Button, Input, NativeSelect, Textarea, cn } from '../../ui';
import type { LocalProviderView } from '../types';
import { lt, type LtKey } from '../texts';
import { tWs } from '../texts-workspace';
import { tSession } from '../texts-session';
import { t } from './shared';
import type { CreateMissingItem } from './useLocalWorkbenchController';

const MISSING_ACTION_TEXT: Record<CreateMissingItem['action'], LtKey> = {
  'pick-workspace': 'localWb4.setup.pickWorkspace',
  'open-config': 'localWb4.setup.connectModel',
};

/* ── 错误 / 详情告警 ─────────────────────────────────────────────────────── */

export interface LandingAlertsProps {
  error: string | null;
  missingItems: readonly CreateMissingItem[];
  busy: boolean;
  onPick: () => void;
  onOpenConfig: () => void;
  onDismissError: () => void;
  detailError: string | null;
  onRetryDetail?: () => void;
}

export function LandingAlerts({
  error,
  missingItems,
  busy,
  onPick,
  onOpenConfig,
  onDismissError,
  detailError,
  onRetryDetail,
}: LandingAlertsProps): React.JSX.Element {
  return (
    <>
      {error ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-danger/30 bg-danger-soft/40 px-3.5 py-2.5 text-xs text-danger" role="alert">
          <span className="flex-1 min-w-[160px]">{error}</span>
          <div className="flex flex-wrap items-center gap-1.5">
            {missingItems.map((item) => (
              <Button
                key={item.action}
                type="button"
                variant={item.action === 'open-config' ? 'primary' : 'secondary'}
                size="xs"
                data-testid={`wb-missing-${item.action}`}
                disabled={busy}
                onClick={() => (item.action === 'pick-workspace' ? onPick() : onOpenConfig())}
              >
                {lt(MISSING_ACTION_TEXT[item.action])}
              </Button>
            ))}
            <Button type="button" variant="secondary" size="xs" onClick={onDismissError}>
              {t('localWb.action.dismiss')}
            </Button>
          </div>
        </div>
      ) : null}

      {detailError ? (
        <article className="flex items-start justify-between gap-3 rounded-xl border border-warning/35 bg-warning-soft/35 px-3.5 py-2.5 text-xs" role="alert">
          <div className="flex items-start gap-2 min-w-0">
            <AlertTriangle className="size-4 text-warning shrink-0 mt-0.5" />
            <div className="min-w-0 space-y-0.5">
              <strong className="font-semibold text-fg-primary">{lt('localWb4.notice.detail')}</strong>
              <p className="text-fg-secondary break-words">{detailError}</p>
            </div>
          </div>
          {onRetryDetail ? (
            <Button type="button" variant="secondary" size="xs" onClick={onRetryDetail}>
              {t('localWb.action.retry')}
            </Button>
          ) : null}
        </article>
      ) : null}
    </>
  );
}

/* ── 就绪清单 ────────────────────────────────────────────────────────────── */

export interface ReadinessStripProps {
  busy: boolean;
  workspaceDone: boolean;
  modelDone: boolean;
  goalDone: boolean;
  setupDone: boolean;
  workspaceLabel: string;
  modelLabel: string;
  modelTitle: string;
  workspace: string;
  /** 首启缺项汇总（controller.createHint，可选）；缺省时回落到通用待办文案。 */
  hint?: string | null;
  onPick: () => void;
  onOpenConfig: () => void;
  /** 目标项动作：聚焦首屏目标输入框。 */
  onFocusGoal?: () => void;
}

export function ReadinessStrip({
  busy,
  workspaceDone,
  modelDone,
  goalDone,
  setupDone,
  workspaceLabel,
  modelLabel,
  modelTitle,
  workspace,
  hint = null,
  onPick,
  onOpenConfig,
  onFocusGoal,
}: ReadinessStripProps): React.JSX.Element {
  const readinessItemClass = (done: boolean) => cn(
    'inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs transition-colors select-none',
    done
      ? 'text-fg-muted cursor-default'
      : 'bg-warning-soft/50 text-fg-primary hover:bg-warning-soft cursor-pointer',
    'disabled:opacity-80',
  );

  // 三项全就绪：只保留一行「全部就绪」摘要，不再重复列三个检查项。
  if (setupDone) {
    return (
      <section
        className="flex flex-col items-center gap-1.5 pt-1"
        data-testid="wb-readiness"
        data-ready="true"
        aria-label={lt('localWb4.setup.checklistAria')}
      >
        <span className="sr-only" data-testid="wb-readiness-status" role="status">
          {lt('localWb4.setup.checklistDone')}
        </span>
        <span className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs text-fg-muted">
          <CheckCircle2 className="size-3.5 text-success" aria-hidden="true" />
          {lt('localWb4.setup.checklistDone')}
        </span>
      </section>
    );
  }

  // 有缺项：只渲染未就绪的项，附「去处理」入口（模型 / 工作区 / 目标三项）。
  const missing = [
    {
      key: 'model',
      done: modelDone,
      title: modelDone ? modelTitle : undefined,
      name: lt('localWb4.setup.model'),
      label: modelDone ? modelLabel : lt('localWb4.setup.connectModel'),
      onClick: onOpenConfig,
    },
    {
      key: 'workspace',
      done: workspaceDone,
      title: workspace || undefined,
      name: lt('localWb4.setup.workspace'),
      label: workspaceDone ? workspaceLabel : lt('localWb4.setup.pickWorkspace'),
      onClick: onPick,
    },
    {
      key: 'goal',
      done: goalDone,
      title: undefined,
      name: tSession('localWb3.guide.step4'),
      label: '',
      onClick: onFocusGoal,
    },
  ];

  return (
    <section
      className="flex flex-col items-center gap-1.5 pt-1"
      data-testid="wb-readiness"
      data-ready="false"
      aria-label={lt('localWb4.setup.checklistAria')}
    >
      <span className="text-xs font-medium text-fg-muted">{lt('localWb4.setup.checklistLead')}</span>
      <div className="flex flex-wrap items-center justify-center gap-1">
        {missing.filter((item) => !item.done).map((item) => (
          <button
            key={item.key}
            type="button"
            className={readinessItemClass(item.done)}
            data-testid={`wb-check-${item.key}`}
            data-done={item.done ? 'true' : 'false'}
            disabled={busy || item.done}
            title={item.title}
            onClick={item.onClick}
          >
            <span className={cn('size-1.5 shrink-0 rounded-full', item.done ? 'bg-success' : 'bg-warning')} aria-hidden="true" />
            <span className="text-fg-muted">{item.name}</span>
            {item.label ? <span className="max-w-[150px] truncate font-medium text-fg-secondary">{item.label}</span> : null}
            <span className="sr-only">{item.done ? lt('localWb4.setup.itemDone') : lt('localWb4.setup.itemTodo')}</span>
          </button>
        ))}
      </div>
      <span
        className="text-xs text-fg-subtle"
        data-testid="wb-readiness-status"
        role="status"
      >
        {hint || lt('localWb4.setup.checklistTodo')}
      </span>
    </section>
  );
}

/* ── 只读权限提醒（execOff：首屏常显 + 一键启用标准执行）────────────────────── */

export interface ExecOffNoticeProps {
  busy: boolean;
  onOpenConfig: () => void;
  onEnableExec: () => void;
}

export function ExecOffNotice({ busy, onOpenConfig, onEnableExec }: ExecOffNoticeProps): React.JSX.Element {
  return (
    <div
      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warning/35 bg-warning-soft/35 px-3 py-2 text-xs"
      role="status"
      data-testid="wb-exec-off"
    >
      <span className="min-w-0 flex-1 text-fg-primary">{lt('localWb2.exec.offHint')}</span>
      <div className="flex items-center gap-1.5">
        <Button type="button" variant="secondary" size="xs" onClick={onOpenConfig}>
          {lt('localWb4.action.settings')}
        </Button>
        <Button
          type="button"
          variant="primary"
          size="xs"
          data-testid="wb-enable-exec"
          disabled={busy}
          onClick={onEnableExec}
        >
          {lt('localWb2.exec.enableStandard')}
        </Button>
      </div>
    </div>
  );
}

/* ── 更多选项（高级配置折叠区）────────────────────────────────────────────── */

export interface AdvancedOptionsProps {
  execOff: boolean;
  /** 首屏已常显 ExecOffNotice 时置 true，避免折叠区重复同一动作。 */
  hideExecNotice?: boolean;
  onOpenConfig: () => void;
  onEnableExec: () => void;
  workspace: string;
  onPick: () => void;
  recentWorkspaces: string[];
  onUseRecent: (path: string) => void;
  models: LocalProviderView[];
  model: string;
  onModelChange: (value: string) => void;
  relayReady: boolean;
  relayHint: string | null;
  advancedGoal: string;
  onAdvancedGoalChange: (value: string) => void;
  onAdvancedCreate: () => void;
  canAdvancedCreate: boolean;
  busy: boolean;
}

export function AdvancedOptions({
  execOff,
  hideExecNotice = false,
  onOpenConfig,
  onEnableExec,
  workspace,
  onPick,
  recentWorkspaces,
  onUseRecent,
  models,
  model,
  onModelChange,
  relayReady,
  relayHint,
  advancedGoal,
  onAdvancedGoalChange,
  onAdvancedCreate,
  canAdvancedCreate,
  busy,
}: AdvancedOptionsProps): React.JSX.Element {
  return (
    <div className="mt-2.5 space-y-3 text-xs">
      <p className="text-xs text-fg-muted">{lt('localWb4.landing.moreHint')}</p>

      {execOff && !hideExecNotice ? (
        <ExecOffNotice busy={busy} onOpenConfig={onOpenConfig} onEnableExec={onEnableExec} />
      ) : null}

      <div className="grid gap-3 sm:grid-cols-2">
        <label className="flex flex-col gap-1">
          <span className="text-xs font-medium text-fg-secondary">{t('localWb.new.workspace')}</span>
          <div className="flex items-center gap-1.5">
            <Input
              inputSize="sm"
              value={workspace}
              readOnly
              placeholder={t('localWb.new.workspacePlaceholder')}
              title={workspace || undefined}
            />
            <Button type="button" variant="secondary" size="sm" onClick={onPick} disabled={busy}>
              <FolderOpen className="size-3.5" />
              {t('localWb.new.pick')}
            </Button>
          </div>
        </label>

        {recentWorkspaces.length > 0 ? (
          <label className="flex flex-col gap-1">
            <span className="text-xs font-medium text-fg-secondary">{tWs('ws.recent.label')}</span>
            <NativeSelect
              selectSize="sm"
              value=""
              disabled={busy}
              aria-label={tWs('ws.recent.label')}
              onChange={(e) => { if (e.target.value) onUseRecent(e.target.value); }}
            >
              <option value="">{tWs('ws.recent.placeholder')}</option>
              {recentWorkspaces.map((item) => (
                <option key={item} value={item} title={item}>{item.split(/[\\/]/).pop() || item}</option>
              ))}
            </NativeSelect>
          </label>
        ) : null}

        <label className="flex flex-col gap-1 sm:col-span-2">
          <span className="text-xs font-medium text-fg-secondary">{t('localWb.new.model')}</span>
          {models.length === 0 && !relayReady ? (
            <div className="flex items-center gap-1.5">
              <Input
                inputSize="sm"
                readOnly
                disabled
                aria-label={lt('localWb4.setup.noModelHint')}
                value={lt('localWb4.setup.noModelHint')}
              />
              <Button
                type="button"
                variant="primary"
                size="sm"
                data-testid="wb-model-connect"
                disabled={busy}
                onClick={onOpenConfig}
              >
                {lt('localWb4.setup.connectModel')}
              </Button>
            </div>
          ) : (
            <NativeSelect
              selectSize="sm"
              value={model}
              aria-label={t('localWb.new.model')}
              disabled={busy}
              onChange={(e) => onModelChange(e.target.value)}
            >
              {relayReady ? <option value="__relay__">{lt('localWb2.model.relay')}</option> : null}
              {models.map((item) => (
                <option key={item.id} value={item.id}>{item.label} · {item.model}</option>
              ))}
            </NativeSelect>
          )}
        </label>
      </div>

      {relayHint ? <p className="text-xs text-warning">{relayHint}</p> : null}

      <details className="group/adv rounded-lg border border-border-subtle bg-subtle/40 px-3 py-2">
        <summary className="cursor-pointer text-xs font-medium text-fg-muted hover:text-fg-primary select-none">
          {lt('localWb4.landing.advanced')}
        </summary>
        <div className="mt-2 space-y-2">
          <label className="flex flex-col gap-1">
            <span className="text-xs font-medium text-fg-secondary">{lt('localWb4.landing.advancedGoal')}</span>
            <Textarea
              rows={2}
              className="min-h-[56px]"
              value={advancedGoal}
              onChange={(e) => onAdvancedGoalChange(e.target.value)}
            />
          </label>
          <div className="flex items-center justify-end gap-1.5">
            <Button type="button" variant="secondary" size="xs" onClick={onOpenConfig}>
              {lt('localWb4.action.settings')}
            </Button>
            <Button type="button" variant="primary" size="xs" disabled={!canAdvancedCreate} onClick={onAdvancedCreate}>
              {lt('localWb4.landing.createAndStart')}
            </Button>
          </div>
        </div>
      </details>
    </div>
  );
}

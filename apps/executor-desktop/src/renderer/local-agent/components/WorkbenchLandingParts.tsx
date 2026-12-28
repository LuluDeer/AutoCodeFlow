/** WorkbenchLanding 的就绪清单、权限提醒与错误/详情告警。 */
import React from 'react';
import {
  AlertTriangle,
  CheckCircle2,
} from 'lucide-react';
import { Button } from '../../ui';
import { lt, type LtKey } from '../texts';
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
        <div className="mx-auto mb-3 flex w-full max-w-4xl shrink-0 flex-wrap items-center justify-between gap-2 rounded-lg bg-danger-soft/60 px-3.5 py-2.5 text-ui-sm text-danger" role="alert">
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
        <article className="mx-auto mb-3 flex w-full max-w-4xl shrink-0 items-start justify-between gap-3 rounded-lg bg-warning-soft/60 px-3.5 py-2.5 text-ui-sm" role="alert">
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
  execOff: boolean;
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
  execOff,
  workspace,
  hint = null,
  onPick,
  onOpenConfig,
  onFocusGoal,
}: ReadinessStripProps): React.JSX.Element {
  // 三项全就绪：只保留一行「全部就绪」摘要，不再重复列三个检查项。
  if (setupDone) {
    return (
      <section
        className="flex min-h-[28px] items-center justify-center"
        data-testid="wb-readiness"
        data-ready="true"
        aria-label={lt('localWb4.setup.checklistAria')}
      >
        {/* 保留单行高度，输入第一个字时不挪动编辑区；只读时让可见的权限提示优先。 */}
        <span data-testid="wb-readiness-status" role="status" className={execOff ? 'sr-only' : 'inline-flex items-center gap-1.5 text-ui-sm text-fg-muted'}>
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
      label: lt('localWb4.setup.connectModel'),
      onClick: onOpenConfig,
    },
    {
      key: 'workspace',
      done: workspaceDone,
      title: workspace || undefined,
      label: lt('localWb4.setup.pickWorkspace'),
      onClick: onPick,
    },
    {
      key: 'goal',
      done: goalDone,
      label: tSession('localWb3.guide.step4'),
      onClick: onFocusGoal,
    },
  ];

  return (
    <section
      className="flex min-h-[28px] flex-wrap items-center justify-center gap-x-2 gap-y-1 text-ui-sm"
      data-testid="wb-readiness"
      data-ready="false"
      aria-label={lt('localWb4.setup.checklistAria')}
    >
      <span className="text-fg-subtle">{lt('localWb4.setup.checklistLead')}</span>
      <div className="flex flex-wrap items-center justify-center gap-1">
        {missing.filter((item) => !item.done).map((item) => (
          <button
            key={item.key}
            type="button"
            className="inline-flex min-h-[28px] cursor-pointer items-center gap-1.5 rounded-md px-1.5 font-medium text-fg-secondary underline decoration-border-strong underline-offset-4 transition-colors hover:bg-menu-hover hover:text-fg-primary disabled:cursor-not-allowed disabled:opacity-60"
            data-testid={`wb-check-${item.key}`}
            data-done="false"
            disabled={busy}
            title={item.title}
            onClick={item.onClick}
          >
            {item.key !== 'goal' ? <span className="size-1.5 shrink-0 rounded-full bg-warning" aria-hidden="true" /> : null}
            {item.label}
            <span className="sr-only">{lt('localWb4.setup.itemTodo')}</span>
          </button>
        ))}
      </div>
      <span
        className="sr-only"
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
      className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg bg-warning-soft/50 px-3 py-2.5 text-ui-sm"
      role="status"
      data-testid="wb-exec-off"
    >
      <div className="flex min-w-0 flex-1 basis-80 items-start gap-2 text-fg-secondary">
        <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden="true" />
        <p className="text-balance">{lt('localWb2.exec.offHint')}</p>
      </div>
      <div className="ml-auto flex flex-wrap items-center gap-1.5">
        <Button type="button" variant="ghost" size="xs" onClick={onOpenConfig}>
          {lt('localWb4.action.settings')}
        </Button>
        <Button
          type="button"
          variant="secondary"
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

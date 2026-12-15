/**
 * run 级动作条（pause / resume / cancel）：三个按钮**始终渲染**，可用性由
 * run.state 门控（矩阵见 ../intervention 的 runActionsForState），每个动作先二次
 * 确认并写清副作用，确认后**只发一次真实请求**。
 *
 * 与节点级干预（InterventionActions）刻意分开：
 *  · 门控读 run.state 而不是 node_run.state——run 级 pause 会把该 run **全部**在途
 *    节点置 blocked 并释放租约，从单节点视角看等于误伤兄弟节点，所以它只出现在
 *    run 级动作条里，节点抽屉仍走节点级端点；
 *  · 不可用的动作仍然渲染但置灰（title 说明「为什么现在不能点」），不让按钮凭空
 *    消失，用户不必猜「是不是坏了」。
 *
 * 三条硬约束：
 *  · 不做乐观成功：成功 = 服务端 2xx，随后由页面重拉 run 详情 + 节点实例 + trace；
 *  · 失败保留旧数据：组件不写任何本地读模型副本，只把文案交回页面错误条
 *    （errorCode → 生成词条；en 下不直出服务端中文 message）；
 *  · 重复提交防护：在途时 busy=true，三个按钮与确认同时禁用，幂等键在同一次确认内
 *    复用（服务端据此回原干预行而不是第二行副作用）。
 */
import { useId, useState } from 'react';
import type { TFunction } from 'i18next';
import { getOrchestrationApi, httpStatus, resolveErrorText, useT } from '../view';
import {
  buildInterventionPayload,
  isRunActionAllowed,
  newIdempotencyKey,
  RUN_ACTION_ORDER,
} from '../intervention';
import type { InterventionPayload, RunAction } from '../intervention';
import { ModalDialog } from './Ui';
import './run-actions.css';

type OrchApi = Awaited<ReturnType<typeof getOrchestrationApi>>;

interface RunActionsProps {
  runId: string;
  /** 当前 run 状态（GET /orchestration-runs/:id 的 state），门控的唯一判据。 */
  state: string;
  /** 成功后的读模型重拉（run 详情 + 节点实例 + trace）；由页面提供。 */
  onRefetch: () => void;
  /** 失败时把文案交给页面错误条；旧数据保持不变。 */
  onError: (message: string) => void;
}

/** 可见文案（WCAG 2.5.3：可访问名必须含可见文案，见下面的 aria.* 词条）。 */
function actionLabel(action: RunAction, t: TFunction): string {
  switch (action) {
    case 'pause':
      return t('orch.runAction.action.pause');
    case 'resume':
      return t('orch.runAction.action.resume');
    case 'cancel':
      return t('orch.runAction.action.cancel');
  }
}

/** 可访问名：动作 + 作用对象，读屏里不会只剩一个裸动词。 */
function actionAria(action: RunAction, t: TFunction): string {
  switch (action) {
    case 'pause':
      return t('orch.runAction.aria.pause');
    case 'resume':
      return t('orch.runAction.aria.resume');
    case 'cancel':
      return t('orch.runAction.aria.cancel');
  }
}

/** 二次确认里写清副作用：用户按「会付出什么代价」而不是按动词决策。 */
function actionEffect(action: RunAction, t: TFunction): string {
  switch (action) {
    case 'pause':
      return t('orch.runAction.effect.pause');
    case 'resume':
      return t('orch.runAction.effect.resume');
    case 'cancel':
      return t('orch.runAction.effect.cancel');
  }
}

/** 三个 run 级端点签名一致（runId + InterventionPayload），按动作分派即可。 */
function callRunAction(
  api: OrchApi,
  action: RunAction,
  runId: string,
  payload: InterventionPayload,
): Promise<unknown> {
  switch (action) {
    case 'pause':
      return api.pauseRun(runId, payload);
    case 'resume':
      return api.resumeRun(runId, payload);
    case 'cancel':
      return api.cancelRun(runId, payload);
  }
}

export default function RunActions({ runId, state, onRefetch, onError }: RunActionsProps) {
  const t = useT();
  const [pending, setPending] = useState<RunAction | null>(null);
  const [reason, setReason] = useState('');
  const [idemKey, setIdemKey] = useState('');
  const [busy, setBusy] = useState(false);
  /** label htmlFor 用实例 id：同一页面若挂两份动作条，重复 id 会让读屏串台。 */
  const reasonId = useId();

  const open = (action: RunAction) => {
    setPending(action);
    setReason('');
    // 幂等键按「一次确认」生成：同一次确认内重复点击复用同键。
    setIdemKey(newIdempotencyKey());
  };

  const close = () => {
    setPending(null);
    setReason('');
    setIdemKey('');
  };

  const submit = async () => {
    if (pending === null || busy) return;
    const payload = buildInterventionPayload({ reason, idempotencyKey: idemKey });
    setBusy(true);
    try {
      const api = await getOrchestrationApi();
      await callRunAction(api, pending, runId, payload);
      setBusy(false);
      // 成功先关框再重拉：读模型只由服务端 2xx 之后的 GET 决定。
      close();
      onRefetch();
    } catch (err: unknown) {
      setBusy(false);
      close();
      const status = httpStatus(err);
      const statusMessage =
        status === 403
          ? t('orch.runAction.error.forbidden')
          : status === 409
            ? t('orch.runAction.error.conflict')
            : status === 404
              ? t('orch.runAction.error.notFound')
              : undefined;
      onError(
        resolveErrorText(err, { statusMessage, fallback: t('orch.runAction.error.fallback') }),
      );
    }
  };

  const canSubmit = pending !== null && reason.trim().length > 0 && !busy;
  const disabledHint = t('orch.runAction.disabled');

  return (
    <div
      className="acf-orch-run-actions"
      role="group"
      aria-label={t('orch.runAction.title')}
      data-testid="orch-run-actions"
      data-run-state={state}
    >
      {RUN_ACTION_ORDER.map((action) => {
        const allowed = isRunActionAllowed(state, action);
        return (
          <button
            key={action}
            type="button"
            className={action === 'cancel' ? 'acf-btn' : 'acf-btn acf-btn--primary'}
            data-testid={`orch-run-act-${action}`}
            aria-label={actionAria(action, t)}
            title={allowed ? undefined : disabledHint}
            disabled={!allowed || busy}
            onClick={() => open(action)}
          >
            {actionLabel(action, t)}
          </button>
        );
      })}

      <ModalDialog
        open={pending !== null}
        title={t('orch.runAction.dialog.title')}
        onClose={close}
        onConfirm={() => void submit()}
        confirmLabel={t('orch.intervention.confirm')}
        cancelLabel={t('orch.intervention.cancel')}
        closeLabel={t('orch.dialog.close')}
        busy={!canSubmit}
        testId="orch-run-action-dialog"
      >
        {pending !== null ? (
          <>
            <p className="acf-orch-field__hint" data-testid="orch-run-action-effect">
              {actionEffect(pending, t)}
            </p>
            <div className="acf-orch-field">
              <label htmlFor={reasonId}>{t('orch.intervention.reason.label')}</label>
              <textarea
                id={reasonId}
                className="acf-orch-textarea"
                data-testid="orch-run-action-reason"
                rows={3}
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                placeholder={t('orch.intervention.reason.placeholder')}
              />
              {reason.trim().length === 0 ? (
                <span
                  className="acf-orch-field__hint"
                  data-testid="orch-run-action-reason-required"
                >
                  {t('orch.intervention.reason.required')}
                </span>
              ) : null}
            </div>
          </>
        ) : null}
      </ModalDialog>
    </div>
  );
}

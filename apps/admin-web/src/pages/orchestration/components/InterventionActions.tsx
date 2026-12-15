/**
 * P4-C 干预动作面板：可用动作只由 node_run.state 决定（矩阵见 ../intervention），
 * 每个动作先二次确认并写明副作用，确认后**只发一次真实请求**。
 *
 * 三条硬约束（对应任务书的验收口径）：
 *  · 不做乐观成功：成功 = 服务端 2xx，之后由页面重拉图/节点/run/trace；
 *  · 失败保留旧数据：组件不写任何本地读模型副本，只把错误交回页面顶部错误条，
 *    403/409 原样上抛（不吞、不降级成成功提示）；
 *  · 重复提交防护：在途时 busy=true，确认与动作按钮同时禁用，幂等键复用，
 *    服务端据此返回原干预行而不是第二行副作用。
 */
import { useState } from 'react';
import type { TFunction } from 'i18next';
import type { NodeRun } from '../api';
import { getOrchestrationApi, httpStatus, resolveErrorText, useT } from '../view';
import {
  actionsForState,
  buildInterventionPayload,
  isEscalationDisposition,
  isReassign,
  newIdempotencyKey,
} from '../intervention';
import type { InterventionAction } from '../intervention';
import { ModalDialog } from './Ui';

interface InterventionActionsProps {
  run: NodeRun;
  /** 成功后的读模型重拉（图 + run + trace）；由页面提供。 */
  onRefetch: () => void;
  /** 失败时把文案交给页面顶部错误条；旧数据保持不变。 */
  onError: (message: string) => void;
}

/** 可见文案与无障碍名成对：aria 说清作用对象，避免「重试」被读屏读成裸动词。 */
function actionText(action: InterventionAction, t: TFunction): { label: string; aria: string } {
  switch (action) {
    case 'pause':
      return { label: t('orch.intervention.action.pause'), aria: t('orch.intervention.aria.pause') };
    case 'resume':
      return { label: t('orch.intervention.action.resume'), aria: t('orch.intervention.aria.resume') };
    case 'retry':
      return { label: t('orch.intervention.action.retry'), aria: t('orch.intervention.aria.retry') };
    case 'reassign':
      return { label: t('orch.intervention.action.reassign'), aria: t('orch.intervention.aria.reassign') };
    case 'takeover':
      return { label: t('orch.intervention.action.takeover'), aria: t('orch.intervention.aria.takeover') };
    case 'cancel':
      return { label: t('orch.intervention.action.cancel'), aria: t('orch.intervention.aria.cancel') };
  }
}

/** 二次确认里逐条写清副作用，用户按「会付出什么代价」而不是按动词决策。 */
function effectText(action: InterventionAction, t: TFunction): string {
  switch (action) {
    case 'pause':
      return t('orch.intervention.effect.pause');
    case 'resume':
      return t('orch.intervention.effect.resume');
    case 'retry':
      return t('orch.intervention.effect.retry');
    case 'reassign':
      return t('orch.intervention.effect.reassign');
    case 'takeover':
      return t('orch.intervention.effect.takeover');
    case 'cancel':
      return t('orch.intervention.effect.cancel');
  }
}

/**
 * 升级处置的副作用文案：与普通动作分开写，因为同一句「取消」对 running 与
 * escalated 节点要说清不同的事（后者要交代「已违约多久、旧 holder 的租约会被
 * 强制收回」）。刻意用**字面量** `t('...')` 而不是拼 key：仓库的 i18n 缺键守卫
 * 对 `t(变量)` 会要求在基线里逐文件登记动态键，拼串没有收益、只有维护成本。
 */
function escalationEffectText(action: InterventionAction, t: TFunction): string {
  switch (action) {
    case 'takeover':
      return t('orch.escalation.effect.takeover');
    case 'cancel':
      return t('orch.escalation.effect.cancel');
    case 'resume':
      return t('orch.escalation.effect.resume');
    default:
      return t('orch.intervention.readonly');
  }
}

export default function InterventionActions({ run, onRefetch, onError }: InterventionActionsProps) {
  const t = useT();
  const actions = actionsForState(run.state);
  const [pending, setPending] = useState<InterventionAction | null>(null);
  const [reason, setReason] = useState('');
  const [token, setToken] = useState('');
  const [target, setTarget] = useState('');
  const [idemKey, setIdemKey] = useState('');
  const [busy, setBusy] = useState(false);

  if (actions.length === 0) {
    return (
      <p className="acf-orch-intervention__readonly" data-testid="orch-intervention-readonly">
        {t('orch.intervention.readonly')}
      </p>
    );
  }

  const open = (action: InterventionAction) => {
    setPending(action);
    setReason('');
    setToken('');
    setTarget('');
    setIdemKey(newIdempotencyKey());
  };

  const close = () => {
    setPending(null);
    setReason('');
    setToken('');
    setTarget('');
    setIdemKey('');
  };

  const submit = async () => {
    if (pending === null || busy) return;
    const payload = buildInterventionPayload({
      reason,
      idempotencyKey: idemKey,
      expectedFencingToken: token,
      toEmployeeId: target,
    });
    setBusy(true);
    try {
      const api = await getOrchestrationApi();
      // R14：pause 也走节点级端点，精确只暂停抽屉里这个节点（run 级 pause
      // 会把整 run 在途节点全部置 blocked，从单节点抽屉点它会误伤兄弟节点）。
      // P4-E：escalated 节点走**升级处置**端点（租约口径不同，见 ../intervention）。
      if (isEscalationDisposition(run.state, pending)) {
        await api.disposeEscalation(run.id, pending, payload);
      } else {
        await api.nodeAction(run.id, pending, payload);
      }
      setBusy(false);
      close();
      onRefetch();
    } catch (err: unknown) {
      setBusy(false);
      close();
      const status = httpStatus(err);
      const statusMessage =
        status === 403
          ? t('orch.intervention.error.forbidden')
          : status === 409
            ? t('orch.intervention.error.conflict')
            : undefined;
      onError(
        resolveErrorText(err, {
          statusMessage,
          fallback: t('orch.intervention.error.fallback'),
        }),
      );
    }
  };

  const escalation = pending !== null && isEscalationDisposition(run.state, pending);
  const needsTarget = pending !== null && isReassign(pending);
  // 升级处置**不要求**旧 holder 的 token（那是升级场景里没人能知道的东西）；
  // 服务端只在调用方主动填了 token 时才强校验，所以这里对 escalated 隐藏该输入。
  const needsToken = pending !== null && pending !== 'pause' && !escalation;
  const canSubmit =
    pending !== null &&
    reason.trim().length > 0 &&
    (!needsTarget || target.trim().length > 0) &&
    !busy;

  return (
    <div
      className="acf-orch-intervention"
      role="group"
      aria-label={t('orch.intervention.title')}
      data-testid="orch-intervention-actions"
    >
      {actions.map((action) => {
        const text = actionText(action, t);
        return (
          <button
            key={action}
            type="button"
            className={action === 'takeover' ? 'acf-btn acf-btn--primary' : 'acf-btn'}
            data-testid={`orch-act-${action}`}
            aria-label={text.aria}
            disabled={busy}
            onClick={() => open(action)}
          >
            {text.label}
          </button>
        );
      })}

      <ModalDialog
        open={pending !== null}
        title={t('orch.intervention.dialog.title')}
        onClose={close}
        onConfirm={() => void submit()}
        confirmLabel={t('orch.intervention.confirm')}
        cancelLabel={t('orch.intervention.cancel')}
        closeLabel={t('orch.dialog.close')}
        busy={!canSubmit}
        testId="orch-intervention-dialog"
      >
        {pending !== null ? (
          <>
            <p className="acf-orch-field__hint" data-testid="orch-intervention-effect">
              {escalation ? escalationEffectText(pending, t) : effectText(pending, t)}
            </p>
            <div className="acf-orch-field">
              <label htmlFor="orch-intervention-reason">{t('orch.intervention.reason.label')}</label>
              <textarea
                id="orch-intervention-reason"
                className="acf-orch-textarea"
                data-testid="orch-intervention-reason"
                rows={3}
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                placeholder={t('orch.intervention.reason.placeholder')}
              />
              {reason.trim().length === 0 ? (
                <span className="acf-orch-field__hint" data-testid="orch-intervention-reason-required">
                  {t('orch.intervention.reason.required')}
                </span>
              ) : null}
            </div>
            {needsToken ? (
              <div className="acf-orch-field">
                <label htmlFor="orch-intervention-token">{t('orch.intervention.token.label')}</label>
                <input
                  id="orch-intervention-token"
                  className="acf-input"
                  data-testid="orch-intervention-token"
                  value={token}
                  onChange={(event) => setToken(event.target.value)}
                />
                <span className="acf-orch-field__hint">{t('orch.intervention.token.hint')}</span>
              </div>
            ) : null}
            {needsTarget ? (
              <div className="acf-orch-field">
                <label htmlFor="orch-intervention-target">{t('orch.intervention.target.label')}</label>
                <input
                  id="orch-intervention-target"
                  className="acf-input"
                  data-testid="orch-intervention-target"
                  value={target}
                  onChange={(event) => setTarget(event.target.value)}
                />
                <span className="acf-orch-field__hint">{t('orch.intervention.target.hint')}</span>
                {target.trim().length === 0 ? (
                  <span className="acf-orch-field__hint" data-testid="orch-intervention-target-required">
                    {t('orch.intervention.target.required')}
                  </span>
                ) : null}
              </div>
            ) : null}
          </>
        ) : null}
      </ModalDialog>
    </div>
  );
}

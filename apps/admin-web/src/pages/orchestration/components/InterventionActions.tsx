/**
 * P4-C 干预动作面板：可用动作只由 node_run.state 决定（矩阵见 ../intervention），
 * 每个动作先二次确认并写明副作用，确认后**只发一次真实请求**。
 *
 * 三条硬约束（对应任务书的验收口径）：
 *  · 不做乐观成功：成功 = 服务端 2xx，之后由页面重拉图/节点/run/trace；
 *  · 失败保留旧数据：冲突和临时失败在确认框内提示，明确拒绝交回页面错误条；
 *  · 重复提交防护：同步锁拦住同一拍的重复确认，重试沿用本次确认的幂等键。
 */
import { useLayoutEffect, useRef, useState } from 'react';
import type { TFunction } from 'i18next';
import type { NodeRun } from '../api';
import { getOrchestrationApi, httpStatus, resolveErrorText, useT } from '../view';
import {
  actionsForState,
  buildNodeInterventionPayload,
  ESCALATION_ACTIONS,
  ESCALATION_STATE,
  isReassign,
  keepInterventionOpen,
  newIdempotencyKey,
} from '../intervention';
import type { InterventionAction } from '../intervention';
import { ModalDialog } from './Ui';

interface InterventionActionsProps {
  run: NodeRun;
  /** 抽屉按所属运行收窄动作，独立入口默认按节点状态计算。 */
  actions?: readonly InterventionAction[];
  /** 成功后的读模型重拉（图 + run + trace）；由页面提供。 */
  onRefetch: () => void;
  /** 明确拒绝时把文案交给页面顶部错误条；旧数据保持不变。 */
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

function interventionErrorText(err: unknown, t: TFunction): string {
  const status = httpStatus(err);
  const statusMessage =
    status === 403
      ? t('orch.intervention.error.forbidden')
      : status === 409
        ? t('orch.intervention.error.conflict')
        : status === undefined || status === 0
          ? t('http.error.network')
          : undefined;
  return resolveErrorText(err, { statusMessage, fallback: t('orch.intervention.error.fallback') });
}

export default function InterventionActions(props: InterventionActionsProps) {
  // 重拉后尝试序号、节点状态或所属运行允许的动作改变，旧确认框随之失效。
  const { runId, id, attempt, state } = props.run;
  const key = `${runId}:${id}:${attempt}:${state}:${props.actions?.join(',')}`;
  return <InterventionPanel key={key} {...props} />;
}

function InterventionPanel({ run, actions = actionsForState(run.state), onRefetch, onError }: InterventionActionsProps) {
  const t = useT();
  const [pending, setPending] = useState<InterventionAction | null>(null);
  const [reason, setReason] = useState('');
  const [token, setToken] = useState('');
  const [target, setTarget] = useState('');
  const [idemKey, setIdemKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<{ error: unknown } | null>(null);
  const inFlight = useRef(false);
  const errorRef = useRef<HTMLDivElement>(null);
  const reasonRef = useRef<HTMLTextAreaElement>(null);

  // 离开当前实例后，旧请求不能再提交、刷新新页面或把错误报给新实例。
  useLayoutEffect(() => () => { inFlight.current = false; }, []);
  useLayoutEffect(() => {
    // 禁用已聚焦的确认按钮可能让焦点落到 BODY，先移到只读的理由栏。
    if (busy) reasonRef.current?.focus();
    else if (failure) errorRef.current?.focus();
  }, [busy, failure]);

  if (actions.length === 0 || !run.runId?.trim()) {
    return (
      <p className="acf-orch-intervention__readonly" data-testid="orch-intervention-readonly">
        {t('orch.intervention.readonly')}
      </p>
    );
  }

  const open = (action: InterventionAction) => {
    if (pending !== null || inFlight.current) return;
    setPending(action);
    setIdemKey(newIdempotencyKey());
  };

  const close = () => {
    if (inFlight.current) return;
    setPending(null);
    setReason('');
    setToken('');
    setTarget('');
    setIdemKey('');
    setFailure(null);
  };

  const escalation = run.state === ESCALATION_STATE
    ? ESCALATION_ACTIONS.find((action) => action === pending)
    : undefined;
  const needsTarget = pending !== null && isReassign(pending);
  // 升级时值班人拿不到旧 holder 的 token，不要求填写，也不发送该字段。
  const needsToken = pending !== null && pending !== 'pause' && !escalation;
  const canSubmit =
    pending !== null &&
    reason.trim().length > 0 &&
    (!needsTarget || target.trim().length > 0) &&
    !busy;

  const submit = async () => {
    if (pending === null || !canSubmit || inFlight.current) return;
    const payload = buildNodeInterventionPayload(run.runId, {
      reason,
      idempotencyKey: idemKey,
      expectedFencingToken: needsToken ? token : undefined,
      toEmployeeId: needsTarget ? target : undefined,
    });
    inFlight.current = true;
    setBusy(true);
    setFailure(null);
    let rejected: { error: unknown } | null = null;
    try {
      const api = await getOrchestrationApi();
      if (!inFlight.current) return;
      // R14：pause 也走节点级端点，精确只暂停抽屉里这个节点（run 级 pause
      // 会把整 run 在途节点全部置 blocked，从单节点抽屉点它会误伤兄弟节点）。
      // P4-E：escalated 节点走**升级处置**端点（租约口径不同，见 ../intervention）。
      if (escalation) {
        await api.disposeEscalation(run.id, escalation, payload);
      } else {
        await api.nodeAction(run.id, pending, payload);
      }
    } catch (error: unknown) {
      rejected = { error };
    }
    if (!inFlight.current) return;
    inFlight.current = false;
    setBusy(false);
    if (rejected && keepInterventionOpen(httpStatus(rejected.error))) {
      // 不触发页面 onError：顶部错误条会抢走模态框焦点。保留原错以便切语言时重译。
      setFailure(rejected);
      return;
    }
    close();
    if (rejected) onError(interventionErrorText(rejected.error, t));
    else onRefetch();
  };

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
            {failure ? (
              <div
                ref={errorRef}
                role="alert"
                tabIndex={-1}
                className="acf-orch-field__error"
                data-testid="orch-intervention-error"
              >
                {interventionErrorText(failure.error, t)}
              </div>
            ) : null}
            <p className="acf-orch-field__hint" data-testid="orch-intervention-effect">
              {escalation ? escalationEffectText(pending, t) : effectText(pending, t)}
            </p>
            <div className="acf-orch-field">
              <label htmlFor="orch-intervention-reason">{t('orch.intervention.reason.label')}</label>
              <textarea
                ref={reasonRef}
                id="orch-intervention-reason"
                className="acf-orch-textarea"
                data-testid="orch-intervention-reason"
                rows={3}
                readOnly={busy}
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
                  readOnly={busy}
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
                  readOnly={busy}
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

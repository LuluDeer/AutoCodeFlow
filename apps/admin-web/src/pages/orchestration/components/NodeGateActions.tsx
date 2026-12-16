/**
 * P4-D · 闸门节点的人工操作面板（`human_approval` 批准 / 拒绝，`wait_event` 上报事件）。
 *
 * 出现条件只有一条：节点是闸门类型且实例仍在等（`state === 'running'`），判据在
 * ../gates —— 传输层建单 / 登记事件键之后**刻意不改节点状态**，所以「在等」就是
 * running；blocked / escalated 各有自己的收口入口，不在这里重复开一条必然 409 的路。
 *
 * 四条硬约束（与 InterventionActions 同口径）：
 *  · 不做乐观更新：成功 = 服务端 2xx，之后由页面重拉图 / run / trace；
 *  · 失败不吞：403 / 404 / 409 原样回到页面顶部错误条；409（状态已变 / 事件键不符 /
 *    旧 attempt）额外**立即重拉**并把「已刷新」写进提示，避免界面停在一个已过期的事实上；
 *  · 角色前置：审批按 ADMIN+USER、红档只给 ADMIN，事件上报只给 ADMIN —— 按角色禁用
 *    按钮并写明原因，但这不是授权（服务端 403 仍是唯一裁判）；
 *  · 重复提交防护：在途 busy=true 时确认按钮禁用，服务端对同向处置幂等。
 */
import { useRef, useState } from 'react';
import type { TFunction } from 'i18next';
import type { GraphNode, NodeRun } from '../api';
import { getOrchestrationApi, httpStatus, resolveErrorText, useT } from '../view';
import {
  buildApprovalPayload,
  buildEventPayload,
  canDecideApproval,
  canDeliverEvent,
  gateKindFor,
  isRedGradeConfig,
  registeredEventKeyOf,
  type GateFieldErrors,
} from '../gates';
import { useAuthStore } from '../../../store/auth';
import { ModalDialog } from './Ui';

interface NodeGateActionsProps {
  /** 图上的节点定义：判据只读 nodeType，配置用来判红档与预填登记事件键。 */
  node: GraphNode;
  run: NodeRun;
  /** 处置成功后的读模型重拉（图 + run + trace）；由页面提供。 */
  onRefetch: () => void;
  /** 失败时把文案交给页面顶部错误条；旧数据保持不变。 */
  onError: (message: string) => void;
}

type GateMode = 'allow' | 'deny' | 'event';

function dialogLabels(mode: GateMode | null, t: TFunction) {
  switch (mode) {
    case 'allow':
      return { title: t('orch.gate.dialog.approval.title'), effect: t('orch.gate.effect.allow') };
    case 'deny':
      return { title: t('orch.gate.dialog.approval.title'), effect: t('orch.gate.effect.deny') };
    case 'event':
      return { title: t('orch.gate.dialog.event.title'), effect: t('orch.gate.effect.event') };
    default:
      return { title: t('orch.gate.dialog.approval.title'), effect: t('orch.gate.effect.allow') };
  }
}

export default function NodeGateActions({ node, run, onRefetch, onError }: NodeGateActionsProps) {
  const t = useT();
  /** 角色来自 /auth/profile（缺失按非 ADMIN）。只用于可用性，不做授权。 */
  const role = useAuthStore((state) => state.user?.role);
  const [mode, setMode] = useState<GateMode | null>(null);
  const [rationale, setRationale] = useState('');
  const [eventKey, setEventKey] = useState('');
  const [payloadText, setPayloadText] = useState('');
  const [fieldErrors, setFieldErrors] = useState<GateFieldErrors>({});
  const [busy, setBusy] = useState(false);
  /** 现场校验失败时把焦点落到提示上，读屏用户不会停在已消隐的输入里。 */
  const errorRef = useRef<HTMLParagraphElement | null>(null);

  const kind = gateKindFor(node.nodeType, run.state);
  if (kind === null) return null;

  const redGrade = kind === 'approval' && isRedGradeConfig(node.config);
  const allowed =
    kind === 'approval' ? canDecideApproval(role, redGrade) : canDeliverEvent(role);
  const hint =
    kind === 'approval'
      ? allowed
        ? t('orch.gate.hint.approval')
        : redGrade
          ? t('orch.gate.redGrade.adminOnly')
          : t('orch.gate.noPermission')
      : allowed
        ? t('orch.gate.hint.event')
        : t('orch.gate.adminOnly');

  const open = (next: GateMode) => {
    setMode(next);
    setRationale('');
    setFieldErrors({});
    setEventKey(next === 'event' ? registeredEventKeyOf(node.config) : '');
    setPayloadText('');
  };

  const close = () => {
    setMode(null);
    setRationale('');
    setEventKey('');
    setPayloadText('');
    setFieldErrors({});
  };

  type GateApi = Awaited<ReturnType<typeof getOrchestrationApi>>;

  const send = async (call: (api: GateApi) => Promise<unknown>) => {
    setFieldErrors({});
    setBusy(true);
    try {
      await call(await getOrchestrationApi());
      setBusy(false);
      close();
      onRefetch();
    } catch (err: unknown) {
      setBusy(false);
      close();
      const status = httpStatus(err);
      const statusMessage =
        status === 403
          ? t('orch.gate.error.forbidden')
          : status === 409
            ? t('orch.gate.error.conflict')
            : status === 404
              ? t('orch.gate.error.notFound')
              : undefined;
      const text = resolveErrorText(err, {
        statusMessage,
        fallback: t('orch.gate.error.fallback'),
        // 409 走 status 文案：`ORCH_NODE_NOT_RUNNABLE` 是复用大类码，它的词条会把
        // 「事件键不符 / 旧 attempt / 已终态」这些真实原因盖掉（L4 实测）。
        preferStatusMessage: status === 409,
      });
      // 409 = 服务端事实已经走到别处（旧 attempt / 已终态 / 事件键不符）：
      // 提示里明说已刷新，并立刻重拉，界面不留过期状态。
      if (status === 409) {
        onError(`${text} ${t('orch.gate.error.refreshedSuffix')}`);
        onRefetch();
      } else {
        onError(text);
      }
    }
  };

  const submit = async () => {
    if (mode === null || busy) return;
    if (mode === 'event') {
      const { errors, payload } = buildEventPayload(
        { eventKey, payloadText },
        {
          keyRequired: t('orch.gate.eventKey.required'),
          keyTooLong: t('orch.gate.eventKey.tooLong'),
          payloadInvalid: t('orch.gate.payload.invalid'),
        },
      );
      if (!payload) {
        setFieldErrors(errors);
        errorRef.current?.focus();
        return;
      }
      await send((api) => api.deliverEvent(run.id, payload));
      return;
    }
    const { errors, payload } = buildApprovalPayload(
      { decision: mode, rationale },
      {
        required: t('orch.gate.rationale.required'),
        tooLong: t('orch.gate.rationale.tooLong'),
      },
    );
    if (!payload) {
      setFieldErrors(errors);
      errorRef.current?.focus();
      return;
    }
    await send((api) => api.decideApproval(run.id, payload));
  };

  const labels = dialogLabels(mode, t);
  const canSubmit = !busy;
  const inlineError =
    fieldErrors.rationale ?? fieldErrors.eventKey ?? fieldErrors.payload ?? null;

  return (
    <div
      className="acf-orch-intervention"
      role="group"
      aria-label={t('orch.gate.title')}
      data-testid="orch-gate-actions"
      data-gate-kind={kind}
    >
      <p className="acf-orch-field__hint" data-testid="orch-gate-hint">
        {hint}
      </p>
      {kind === 'approval' ? (
        <>
          <button
            type="button"
            className="acf-btn acf-btn--primary"
            data-testid="orch-gate-allow"
            aria-label={t('orch.gate.aria.approve')}
            disabled={!allowed || busy}
            onClick={() => open('allow')}
          >
            {t('orch.gate.action.approve')}
          </button>
          <button
            type="button"
            className="acf-btn"
            data-testid="orch-gate-deny"
            aria-label={t('orch.gate.aria.deny')}
            disabled={!allowed || busy}
            onClick={() => open('deny')}
          >
            {t('orch.gate.action.deny')}
          </button>
        </>
      ) : (
        <button
          type="button"
          className="acf-btn acf-btn--primary"
          data-testid="orch-gate-event"
          aria-label={t('orch.gate.aria.event')}
          disabled={!allowed || busy}
          onClick={() => open('event')}
        >
          {t('orch.gate.action.event')}
        </button>
      )}

      <ModalDialog
        open={mode !== null}
        title={labels.title}
        onClose={close}
        onConfirm={() => void submit()}
        confirmLabel={t('orch.gate.confirm')}
        cancelLabel={t('orch.gate.cancel')}
        closeLabel={t('orch.dialog.close')}
        busy={!canSubmit}
        testId="orch-gate-dialog"
      >
        {mode !== null ? (
          <>
            <p className="acf-orch-field__hint" data-testid="orch-gate-effect">
              {labels.effect}
            </p>
            {inlineError ? (
              <p
                ref={errorRef}
                tabIndex={-1}
                className="acf-orch-field__error"
                role="alert"
                data-testid="orch-gate-field-error"
              >
                {inlineError}
              </p>
            ) : null}
            {mode === 'event' ? (
              <>
                <div className="acf-orch-field">
                  <label htmlFor="orch-gate-event-key">{t('orch.gate.eventKey.label')}</label>
                  <input
                    id="orch-gate-event-key"
                    className="acf-input"
                    data-testid="orch-gate-event-key"
                    value={eventKey}
                    disabled={busy}
                    onChange={(event) => {
                      setEventKey(event.target.value);
                      setFieldErrors((prev) => ({ ...prev, eventKey: undefined }));
                    }}
                    placeholder={t('orch.gate.eventKey.placeholder')}
                  />
                  <span className="acf-orch-field__hint">{t('orch.gate.eventKey.hint')}</span>
                </div>
                <div className="acf-orch-field">
                  <label htmlFor="orch-gate-event-payload">{t('orch.gate.payload.label')}</label>
                  <textarea
                    id="orch-gate-event-payload"
                    className="acf-orch-textarea"
                    data-testid="orch-gate-event-payload"
                    rows={4}
                    value={payloadText}
                    disabled={busy}
                    onChange={(event) => {
                      setPayloadText(event.target.value);
                      setFieldErrors((prev) => ({ ...prev, payload: undefined }));
                    }}
                    placeholder='{"orderId":"A-1"}'
                  />
                  <span className="acf-orch-field__hint">{t('orch.gate.payload.hint')}</span>
                </div>
              </>
            ) : (
              <div className="acf-orch-field">
                <label htmlFor="orch-gate-rationale">{t('orch.gate.rationale.label')}</label>
                <textarea
                  id="orch-gate-rationale"
                  className="acf-orch-textarea"
                  data-testid="orch-gate-rationale"
                  rows={3}
                  value={rationale}
                  disabled={busy}
                  onChange={(event) => {
                    setRationale(event.target.value);
                    setFieldErrors((prev) => ({ ...prev, rationale: undefined }));
                  }}
                  placeholder={t('orch.gate.rationale.placeholder')}
                />
                <span className="acf-orch-field__hint">{t('orch.gate.rationale.hint')}</span>
              </div>
            )}
          </>
        ) : null}
      </ModalDialog>
    </div>
  );
}

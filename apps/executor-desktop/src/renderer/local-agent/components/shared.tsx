/**
 * 本地 Agent 工作台的共享小组件与类型。
 * Round2 C-UI：ApprovalList 加 scope 三态 + 拒绝理由；StepRow 按 toolPart 结构化渲染。
 */
import React, { useState } from 'react';
import { createCfgTexts, resolveRendererLocale } from '../../i18n';
import {
  conclusionCopyText,
  formatClock,
  formatDiff,
  formatStepArgs,
  hasChange,
  isConclusionStep,
  isToolPart,
  sanitizeToolText,
  statusTone,
  stepKindLabelKey,
} from '../view-model';
import { copyConclusionText, hasClipboardBridge } from '../api';
import type { ApprovalScope, LocalApproval, LocalSessionStatus, LocalStep } from '../types';
import { lt } from '../texts';
import { tResult } from '../texts-result';
import { ctxCost, ctxNumber, tCtx } from '../texts-context';
import {
  callRevertFile,
  hasRevertBridge,
  revertErrorText,
  rewindFailureText,
  tRevert,
} from '../texts-revert';
import type { RewindRequest, RewindResult, RewindScope } from '../rewind-bridge';

export type CfgText = (key: string, ...args: (string | number | boolean)[]) => string;
export type Decision = 'grant' | 'deny';
export interface DecisionExtras {
  scope?: ApprovalScope;
  reason?: string;
}
export type Drawer = 'none' | 'rail' | 'inspector';

/** 与原页面同源的文本函数（i18n 解析口径完全一致）。 */
export const t: CfgText = createCfgTexts(resolveRendererLocale(() => navigator.language));

/**
 * 真正的 React portal 工厂由页面入口注入（LocalWorkbench 从 react-dom 引入 createPortal）。
 * shared.tsx 自身不静态依赖 react-dom，兼容仅注入 useState 的 SSR/自检替身；
 * 未注入时回退到原位渲染，锚点与回调签名不变。
 */
type PortalFactory = (children: React.ReactNode, container: Element | DocumentFragment) => React.ReactElement;
let portalFactory: PortalFactory | null = null;
export function setWorkbenchPortal(factory: PortalFactory): void {
  portalFactory = factory;
}

let focusBeforeRewindPicker: HTMLElement | null = null;
let stepMenuCleanup: (() => void) | null = null;

export function StatusChip({ status, text }: { status: LocalSessionStatus | undefined; text: string }): React.JSX.Element {
  return <span className={`localwb-status is-${statusTone(status)}`}>{text}</span>;
}

function ApprovalCard({
  item,
  actingKey,
  onDecide,
}: {
  item: LocalApproval;
  actingKey: string | null;
  onDecide: (key: string, decision: Decision, extras?: DecisionExtras) => void;
}): React.JSX.Element {
  const [scope, setScope] = useState<ApprovalScope>('once');
  const [reason, setReason] = useState('');
  const acting = actingKey === item.key;
  const grantText = scope === 'session'
    ? lt('localWb4.approval.grantSession')
    : scope === 'workspace' ? lt('localWb4.approval.grantWorkspace') : lt('localWb2.approval.grantOnce');
  return (
    <article className={`localwb-approval is-${item.status}`}>
      <div className="localwb-approval-head">
        <strong>{item.title || t('localWb.approval.untitled')}</strong>
        <time dateTime={item.createdAt}>{formatClock(item.createdAt)}</time>
      </div>
      <dl className="localwb-approval-params">
        {item.detail ? (
          <div>
            <dt>{lt('localWb2.approval.detail')}</dt>
            <dd><span>{item.detail}</span></dd>
          </div>
        ) : null}
        {item.tool ? (
          <div>
            <dt>{lt('localWb2.approval.tool')}</dt>
            <dd><code>{item.tool}</code></dd>
          </div>
        ) : null}
        {item.scope ? (
          <div>
            <dt>{lt('localWb2.approval.currentScope')}</dt>
            <dd><code>{item.scope}</code></dd>
          </div>
        ) : null}
        {item.reason ? (
          <div>
            <dt>{lt('localWb2.approval.currentReason')}</dt>
            <dd><span>{item.reason}</span></dd>
          </div>
        ) : null}
      </dl>
      {item.status === 'pending' ? (
        <>
          <label className="localwb-approval-field">
            <span>{lt('localWb2.approval.scope')}</span>
            <select value={scope} disabled={acting} aria-busy={acting} onChange={(e) => setScope(e.target.value as ApprovalScope)}>
              <option value="once">{lt('localWb2.approval.once')}</option>
              <option value="session">{lt('localWb2.approval.session')}</option>
              <option value="workspace">{lt('localWb2.approval.workspace')}</option>
            </select>
          </label>
          <label className="localwb-approval-field">
            <input
              className="localwb-approval-reason"
              value={reason}
              maxLength={500}
              disabled={acting} aria-busy={acting}
              placeholder={lt('localWb2.approval.reason')}
              onChange={(e) => setReason(e.target.value)}
            />
          </label>
          <div className="localwb-approval-actions">
            <button
              type="button"
              className="btn btn-sm btn-primary"
              disabled={acting} aria-busy={acting}
              onClick={() => onDecide(item.key, 'grant', { scope })}
            >
              {acting ? t('localWb.approval.working') : grantText}
            </button>
            <button
              type="button"
              className="btn btn-sm btn-outline"
              disabled={acting} aria-busy={acting}
              onClick={() => onDecide(item.key, 'deny', { reason })}
            >
              {lt('localWb2.approval.deny2')}
            </button>
          </div>
        </>
      ) : (
        <div className="localwb-approval-actions">
          <span className={`localwb-approval-state is-${item.status}`}>
            {item.status === 'granted' ? t('localWb.approval.granted') : t('localWb.approval.denied')}
          </span>
        </div>
      )}
    </article>
  );
}

export function ApprovalList({
  items,
  actingKey,
  onDecide,
}: {
  items: LocalApproval[];
  actingKey: string | null;
  onDecide: (key: string, decision: Decision, extras?: DecisionExtras) => void;
}): React.JSX.Element | null {
  if (items.length === 0) return null;
  return (
    <div className="localwb-approvals">
      {items.map((item) => (
        <ApprovalCard key={item.key} item={item} actingKey={actingKey} onDecide={onDecide} />
      ))}
    </div>
  );
}

/**
 * 单步「撤销这次改动」控件：只经桥传 {sessionId, seq}，
 * 不把展示用（已脱敏/截断）的 before/after 回传主进程。
 * 成功/失败都在原位可见；失败显示具体原因码对应的用户可读文案。
 */
export function RevertControl({
  sessionId,
  seq,
  compact = false,
}: {
  sessionId: string | undefined;
  seq: number;
  compact?: boolean;
}): React.JSX.Element {
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const bridgeReady = hasRevertBridge() && typeof sessionId === 'string' && sessionId !== '';

  async function run(): Promise<void> {
    if (busy || !bridgeReady || !sessionId) return;
    setBusy(true);
    setFeedback(null);
    const result = await callRevertFile({ sessionId, seq });
    setBusy(false);
    setFeedback(result.ok
      ? { tone: 'ok', text: tRevert('revert.ok') }
      : { tone: 'error', text: `${tRevert('revert.fail.title')}${revertErrorText(result.reason)}` });
  }

  return (
    <span className={`localwb-revert${compact ? ' is-compact' : ''}`}>
      <button
        type="button"
        className="btn btn-sm btn-outline localwb-revert-button"
        disabled={!bridgeReady || busy}
        title={bridgeReady ? undefined : tRevert('revert.disabled.title')}
        onClick={() => void run()}
      >
        {busy ? tRevert('revert.busy') : tRevert('revert.button')}
      </button>
      {feedback ? (
        <span
          className={`localwb-revert-feedback is-${feedback.tone}`}
          role={feedback.tone === 'error' ? 'alert' : 'status'}
        >{feedback.text}</span>
      ) : null}
    </span>
  );
}

/**
 * 结论一键复制：summary + detail + 产物清单 + 错误码由纯函数拼装；
 * 桥缺失时按钮禁用并在 title 上说明原因，成功/失败都在原位可见。
 */
export function ConclusionCopyButton({ step }: { step: LocalStep }): React.JSX.Element {
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const bridgeReady = hasClipboardBridge();

  async function run(): Promise<void> {
    if (busy || !bridgeReady) return;
    setBusy(true);
    setFeedback(null);
    const result = await copyConclusionText(conclusionCopyText(step));
    setBusy(false);
    setFeedback(result.ok
      ? { tone: 'ok', text: tResult('result.copy.ok') }
      : { tone: 'error', text: `${tResult('result.copy.fail')}${result.error ? `：${result.error}` : ''}` });
  }

  return (
    <span className="localwb-result-copy">
      <button
        type="button"
        className="btn btn-sm btn-outline"
        data-testid="conclusion-copy"
        disabled={!bridgeReady || busy}
        title={bridgeReady ? undefined : tResult('result.copy.noBridge')}
        onClick={() => void run()}
      >
        {busy ? tResult('result.copy.busy') : tResult('result.copy.button')}
      </button>
      {feedback ? (
        <span
          className={`localwb-result-copy-feedback is-${feedback.tone}`}
          role={feedback.tone === 'error' ? 'alert' : 'status'}
          data-testid="conclusion-copy-feedback"
        >{feedback.text}</span>
      ) : null}
    </span>
  );
}

export function StepRow({
  step,
  texts,
  sessionId,
  actions,
}: {
  step: LocalStep;
  texts: CfgText;
  /** 由 SessionTimeline 传入 activeSession.id；缺省时禁用撤销按钮。 */
  sessionId?: string;
  /** 行内操作菜单（⋯ 操作）插槽：渲染在卡片头右侧，不再占卡片外孤行。 */
  actions?: React.ReactNode;
}): React.JSX.Element {
  const args = formatStepArgs(step.toolArgs);
  const isTool = step.kind === 'tool';
  const isConclusion = isConclusionStep(step);
  const hasDetail = typeof step.detail === 'string' && step.detail.trim() !== '';
  const part = isToolPart(step.toolPart) ? step.toolPart : null;
  const diff = hasChange(step) ? formatDiff(step.toolPart?.change) : null;
  return (
    <article
      className={`localwb-step kind-${step.kind}${isConclusion ? ' is-conclusion' : ''}`}
      data-session-id={sessionId ?? ''}
    >
      <div className="localwb-step-head">
        <span className="localwb-step-seq">#{step.seq}</span>
        <span className="localwb-step-kind">
          {isConclusion ? lt('localWb.step.assistant') : texts(stepKindLabelKey(step.kind))}
        </span>
        <strong className={`localwb-step-summary${isConclusion ? ' is-conclusion-summary' : ''}`}>{step.summary}</strong>
        {isConclusion ? <ConclusionCopyButton step={step} /> : null}
        {step.toolName ? <code className="localwb-step-tool">{step.toolName}</code> : null}
        {part ? (
          <span className={`localwb-tool-badge is-${part.status}`}>{lt(`localWb2.tool.${part.status}`)}</span>
        ) : null}
        {step.usage ? (
          <span className="localwb-step-usage" title={tCtx('ctx.usage.title')}>
            {tCtx(
              'ctx.usage.tokens',
              ctxNumber(step.usage.promptTokens),
              ctxNumber(step.usage.completionTokens),
              ctxNumber(step.usage.totalTokens),
            )}
            {step.usage.costUsd !== undefined
              ? ` · ${tCtx('ctx.usage.cost', ctxCost(step.usage.costUsd))}`
              : ''}
          </span>
        ) : null}
        {actions ?? null}
        <time className="localwb-step-time" dateTime={step.timestamp}>{formatClock(step.timestamp)}</time>
      </div>
      {isConclusion && hasDetail ? (
        // 结论默认展开、不折叠：用户一眼看到 agent 到底交付了什么。
        <div className="localwb-step-detail is-conclusion-detail">
          <div className="localwb-step-detail-row">
            <span>{lt('localWb2.conclusion.details')}</span>
            <pre>{step.detail}</pre>
          </div>
        </div>
      ) : part ? (
        <details className="localwb-step-detail">
          <summary>{texts('localWb.timeline.details')}</summary>
          <div className="localwb-step-detail-row">
            <span>{lt('localWb2.tool.input')}</span>
            <pre>{sanitizeToolText(part.input, 1000) || texts('localWb.timeline.noArgs')}</pre>
          </div>
          <div className="localwb-step-detail-row">
            <span>{lt('localWb2.tool.output')}</span>
            <pre>{sanitizeToolText(part.output, 2000) || lt('localWb2.tool.noOutput')}</pre>
          </div>
        </details>
      ) : ((isTool || hasDetail || args !== '') ? (
        <details className="localwb-step-detail">
          <summary>{texts('localWb.timeline.details')}</summary>
          {step.toolName ? (
            <div className="localwb-step-detail-row">
              <span>{texts('localWb.timeline.toolName')}</span>
              <code>{step.toolName}</code>
            </div>
          ) : null}
          <div className="localwb-step-detail-row">
            <span>{texts('localWb.timeline.args')}</span>
            <pre>{args || texts('localWb.timeline.noArgs')}</pre>
          </div>
          {hasDetail ? (
            <div className="localwb-step-detail-row">
              <span>{texts('localWb.timeline.detail')}</span>
              <pre>{step.detail}</pre>
            </div>
          ) : null}
        </details>
      ) : null)}
      {diff ? (
        <details className="localwb-diff">
          <summary>{lt('localWb2.diff.view')}</summary>
          <p className="localwb-diff-caption">{lt('localWb2.diff.content')}</p>
          <div className="localwb-diff-path"><code>{diff.path}</code></div>
          <div className="localwb-step-detail-row">
            <span>{lt('localWb2.diff.before')}</span>
            <pre className="localwb-diff-before">{diff.before}</pre>
          </div>
          <div className="localwb-step-detail-row">
            <span>{lt('localWb2.diff.after')}</span>
            <pre className="localwb-diff-after">{diff.after}</pre>
          </div>
          {diff.redacted ? <p className="localwb-diff-hint" role="note">{lt('localWb2.diff.redacted')}</p> : null}
          {diff.truncated ? <p className="localwb-diff-hint">{lt('localWb2.diff.truncated')}</p> : null}
          {/* 撤销入口已收敛到 step 行的「⋯ 操作」，此处只作只读 diff 展示。 */}
          <p className="localwb-diff-hint">{tRevert('ia.revert.summary.readonly')}</p>
        </details>
      ) : null}
    </article>
  );
}

// ── checkpoint 回退控件（独立于上方 RevertControl，不改动其逻辑）─────────────

export interface RewindCheckpoint {
  /** 旧会话步骤缺 stepId 时为空串，此时只能展示禁用原因，绝不发 IPC。 */
  stepId: string;
  seq: number;
  timestamp: string;
  path: string;
  summary: string;
  disabled: boolean;
  disabledReason: string;
}

/** 从当前会话步骤派生 checkpoint：只留有 change 且未脱敏/未截断的步，不新增 IPC/表。 */
export function rewindCheckpoints(steps: readonly LocalStep[]): RewindCheckpoint[] {
  const out: RewindCheckpoint[] = [];
  for (const step of Array.isArray(steps) ? steps : []) {
    if (!hasChange(step)) continue;
    const diff = formatDiff(step.toolPart?.change);
    if (diff.redacted || diff.truncated || !diff.path) continue;
    const id = typeof step.stepId === 'string' ? step.stepId.trim() : '';
    out.push({
      stepId: id,
      seq: step.seq,
      timestamp: step.timestamp,
      path: diff.path,
      summary: step.summary,
      disabled: id === '',
      disabledReason: id === '' ? tRevert('rewind.checkpoint.noId') : '',
    });
  }
  return out;
}

/** 唯一发 IPC 前的载荷构造函数：非法 checkpoint / 缺会话 id 一律返回 null。 */
export function rewindRequestOf(
  sessionId: string | undefined,
  checkpoint: RewindCheckpoint | null | undefined,
  scope: RewindScope,
): RewindRequest | null {
  const id = typeof sessionId === 'string' ? sessionId.trim() : '';
  if (!id || !checkpoint || checkpoint.disabled || !checkpoint.stepId) return null;
  return { id, targetStepId: checkpoint.stepId, scope };
}

export function RewindCheckpointList({
  checkpoints,
  selectedStepId,
  bridgeReady,
  busy,
  onSelect,
  onRewind,
}: {
  checkpoints: RewindCheckpoint[];
  selectedStepId: string | null;
  bridgeReady: boolean;
  busy: boolean;
  onSelect: (stepId: string) => void;
  onRewind: (checkpoint: RewindCheckpoint) => void;
}): React.JSX.Element {
  return (
    <section className="localwb-rewind-checkpoints" aria-label={tRevert('rewind.title')}>
      <h3 className="localwb-rewind-title">{tRevert('rewind.checkpoint.title')}</h3>
      {checkpoints.length === 0 ? (
        <p className="localwb-rewind-empty">{tRevert('rewind.checkpoint.empty')}</p>
      ) : (
        <ol className="localwb-rewind-list">
          {checkpoints.map((cp) => {
            const blocked = cp.disabled || !bridgeReady || busy;
            return (
              <li
                key={cp.stepId || `legacy-${cp.seq}`}
                className={`localwb-rewind-item${cp.disabled ? ' is-disabled' : ''}`}
                data-seq={cp.seq}
              >
                <label className="localwb-rewind-pick">
                  <input
                    type="checkbox"
                    data-testid="rewind-checkpoint-checkbox"
                    checked={!cp.disabled && selectedStepId === cp.stepId}
                    disabled={blocked}
                    onChange={() => { if (!cp.disabled) onSelect(cp.stepId); }}
                  />
                  <span className="localwb-rewind-seq">#{cp.seq}</span>
                  <time dateTime={cp.timestamp}>{formatClock(cp.timestamp)}</time>
                  <code>{cp.path}</code>
                </label>
                {cp.disabled ? (
                  <small className="localwb-rewind-disabled" role="note">{cp.disabledReason}</small>
                ) : null}
                <button
                  type="button"
                  className="btn btn-xs btn-outline localwb-rewind-run"
                  data-testid="rewind-from-step"
                  data-step-id={cp.stepId}
                  disabled={blocked}
                  title={cp.disabled ? cp.disabledReason : (!bridgeReady ? tRevert('rewind.disabled.title') : undefined)}
                  onClick={() => { if (!cp.disabled) onRewind(cp); }}
                >
                  {tRevert('rewind.button')}
                </button>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

/** scope 三态弹层：portal 到 document.body 做真全屏遮罩；焦点进入、Tab 循环、Esc 关闭并还原。 */
export function RewindScopePicker({
  checkpoint,
  bridgeReady,
  busy,
  onConfirm,
  onCancel,
}: {
  checkpoint: RewindCheckpoint;
  bridgeReady: boolean;
  busy: boolean;
  onConfirm: (scope: RewindScope) => void;
  onCancel: () => void;
}): React.JSX.Element {
  const [scope, setScope] = useState<RewindScope>('both');
  const blocked = busy || !bridgeReady || checkpoint.disabled || !checkpoint.stepId;

  function handleOverlayRef(node: HTMLDivElement | null): void {
    if (!node) {
      if (focusBeforeRewindPicker?.isConnected) {
        focusBeforeRewindPicker.focus();
        focusBeforeRewindPicker = null;
      }
      return;
    }
    const active = document.activeElement;
    if (!node.contains(active)) {
      focusBeforeRewindPicker = active instanceof HTMLElement ? active : null;
      const confirm = node.querySelector<HTMLElement>('[data-testid="rewind-scope-confirm"]');
      (confirm ?? node).focus();
    }
  }

  function handleOverlayKeyDown(event: React.KeyboardEvent<HTMLDivElement>): void {
    if (event.key === 'Escape') {
      event.preventDefault();
      onCancel();
      return;
    }
    if (event.key !== 'Tab') return;
    const node = event.currentTarget;
    const selector = 'button:not([disabled]),[href],input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';
    const items = Array.from(node.querySelectorAll<HTMLElement>(selector));
    if (items.length === 0) {
      event.preventDefault();
      node.focus();
      return;
    }
    const first = items[0];
    const last = items[items.length - 1];
    if (event.shiftKey && (document.activeElement === first || document.activeElement === node)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  const overlay = (
    <div
      ref={handleOverlayRef}
      className="localwb-rewind-overlay"
      role="dialog"
      aria-modal="true"
      aria-label={tRevert('rewind.picker.title')}
      tabIndex={-1}
      onKeyDown={handleOverlayKeyDown}
    >
      <div className="localwb-rewind-picker">
        <h3>{tRevert('rewind.picker.title')}</h3>
        <p className="localwb-rewind-target"><code>{checkpoint.path}</code> · #{checkpoint.seq}</p>
        <div className="localwb-rewind-scopes" role="group">
          {(['workspace', 'both', 'conversation'] as RewindScope[]).map((item) => {
            const label = item === 'workspace'
              ? 'rewind.scope.workspace'
              : item === 'both' ? 'rewind.scope.both' : 'rewind.scope.conversation';
            return (
              <button
                key={item}
                type="button"
                className={`btn btn-sm ${scope === item ? 'btn-primary' : 'btn-outline'}`}
                data-testid={`rewind-scope-${item}`}
                data-scope={item}
                aria-pressed={scope === item}
                disabled={busy}
                onClick={() => setScope(item)}
              >
                {tRevert(label)}
              </button>
            );
          })}
        </div>
        <div className="localwb-rewind-picker-actions">
          <button
            type="button"
            className="btn btn-sm btn-primary"
            data-testid="rewind-scope-confirm"
            disabled={blocked}
            title={blocked && !bridgeReady ? tRevert('rewind.disabled.title') : undefined}
            onClick={() => { if (!blocked) onConfirm(scope); }}
          >
            {busy ? tRevert('rewind.busy') : tRevert('rewind.confirm')}
          </button>
          <button
            type="button"
            className="btn btn-sm btn-outline"
            data-testid="rewind-scope-cancel"
            disabled={busy}
            onClick={onCancel}
          >
            {tRevert('rewind.cancel')}
          </button>
        </div>
      </div>
    </div>
  );
  const host = typeof document === 'undefined' ? null : document.body;
  return host && portalFactory ? portalFactory(overlay, host) : overlay;
}

/**
 * step 行内唯一操作入口：一个「⋯ 操作」展开二级菜单，三选项分别复用既有
 * forkSession / rewindToCheckpoint / revertFile 桥调用，并逐项写明副作用。
 * 原生 <details> 保留 SSR 静态标记；DOM ref 回调补外部点击/Esc 关闭与边界翻转，
 * 不引入 useEffect/useRef，兼容仅注入 useState 的渲染替身。
 */
function handleStepMenuRef(node: HTMLDetailsElement | null): void {
  stepMenuCleanup?.();
  stepMenuCleanup = null;
  if (!node || typeof document === 'undefined') return;
  const onPointerDown = (event: PointerEvent): void => {
    if (!node.open) return;
    const target = event.target;
    if (target instanceof Node && !node.contains(target)) node.open = false;
  };
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape' || !node.open) return;
    event.preventDefault();
    node.open = false;
    node.querySelector<HTMLElement>('summary')?.focus();
  };
  document.addEventListener('pointerdown', onPointerDown);
  document.addEventListener('keydown', onKeyDown);
  stepMenuCleanup = () => {
    document.removeEventListener('pointerdown', onPointerDown);
    document.removeEventListener('keydown', onKeyDown);
  };
}

function handleStepMenuToggle(event: React.SyntheticEvent<HTMLDetailsElement>): void {
  const node = event.currentTarget;
  if (!node.open) return;
  const rect = node.getBoundingClientRect();
  const flip = rect.right + 280 > window.innerWidth || rect.left < 0;
  node.dataset.flip = flip ? 'true' : 'false';
}

export function StepActionMenu({
  step,
  sessionId,
  forkReady,
  forkBusy,
  rewindReady,
  rewindBusy,
  onFork,
  onRewind,
}: {
  step: LocalStep;
  sessionId: string | undefined;
  forkReady: boolean;
  forkBusy: boolean;
  rewindReady: boolean;
  rewindBusy: boolean;
  onFork: (stepId: string) => void;
  onRewind: (checkpoint: RewindCheckpoint) => void;
}): React.JSX.Element {
  const checkpoint = rewindCheckpoints([step])[0] ?? null;
  const forkable = forkReady && !!step.stepId && (step.kind === 'user' || step.kind === 'assistant');
  const rewindable = rewindReady && !!checkpoint && !checkpoint.disabled;
  const revertable = rewindReady && !!sessionId && !!checkpoint && !checkpoint.disabled && hasRevertBridge();

  return (
    <details
      ref={handleStepMenuRef}
      className="localwb-step-actions"
      data-testid="step-action-menu-root"
      onToggle={handleStepMenuToggle}
    >
      <summary className="localwb-step-action-toggle" data-testid="step-action-menu">
        {tRevert('ia.action.menu')}
      </summary>
      <div className="localwb-step-action-popover">
        {forkable ? (
          <button
            type="button"
            className="localwb-step-action-item"
            data-testid="step-action-fork"
            disabled={forkBusy}
            onClick={() => { if (step.stepId) onFork(step.stepId); }}
          >
            <strong>{tRevert('ia.action.fork.label')}</strong>
            <small>{tRevert('ia.action.fork.detail')}</small>
          </button>
        ) : (
          <p className="localwb-step-action-item is-disabled" data-testid="step-action-fork" aria-disabled="true">
            <strong>{tRevert('ia.action.fork.label')}</strong>
            <small>{tRevert('ia.action.disabled')}</small>
          </p>
        )}
        {rewindable && checkpoint ? (
          <button
            type="button"
            className="localwb-step-action-item"
            data-testid="step-action-rewind"
            disabled={rewindBusy}
            onClick={() => onRewind(checkpoint)}
          >
            <strong>{tRevert('ia.action.rewind.label')}</strong>
            <small>{tRevert('ia.action.rewind.detail')}</small>
          </button>
        ) : (
          <p className="localwb-step-action-item is-disabled" data-testid="step-action-rewind" aria-disabled="true">
            <strong>{tRevert('ia.action.rewind.label')}</strong>
            <small>{tRevert('ia.action.disabled')}</small>
          </p>
        )}
        {revertable ? (
          <div className="localwb-step-action-item" data-testid="step-action-revert">
            <RevertControl sessionId={sessionId} seq={step.seq} compact />
            <small>{tRevert('ia.action.revert.detail')}</small>
          </div>
        ) : (
          <p className="localwb-step-action-item is-disabled" data-testid="step-action-revert" aria-disabled="true">
            <strong>{tRevert('ia.action.revert.label')}</strong>
            <small>{tRevert('ia.action.disabled')}</small>
          </p>
        )}
      </div>
    </details>
  );
}

/** 结果原位可见：workspace 报恢复数，会话型报新会话；失败逐条列 failed[] 的具体原因。 */
export function RewindFeedback({ result }: { result: RewindResult | null }): React.JSX.Element | null {
  if (!result) return null;
  if (result.ok) {
    const text = result.scope === 'workspace'
      ? tRevert('rewind.ok.workspace', result.restored)
      : tRevert('rewind.ok.session');
    return (
      <div className="localwb-rewind-feedback is-ok" role="status" data-testid="rewind-feedback">{text}</div>
    );
  }
  const rows = result.failed.length > 0
    ? result.failed.map((item, index) => {
      const seq = typeof item.seq === 'number' ? item.seq : index + 1;
      const path = item.path || item.stepId || '—';
      const reason = rewindFailureText(item.reason ?? result.error ?? 'invalid_input');
      return (
        <li key={`${item.stepId ?? item.seq ?? index}-${index}`} data-reason={item.reason}>
          {tRevert('rewind.fail.item', seq, path, reason)}
        </li>
      );
    })
    : [<li key="error" data-reason={result.error}>{rewindFailureText(result.error ?? 'invalid_input')}</li>];
  return (
    <div className="localwb-rewind-feedback is-error" role="alert" data-testid="rewind-feedback">
      <strong>{tRevert('rewind.fail.title')}</strong>
      <ul>{rows}</ul>
    </div>
  );
}

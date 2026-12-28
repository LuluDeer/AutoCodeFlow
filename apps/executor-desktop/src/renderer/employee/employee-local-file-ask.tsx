/**
 * C5：原生员工模块「询问本地文件」入口组件。
 *
 * 流程：按钮 → 小表单（问题 1..4000）→ 调桥
 * `window.electronAPI.acfConsole.employeeLocalFileAsk({sessionId, question})`
 * → 主进程建票据并复用 workbench 的 bind/原生选择/原生确认/decision/读取/answer
 * → 归一响应并以诚实中文展示（已回答 / 已拒绝 / 已取消 / 不支持 / 不可用 / 失败 / 缺桥）。
 *
 * 纪律：
 *  - 桥**动态读**（`readAskBridge`），缺桥只提示升级客户端，不抛出、不伪造回答；
 *  - 不展示文件名或路径（服务端不回传、本组件也不接触），不写 localStorage；
 *  - 切会话（sessionId 变化）与卸载后，在途响应一律丢弃；回答只留在当前面板；
 *  - `active === false`（面板不在前台）直接不渲染，避免后台弹原生对话框。
 *
 * 主进程 channel 由 `main/acf-console/employee-local-file-access.ts` 注册；
 * preload/electron-api.d.ts 的桥声明由集成方接线（见交付说明）。
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Badge, Button, Spinner, Textarea } from '../ui';
import { ipcErrorMessage } from '../ipc-error';
import { InlineError } from './shared';
import {
  localFileAskLabel,
  localFileAskMessage,
  localFileAskTone,
  normalizeLocalFileAskQuestion,
  normalizeLocalFileAskResponse,
  tLocalFileAsk,
  type LocalFileAskOutcome,
} from './local-file-ask-view';

export interface EmployeeLocalFileAskProps {
  /** 当前员工会话 id（UUID）；渲染层只传 id，nodeId/凭据全在主进程。 */
  sessionId: string;
  /** 面板是否在前台；false 时不渲染（切换页签后不得保留隐藏的原生对话框入口）。 */
  active?: boolean;
}

type AskPhase =
  | { phase: 'idle' }
  | { phase: 'pending' }
  | { phase: 'done'; outcome: LocalFileAskOutcome };

type AskBridge = (input: { sessionId: string; question: string }) => Promise<unknown>;

/**
 * 动态读取桥。
 *
 * 刻意不走 `window.electronAPI.acfConsole.employeeLocalFileAsk` 的静态类型：
 * 桥声明（electron-api.d.ts）由集成方补，本切片不越界改 preload / 类型文件；
 * 运行期形状判定（typeof function）本身也是 fail-closed 的。
 */
function readAskBridge(): AskBridge | null {
  try {
    const host = globalThis as {
      window?: { electronAPI?: { acfConsole?: { employeeLocalFileAsk?: unknown } } };
    };
    const fn = host.window?.electronAPI?.acfConsole?.employeeLocalFileAsk;
    return typeof fn === 'function' ? (fn as AskBridge) : null;
  } catch {
    return null;
  }
}

export function EmployeeLocalFileAsk({
  sessionId,
  active,
}: EmployeeLocalFileAskProps): React.JSX.Element | null {
  const [formOpen, setFormOpen] = useState(false);
  const [question, setQuestion] = useState('');
  const [questionError, setQuestionError] = useState<string | null>(null);
  const [phase, setPhase] = useState<AskPhase>({ phase: 'idle' });
  const aliveRef = useRef(true);
  const requestRef = useRef(0);

  useEffect(
    () => () => {
      aliveRef.current = false;
    },
    [],
  );

  // 切会话：清空问题、错误、在途序号与已展示的回答（回答只属于当前会话）。
  useEffect(() => {
    requestRef.current += 1;
    setFormOpen(false);
    setQuestion('');
    setQuestionError(null);
    setPhase({ phase: 'idle' });
  }, [sessionId]);

  const reset = useCallback(() => {
    requestRef.current += 1;
    setFormOpen(false);
    setQuestion('');
    setQuestionError(null);
    setPhase({ phase: 'idle' });
  }, []);

  const submit = useCallback(async () => {
    if (phase.phase === 'pending') return;
    const parsed = normalizeLocalFileAskQuestion(question);
    if (!parsed.ok) {
      setQuestionError(parsed.error);
      return;
    }
    setQuestionError(null);
    const bridge = readAskBridge();
    const seq = requestRef.current + 1;
    requestRef.current = seq;
    if (!bridge) {
      setFormOpen(false);
      setPhase({ phase: 'done', outcome: { status: 'bridge-missing' } });
      return;
    }
    setPhase({ phase: 'pending' });
    try {
      const raw = await bridge({ sessionId, question: parsed.question });
      if (!aliveRef.current || seq !== requestRef.current) return;
      setFormOpen(false);
      setPhase({ phase: 'done', outcome: normalizeLocalFileAskResponse(raw) });
    } catch (err) {
      if (!aliveRef.current || seq !== requestRef.current) return;
      const reason = ipcErrorMessage(err).slice(0, 300);
      setFormOpen(false);
      setPhase({ phase: 'done', outcome: { status: 'failed', error: reason || undefined } });
    }
  }, [phase, question, sessionId]);

  if (active === false) return null;
  const busy = phase.phase === 'pending';
  const outcome = phase.phase === 'done' ? phase.outcome : null;

  return (
    <div className="mx-auto w-full max-w-3xl" data-testid="employee-local-file-ask">
      {formOpen ? (
        <div className="rounded-card border border-border-subtle bg-panel px-3 py-2">
          <div className="mb-1 text-ui-xs font-medium text-fg-secondary">
            {tLocalFileAsk('localFileAsk.title')}
          </div>
          <p className="mb-2 text-ui-caption text-fg-muted">{tLocalFileAsk('localFileAsk.hint')}</p>
          <Textarea
            value={question}
            onChange={(event) => setQuestion(event.target.value)}
            rows={3}
            maxLength={4_000}
            invalid={questionError !== null}
            placeholder={tLocalFileAsk('localFileAsk.placeholder')}
            aria-label={tLocalFileAsk('localFileAsk.placeholder')}
            data-testid="employee-local-file-ask-input"
            disabled={busy}
          />
          <div className="mt-1 flex items-center justify-between gap-2">
            <span className="text-ui-caption text-fg-muted">
              {tLocalFileAsk('localFileAsk.counter', question.trim().length)}
            </span>
            <div className="flex items-center gap-2">
              <Button type="button" variant="ghost" size="xs" onClick={reset} disabled={busy}>
                {tLocalFileAsk('localFileAsk.cancel')}
              </Button>
              <Button
                type="button"
                size="xs"
                onClick={() => void submit()}
                disabled={busy}
                data-testid="employee-local-file-ask-submit"
              >
                {tLocalFileAsk('localFileAsk.submit')}
              </Button>
            </div>
          </div>
          {questionError ? <InlineError message={questionError} /> : null}
          {busy ? (
            <p className="mt-2 flex items-center gap-2 text-ui-caption text-fg-muted">
              <Spinner size="xs" />
              {tLocalFileAsk('localFileAsk.pending')}
            </p>
          ) : null}
        </div>
      ) : null}

      {!formOpen && outcome === null ? (
        <Button
          type="button"
          variant="ghost"
          size="xs"
          onClick={() => setFormOpen(true)}
          data-testid="employee-local-file-ask-trigger"
        >
          {tLocalFileAsk('localFileAsk.action')}
        </Button>
      ) : null}

      {outcome ? (
        <div
          className="rounded-card border border-border-subtle bg-panel px-3 py-2"
          data-testid="employee-local-file-ask-result"
        >
          <div className="mb-1 flex items-center gap-2">
            <Badge tone={localFileAskTone(outcome)}>{localFileAskLabel(outcome)}</Badge>
          </div>
          {outcome.status === 'answered' ? (
            <>
              <p
                className="whitespace-pre-wrap break-words text-ui-sm text-fg-primary"
                data-testid="employee-local-file-ask-answer"
              >
                {outcome.answer}
              </p>
              <p className="mt-1 text-ui-caption text-fg-muted">
                {tLocalFileAsk('localFileAsk.answeredHint')}
              </p>
            </>
          ) : (
            <p
              className="text-ui-sm text-fg-primary"
              data-testid="employee-local-file-ask-message"
            >
              {localFileAskMessage(outcome)}
            </p>
          )}
          <div className="mt-2 flex items-center gap-2">
            <Button type="button" variant="ghost" size="xs" onClick={reset}>
              {tLocalFileAsk('localFileAsk.close')}
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

export default EmployeeLocalFileAsk;

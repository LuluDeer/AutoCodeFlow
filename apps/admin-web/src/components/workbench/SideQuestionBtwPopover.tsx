// ALLOW: Wave 44–58 功能与测试集中本文件（SideQuestionBtwPopover@L202 函数体 574 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Ephemeral `/btw` 只读旁路追问弹层（工作台会话工具栏组件）。
 *
 * 允许操作员在数字员工执行多步任务中途，针对当前会话上下文发起一次性只读提问：
 * - 不中断当前主回合（running 状态下依然可用）
 * - 不写入会话历史与审批台账（ephemeral: true）
 * - 不触发任何工具调用副作用
 *
 * 类型契约定义在此文件，由 `src/api/sideQuestion.ts` 做 `export type` 重导出，
 * 以严格满足 `check-web-type-drift` 守卫。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import {
  Alert,
  Button,
  Input,
  InputNumber,
  Popover,
  Space,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import {
  CheckOutlined,
  ClearOutlined,
  ClockCircleOutlined,
  CloseOutlined,
  CopyOutlined,
  EyeOutlined,
  QuestionCircleOutlined,
  RobotOutlined,
  SendOutlined,
  SettingOutlined,
  StopOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { askSessionSideQuestion } from '../../api/sideQuestion';
import MarkdownView from '../MarkdownView';
import { copyText } from '../../utils/clipboard';
import { getErrMsg } from '../../utils/error';
import { formatDateTime, formatLatencyMs } from '../../utils/timeFormat';
import { message } from '../../utils/toast';

const { Text } = Typography;

export const SIDE_QUESTION_MAX_LENGTH = 2000;
export const SIDE_QUESTION_MIN_CONTEXT_STEPS = 4;
export const SIDE_QUESTION_MAX_CONTEXT_STEPS = 40;
export const SIDE_QUESTION_DEFAULT_CONTEXT_STEPS = 20;
export const SIDE_QUESTION_MODEL_REF_MAX_LENGTH = 128;

export interface SideQuestionPayload {
  question: string;
  maxContextSteps?: number;
  modelRef?: string;
}

export interface SideQuestionResponse {
  sessionId: string;
  question: string;
  answer: string;
  contextStepCount: number;
  modelUsed: string | null;
  fallbackUsed: boolean;
  latencyMs: number;
  ephemeral: true;
  answeredAt: string;
}

export interface SideQuestionBtwPopoverProps {
  /** 当前会话 ID；缺省时不渲染。 */
  sessionId: string | null | undefined;
  /** 主回合是否正在运行（仅用于展示不中断提示，不禁用旁路提问）。 */
  running?: boolean;
  /** 可选外部受控开关（如 `/btw` 快捷指令唤起）。 */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** 触发按钮尺寸，默认 `small` 适配会话工具栏。 */
  size?: 'small' | 'middle';
  /** Popover 定位方向。 */
  placement?: 'bottomRight' | 'bottomLeft' | 'bottom' | 'topRight' | 'topLeft';
}

interface SideQuestionCopy {
  triggerLabel: string;
  triggerTooltip: string;
  title: string;
  ephemeralTag: string;
  runningHint: string;
  inputPlaceholder: string;
  quickStartersLabel: string;
  quickStarters: readonly string[];
  optionsToggle: string;
  maxContextStepsLabel: string;
  modelRefLabel: string;
  modelRefPlaceholder: string;
  askBtn: string;
  askingBtn: string;
  cancelBtn: string;
  clearBtn: string;
  closeAria: string;
  copyBtn: string;
  copiedBtn: string;
  copySuccess: string;
  copyFailed: string;
  askFailed: string;
  emptyQuestionWarn: string;
  fallbackTag: string;
  fallbackModel: string;
  contextStepsBadge: (count: number) => string;
  historyLabel: (index: number, total: number) => string;
  shortcutHint: string;
}

const ZH_COPY: SideQuestionCopy = {
  triggerLabel: '/btw',
  triggerTooltip: '旁路追问 /btw（只读，不中断当前执行、不写入会话记录）',
  title: '旁路追问 /btw',
  ephemeralTag: '只读旁路 / Ephemeral — 不写入会话记录',
  runningHint: '当前主回合执行中：旁路追问不会中断任务，也不会触发任何工具。',
  inputPlaceholder: '针对当前会话上下文快速追问（例如：第 3 步日志里发现了什么异常？）',
  quickStartersLabel: '快捷提问：',
  quickStarters: [
    '总结目前为止的关键进展与结论',
    '最近几步中是否出现了异常或告警？',
    '当前还有哪些未解决的风险或待确认项？',
  ],
  optionsToggle: '上下文与模型',
  maxContextStepsLabel: '上下文步数',
  modelRefLabel: '指定模型',
  modelRefPlaceholder: '可选，如 openai/gpt-4o-mini',
  askBtn: '发起旁路提问',
  askingBtn: '思考中…',
  cancelBtn: '取消',
  clearBtn: '清空临时回答',
  closeAria: '关闭旁路追问弹层',
  copyBtn: '复制回答',
  copiedBtn: '已复制',
  copySuccess: '已复制旁路回答到剪贴板',
  copyFailed: '复制失败，请手动选中复制',
  askFailed: '旁路追问请求失败，请稍后重试',
  emptyQuestionWarn: '请输入要追问的问题',
  fallbackTag: '确定性摘录兜底',
  fallbackModel: '本地上下文摘录',
  contextStepsBadge: (count) => `参考 ${count} 步上下文`,
  historyLabel: (index, total) => `临时记录 ${index + 1}/${total}`,
  shortcutHint: 'Ctrl / ⌘ + Enter 发送',
};

const EN_COPY: SideQuestionCopy = {
  triggerLabel: '/btw',
  triggerTooltip: 'Side question /btw (read-only; never interrupts active run or mutates history)',
  title: 'Side Question /btw',
  ephemeralTag: 'Read-Only / Ephemeral — Not written to session history',
  runningHint: 'Active turn in progress: side questions run read-only with zero tool side effects.',
  inputPlaceholder: 'Ask a quick read-only question about this session (e.g. What anomaly appeared in step 3?)',
  quickStartersLabel: 'Quick prompts:',
  quickStarters: [
    'Summarize key findings and progress so far',
    'Were any errors or anomalies reported in recent steps?',
    'What unresolved risks or open questions remain?',
  ],
  optionsToggle: 'Context & Model',
  maxContextStepsLabel: 'Context steps',
  modelRefLabel: 'Model override',
  modelRefPlaceholder: 'Optional, e.g. openai/gpt-4o-mini',
  askBtn: 'Ask /btw',
  askingBtn: 'Thinking…',
  cancelBtn: 'Cancel',
  clearBtn: 'Clear ephemeral',
  closeAria: 'Close side-question popover',
  copyBtn: 'Copy answer',
  copiedBtn: 'Copied',
  copySuccess: 'Side-question answer copied to clipboard',
  copyFailed: 'Copy failed; please copy manually',
  askFailed: 'Failed to answer side question. Please try again.',
  emptyQuestionWarn: 'Please enter a question first',
  fallbackTag: 'Deterministic fallback',
  fallbackModel: 'Context excerpt fallback',
  contextStepsBadge: (count) => `${count} context steps`,
  historyLabel: (index, total) => `Ephemeral ${index + 1}/${total}`,
  shortcutHint: 'Ctrl / ⌘ + Enter to send',
};

const MAX_EPHEMERAL_HISTORY = 5;

function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const rec = err as { name?: unknown; code?: unknown };
  return rec.name === 'CanceledError' || rec.name === 'AbortError' || rec.code === 'ERR_CANCELED';
}

export default function SideQuestionBtwPopover({
  sessionId,
  running = false,
  open: controlledOpen,
  onOpenChange,
  size = 'small',
  placement = 'bottomRight',
}: SideQuestionBtwPopoverProps) {
  const { i18n } = useTranslation();
  const isEn = (i18n.resolvedLanguage ?? i18n.language ?? 'zh').toLowerCase().startsWith('en');
  const copy = isEn ? EN_COPY : ZH_COPY;

  const activeSessionId = sessionId?.trim() || null;

  const [innerOpen, setInnerOpen] = useState(false);
  const open = controlledOpen ?? innerOpen;
  const setOpen = useCallback(
    (next: boolean) => {
      setInnerOpen(next);
      onOpenChange?.(next);
    },
    [onOpenChange],
  );

  const [question, setQuestion] = useState('');
  const [showOptions, setShowOptions] = useState(false);
  const [maxContextSteps, setMaxContextSteps] = useState<number>(SIDE_QUESTION_DEFAULT_CONTEXT_STEPS);
  const [modelRef, setModelRef] = useState('');

  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  // 仅保留当前组件内存中的临时问答列表，切换会话或卸载自动销毁，不落库/不写 localStorage。
  const [results, setResults] = useState<SideQuestionResponse[]>([]);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [copied, setCopied] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const reqSeqRef = useRef(0);

  const clearCopyTimer = useCallback(() => {
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
  }, []);

  // 会话切换时立即中止在途旁路请求并清空临时内存态，避免跨会话串台。
  useEffect(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    reqSeqRef.current += 1;
    clearCopyTimer();
    setSubmitting(false);
    setErrorMsg(null);
    setResults([]);
    setSelectedIndex(0);
    setQuestion('');
    setCopied(false);
  }, [activeSessionId, clearCopyTimer]);

  // 卸载清理
  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      clearCopyTimer();
    };
  }, [clearCopyTimer]);

  const currentResult = useMemo<SideQuestionResponse | null>(
    () => (results.length > 0 ? (results[selectedIndex] ?? results[0] ?? null) : null),
    [results, selectedIndex],
  );

  const handleCancelRequest = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    reqSeqRef.current += 1;
    setSubmitting(false);
  }, []);

  const handleSubmit = useCallback(async () => {
    if (!activeSessionId || submitting) return;
    const trimmed = question.trim();
    if (!trimmed) {
      setErrorMsg(copy.emptyQuestionWarn);
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++reqSeqRef.current;

    setSubmitting(true);
    setErrorMsg(null);
    setCopied(false);
    clearCopyTimer();

    try {
      const payload: SideQuestionPayload = {
        question: trimmed,
        maxContextSteps,
      };
      const trimmedModel = modelRef.trim();
      if (trimmedModel) {
        payload.modelRef = trimmedModel;
      }

      const response = await askSessionSideQuestion(activeSessionId, payload, controller.signal);
      if (controller.signal.aborted || seq !== reqSeqRef.current) return;

      setResults((prev) => [response, ...prev].slice(0, MAX_EPHEMERAL_HISTORY));
      setSelectedIndex(0);
      setQuestion('');
    } catch (err: unknown) {
      if (controller.signal.aborted || seq !== reqSeqRef.current || isAbortError(err)) return;
      setErrorMsg(getErrMsg(err, copy.askFailed));
    } finally {
      if (seq === reqSeqRef.current) {
        abortRef.current = null;
        setSubmitting(false);
      }
    }
  }, [
    activeSessionId,
    clearCopyTimer,
    copy.askFailed,
    copy.emptyQuestionWarn,
    maxContextSteps,
    modelRef,
    question,
    submitting,
  ]);

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault();
      void handleSubmit();
    }
  };

  const handleCopyAnswer = useCallback(async () => {
    if (!currentResult?.answer) return;
    const ok = await copyText(currentResult.answer);
    if (ok) {
      setCopied(true);
      message.success(copy.copySuccess);
      clearCopyTimer();
      copyTimerRef.current = window.setTimeout(() => {
        setCopied(false);
        copyTimerRef.current = null;
      }, 2000);
    } else {
      message.error(copy.copyFailed);
    }
  }, [clearCopyTimer, copy.copyFailed, copy.copySuccess, currentResult?.answer]);

  const handleClearEphemeral = useCallback(() => {
    clearCopyTimer();
    setResults([]);
    setSelectedIndex(0);
    setErrorMsg(null);
    setCopied(false);
  }, [clearCopyTimer]);

  if (!activeSessionId) return null;

  const popoverContent = (
    <div
      data-testid="btw-popover-panel"
      style={{
        width: 'min(520px, calc(100vw - 32px))',
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
        color: 'var(--acf-color-text)',
      }}
    >
      {/* 头部：标题 + 显眼只读旁路标识 + 关闭 */}
      <div
        style={{
          display: 'flex',
          alignItems: 'flex-start',
          justifyContent: 'space-between',
          gap: 8,
        }}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}>
          <Space size={6} wrap>
            <QuestionCircleOutlined style={{ color: 'var(--acf-color-primary)' }} aria-hidden />
            <Text strong style={{ fontSize: 14, color: 'var(--acf-color-text)' }}>
              {copy.title}
            </Text>
          </Space>
          <span
            data-testid="btw-ephemeral-tag"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              padding: '2px 8px',
              borderRadius: 'var(--acf-radius-sm)',
              fontSize: 12,
              fontWeight: 500,
              backgroundColor: 'var(--acf-color-info-bg)',
              border: '1px solid var(--acf-color-info-border)',
              color: 'var(--acf-color-info-text)',
              width: 'fit-content',
            }}
          >
            <EyeOutlined aria-hidden />
            <span>{copy.ephemeralTag}</span>
          </span>
        </div>

        <Button
          type="text"
          size="small"
          icon={<CloseOutlined aria-hidden />}
          aria-label={copy.closeAria}
          onClick={() => setOpen(false)}
        />
      </div>

      {/* 主回合运行中提示 */}
      {running ? (
        <div
          data-testid="btw-running-hint"
          style={{
            padding: '6px 10px',
            borderRadius: 'var(--acf-radius-sm)',
            backgroundColor: 'var(--acf-color-success-bg)',
            border: '1px solid var(--acf-color-success-border)',
            color: 'var(--acf-color-success-text)',
            fontSize: 12,
            lineHeight: 1.45,
          }}
        >
          {copy.runningHint}
        </div>
      ) : null}

      {/* 输入区 */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <Input.TextArea
          data-testid="btw-question-input"
          value={question}
          onChange={(e) => {
            setQuestion(e.target.value);
            if (errorMsg) setErrorMsg(null);
          }}
          onKeyDown={handleKeyDown}
          placeholder={copy.inputPlaceholder}
          autoSize={{ minRows: 2, maxRows: 5 }}
          maxLength={SIDE_QUESTION_MAX_LENGTH}
          showCount
          disabled={submitting}
          aria-label={copy.title}
        />

        {/* 快捷追问模板（首次空态展示，降低输入摩擦） */}
        {!question.trim() && results.length === 0 ? (
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
            <Text style={{ fontSize: 12, color: 'var(--acf-color-text-secondary)' }}>
              {copy.quickStartersLabel}
            </Text>
            {copy.quickStarters.map((starter) => (
              <Button
                key={starter}
                size="small"
                type="default"
                disabled={submitting}
                onClick={() => setQuestion(starter)}
                style={{
                  fontSize: 12,
                  height: 24,
                  paddingInline: 8,
                  borderRadius: 999,
                }}
              >
                {starter}
              </Button>
            ))}
          </div>
        ) : null}

        {/* 可折叠上下文/模型微调项 */}
        {showOptions ? (
          <div
            data-testid="btw-advanced-options"
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              gap: 10,
              padding: '8px 10px',
              borderRadius: 'var(--acf-radius-sm)',
              backgroundColor: 'var(--acf-color-surface-raised)',
              border: '1px solid var(--acf-color-border)',
            }}
          >
            <label
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                fontSize: 12,
                color: 'var(--acf-color-text-secondary)',
              }}
            >
              <span>{copy.maxContextStepsLabel}</span>
              <InputNumber
                size="small"
                min={SIDE_QUESTION_MIN_CONTEXT_STEPS}
                max={SIDE_QUESTION_MAX_CONTEXT_STEPS}
                precision={0}
                value={maxContextSteps}
                disabled={submitting}
                onChange={(val) => {
                  if (typeof val === 'number' && Number.isFinite(val)) {
                    setMaxContextSteps(
                      Math.min(
                        SIDE_QUESTION_MAX_CONTEXT_STEPS,
                        Math.max(SIDE_QUESTION_MIN_CONTEXT_STEPS, Math.trunc(val)),
                      ),
                    );
                  }
                }}
                style={{ width: 72 }}
              />
            </label>
            <label
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                flex: '1 1 200px',
                minWidth: 0,
                fontSize: 12,
                color: 'var(--acf-color-text-secondary)',
              }}
            >
              <span style={{ whiteSpace: 'nowrap' }}>{copy.modelRefLabel}</span>
              <Input
                size="small"
                value={modelRef}
                disabled={submitting}
                maxLength={SIDE_QUESTION_MODEL_REF_MAX_LENGTH}
                placeholder={copy.modelRefPlaceholder}
                onChange={(e) => setModelRef(e.target.value)}
                allowClear
              />
            </label>
          </div>
        ) : null}

        {/* 底部操作条 */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 8,
          }}
        >
          <Space size={4} wrap>
            <Button
              size="small"
              type="text"
              icon={<SettingOutlined aria-hidden />}
              onClick={() => setShowOptions((v) => !v)}
              data-testid="btw-options-toggle"
            >
              {copy.optionsToggle}
            </Button>
            {results.length > 0 && !submitting ? (
              <Button
                size="small"
                type="text"
                icon={<ClearOutlined aria-hidden />}
                onClick={handleClearEphemeral}
                data-testid="btw-clear-button"
              >
                {copy.clearBtn}
              </Button>
            ) : null}
          </Space>

          <Space size={8}>
            <Text style={{ fontSize: 11, color: 'var(--acf-color-text-tertiary)' }}>
              {copy.shortcutHint}
            </Text>
            {submitting ? (
              <Button
                size="small"
                danger
                icon={<StopOutlined aria-hidden />}
                onClick={handleCancelRequest}
                data-testid="btw-cancel-button"
              >
                {copy.cancelBtn}
              </Button>
            ) : null}
            <Button
              size="small"
              type="primary"
              icon={<SendOutlined aria-hidden />}
              loading={submitting}
              disabled={!question.trim()}
              onClick={() => void handleSubmit()}
              data-testid="btw-submit-button"
            >
              {submitting ? copy.askingBtn : copy.askBtn}
            </Button>
          </Space>
        </div>
      </div>

      {/* 错误提示 */}
      {errorMsg ? (
        <Alert
          type="error"
          showIcon
          title={errorMsg}
          data-testid="btw-error-alert"
          closable
          onClose={() => setErrorMsg(null)}
        />
      ) : null}

      {/* 临时只读回答区 */}
      {currentResult ? (
        <div
          data-testid="btw-answer-panel"
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
            padding: 12,
            borderRadius: 'var(--acf-radius-md)',
            backgroundColor: 'var(--acf-color-surface-raised)',
            border: '1px solid var(--acf-color-border)',
          }}
        >
          {/* 提问回显 + 多条临时记录切换 */}
          <div
            style={{
              display: 'flex',
              alignItems: 'flex-start',
              justifyContent: 'space-between',
              gap: 8,
            }}
          >
            <Text
              strong
              style={{
                fontSize: 13,
                color: 'var(--acf-color-text)',
                wordBreak: 'break-word',
              }}
            >
              {currentResult.question}
            </Text>
            {results.length > 1 ? (
              <Space size={4} style={{ flexShrink: 0 }}>
                <Button
                  size="small"
                  type="text"
                  disabled={selectedIndex >= results.length - 1}
                  onClick={() => setSelectedIndex((idx) => Math.min(results.length - 1, idx + 1))}
                >
                  ‹
                </Button>
                <Text style={{ fontSize: 11, color: 'var(--acf-color-text-secondary)' }}>
                  {copy.historyLabel(selectedIndex, results.length)}
                </Text>
                <Button
                  size="small"
                  type="text"
                  disabled={selectedIndex <= 0}
                  onClick={() => setSelectedIndex((idx) => Math.max(0, idx - 1))}
                >
                  ›
                </Button>
              </Space>
            ) : null}
          </div>

          {/* 实时元信息：模型 / 延迟 / 上下文步数 / 复制按钮 */}
          <div
            data-testid="btw-answer-meta"
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: 6,
            }}
          >
            <Space size={[4, 4]} wrap>
              <Tag
                icon={<RobotOutlined aria-hidden />}
                style={{ marginInlineEnd: 0, fontFamily: 'var(--acf-font-family-mono)' }}
              >
                {currentResult.modelUsed || copy.fallbackModel}
              </Tag>
              {currentResult.fallbackUsed ? (
                <Tag color="gold" style={{ marginInlineEnd: 0 }}>
                  {copy.fallbackTag}
                </Tag>
              ) : null}
              <Tag icon={<ClockCircleOutlined aria-hidden />} style={{ marginInlineEnd: 0 }}>
                {formatLatencyMs(currentResult.latencyMs)}
              </Tag>
              <Tag style={{ marginInlineEnd: 0 }}>
                {copy.contextStepsBadge(currentResult.contextStepCount)}
              </Tag>
            </Space>

            <Button
              size="small"
              type="default"
              icon={copied ? <CheckOutlined aria-hidden /> : <CopyOutlined aria-hidden />}
              onClick={() => void handleCopyAnswer()}
              data-testid="btw-copy-button"
            >
              {copied ? copy.copiedBtn : copy.copyBtn}
            </Button>
          </div>

          {/* Markdown 回答正文 */}
          <div
            style={{
              maxHeight: 280,
              overflowY: 'auto',
              padding: '8px 10px',
              borderRadius: 'var(--acf-radius-sm)',
              backgroundColor: 'var(--acf-color-surface)',
              border: '1px solid var(--acf-color-border)',
            }}
          >
            <MarkdownView source={currentResult.answer} disableCollapse />
          </div>

          {/* 时间戳 */}
          {currentResult.answeredAt ? (
            <div style={{ textAlign: 'right' }}>
              <Text style={{ fontSize: 11, color: 'var(--acf-color-text-tertiary)' }}>
                {formatDateTime(currentResult.answeredAt)}
              </Text>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );

  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      trigger="click"
      placement={placement}
      content={popoverContent}
      destroyOnHidden={false}
    >
      <Tooltip title={open ? undefined : copy.triggerTooltip}>
        <Button
          size={size}
          type="text"
          icon={<QuestionCircleOutlined aria-hidden />}
          data-testid="session-btw-button"
          aria-expanded={open}
        >
          {copy.triggerLabel}
        </Button>
      </Tooltip>
    </Popover>
  );
}

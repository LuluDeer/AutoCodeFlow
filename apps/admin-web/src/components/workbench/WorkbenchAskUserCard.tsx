// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 976 > 900、PendingPromptCard@L199 函数体 458 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Button,
  Checkbox,
  Input,
  Radio,
  Space,
  Switch,
  Tag,
  Typography,
  theme,
} from 'antd';
import {
  CheckCircleFilled,
  ClockCircleOutlined,
  DownOutlined,
  QuestionCircleFilled,
  ReloadOutlined,
  SendOutlined,
  StopOutlined,
  ThunderboltOutlined,
  UpOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import {
  ASK_USER_MAX_TEXT_ANSWER_LENGTH,
  answerAskUserPrompt,
  buildInitialAskUserAnswers,
  formatAskUserAnswerSummary,
  listAskUserPrompts,
  type AnswerAskUserPromptResponse,
  type AskUserPromptStatus,
  type AskUserPromptView,
  type AskUserQuestion,
} from '../../api/askUser';
import { getErrMsg, isNotFoundError, showApiError } from '../../utils/error';
import { formatDateTime } from '../../utils/timeFormat';
import { message } from '../../utils/toast';

const { Text } = Typography;

export interface WorkbenchAskUserCardProps {
  /** 当前会话 ID；空值时不发起请求也不渲染。 */
  sessionId: string | null | undefined;
  /** 外部刷新触发令牌（例如会话状态或消息版本变化时递增/变更，自动同步提问卡）。 */
  refreshKey?: string | number | boolean;
  /** 可选静默轮询间隔（毫秒，默认 0 不轮询）。 */
  pollIntervalMs?: number;
  /** 是否展示已回答的只读留痕卡片（默认 true）。 */
  showAnsweredHistory?: boolean;
  /** 只读禁用态（如无写权限或会话已终止）。 */
  disabled?: boolean;
  /** 提交回答成功后的回调，用于通知工作台立即刷新会话状态与恢复执行流。 */
  onAnswered?: (response: AnswerAskUserPromptResponse) => void;
  className?: string;
}

interface AskUserCopy {
  statusLabel: Record<AskUserPromptStatus, string>;
  optionalTag: string;
  multiSelectHint: string;
  textPlaceholder: string;
  yesLabel: string;
  noLabel: string;
  submitAndResume: string;
  submitting: string;
  refreshTooltip: string;
  retry: string;
  loadFailed: string;
  submitFailed: string;
  answeredToastResumed: string;
  answeredToastSaved: string;
  resumedTag: string;
  answeredAtLabel: (time: string) => string;
  expiresAtLabel: (time: string) => string;
  expiredHint: string;
  questionSummary: (total: number, required: number) => string;
  requiredSingleError: (label: string) => string;
  requiredMultiError: (label: string) => string;
  requiredTextError: (label: string) => string;
  requiredBooleanError: (label: string) => string;
  textTooLongError: (max: number) => string;
  validationSummaryToast: (count: number) => string;
  showMoreHistory: (count: number) => string;
  collapseHistory: string;
  notProvided: string;
}

const ZH_COPY: AskUserCopy = {
  statusLabel: {
    pending: '等待回答',
    answered: '已回答',
    cancelled: '已取消',
    expired: '已过期',
  },
  optionalTag: '选填',
  multiSelectHint: '可多选',
  textPlaceholder: '请输入补充说明或回答内容…',
  yesLabel: '是',
  noLabel: '否',
  submitAndResume: '提交回答并继续执行',
  submitting: '提交中…',
  refreshTooltip: '刷新提问状态',
  retry: '重试',
  loadFailed: '加载交互提问失败',
  submitFailed: '提交回答失败',
  answeredToastResumed: '回答已提交，会话正在继续执行',
  answeredToastSaved: '回答已记录并冻结',
  resumedTag: '已继续执行',
  answeredAtLabel: (time) => `作答于 ${time}`,
  expiresAtLabel: (time) => `截止 ${time}`,
  expiredHint: '该提问已超过截止时间，请刷新确认最新状态。',
  questionSummary: (total, required) =>
    required > 0 ? `共 ${total} 项问题 · ${required} 项必填` : `共 ${total} 项问题`,
  requiredSingleError: (label) => `请为「${label}」选择一个选项`,
  requiredMultiError: (label) => `请为「${label}」至少选择一项`,
  requiredTextError: (label) => `请填写「${label}」`,
  requiredBooleanError: (label) => `请确认「${label}」的开关状态`,
  textTooLongError: (max) => `输入长度不能超过 ${max} 个字符`,
  validationSummaryToast: (count) => `还有 ${count} 项必填问题待完善`,
  showMoreHistory: (count) => `展开其余 ${count} 条历史已回答提问`,
  collapseHistory: '收起历史已回答提问',
  notProvided: '未填写',
};

const EN_COPY: AskUserCopy = {
  statusLabel: {
    pending: 'Awaiting Reply',
    answered: 'Answered',
    cancelled: 'Cancelled',
    expired: 'Expired',
  },
  optionalTag: 'Optional',
  multiSelectHint: 'Multi-select',
  textPlaceholder: 'Enter your response…',
  yesLabel: 'Yes',
  noLabel: 'No',
  submitAndResume: 'Submit & Resume Execution',
  submitting: 'Submitting…',
  refreshTooltip: 'Refresh prompts',
  retry: 'Retry',
  loadFailed: 'Failed to load interactive prompts',
  submitFailed: 'Failed to submit answer',
  answeredToastResumed: 'Answer submitted — resuming execution',
  answeredToastSaved: 'Answer recorded',
  resumedTag: 'Resumed',
  answeredAtLabel: (time) => `Answered ${time}`,
  expiresAtLabel: (time) => `Expires ${time}`,
  expiredHint: 'This prompt has passed its expiration time. Refresh to check the latest status.',
  questionSummary: (total, required) =>
    required > 0
      ? `${total} ${total === 1 ? 'question' : 'questions'} · ${required} required`
      : `${total} ${total === 1 ? 'question' : 'questions'}`,
  requiredSingleError: (label) => `Please select an option for "${label}"`,
  requiredMultiError: (label) => `Please select at least one option for "${label}"`,
  requiredTextError: (label) => `Please enter a response for "${label}"`,
  requiredBooleanError: (label) => `Please set a value for "${label}"`,
  textTooLongError: (max) => `Response cannot exceed ${max} characters`,
  validationSummaryToast: (count) =>
    `${count} required ${count === 1 ? 'question needs' : 'questions need'} attention`,
  showMoreHistory: (count) => `Show ${count} earlier answered ${count === 1 ? 'prompt' : 'prompts'}`,
  collapseHistory: 'Hide earlier answered prompts',
  notProvided: 'Not provided',
};

const MAX_DEFAULT_HISTORY_CARDS = 2;

function getHttpStatus(err: unknown): number | null {
  if (!err || typeof err !== 'object') return null;
  const raw = err as { __status?: unknown; response?: { status?: unknown } };
  if (typeof raw.__status === 'number') return raw.__status;
  if (typeof raw.response?.status === 'number') return raw.response.status;
  return null;
}

function isExpiredTimestamp(iso: string | null): boolean {
  if (!iso) return false;
  const ts = Date.parse(iso);
  return Number.isFinite(ts) && ts <= Date.now();
}

interface PendingPromptCardProps {
  prompt: AskUserPromptView;
  sessionId: string;
  disabled: boolean;
  copy: AskUserCopy;
  onSubmitted: (response: AnswerAskUserPromptResponse) => void;
  onConflictRefresh: () => void;
}

function PendingPromptCard({
  prompt,
  sessionId,
  disabled,
  copy,
  onSubmitted,
  onConflictRefresh,
}: PendingPromptCardProps) {
  const { token } = theme.useToken();
  const [draft, setDraft] = useState<Record<string, unknown>>(() =>
    buildInitialAskUserAnswers(prompt.questions),
  );
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // 若同一卡片对象更换为另一张卡片（不同 prompt.id），重新初始化草稿。
  const prevPromptIdRef = useRef(prompt.id);
  useEffect(() => {
    if (prevPromptIdRef.current !== prompt.id) {
      prevPromptIdRef.current = prompt.id;
      setDraft(buildInitialAskUserAnswers(prompt.questions));
      setFieldErrors({});
      setSubmitError(null);
    }
  }, [prompt.id, prompt.questions]);

  const requiredCount = useMemo(
    () => prompt.questions.filter((q) => Boolean(q.required)).length,
    [prompt.questions],
  );
  const expired = isExpiredTimestamp(prompt.expiresAt);

  const updateAnswer = useCallback((key: string, value: unknown) => {
    setDraft((prev) => ({ ...prev, [key]: value }));
    setFieldErrors((prev) => {
      if (!(key in prev)) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
    setSubmitError(null);
  }, []);

  const handleSubmit = async (): Promise<void> => {
    if (disabled || submitting) return;

    const nextErrors: Record<string, string> = {};
    const payloadAnswers: Record<string, unknown> = {};

    for (const q of prompt.questions) {
      const val = draft[q.key];
      switch (q.kind) {
        case 'single_select': {
          const str = typeof val === 'string' ? val.trim() : '';
          if (!str) {
            if (q.required) nextErrors[q.key] = copy.requiredSingleError(q.label);
          } else {
            payloadAnswers[q.key] = str;
          }
          break;
        }
        case 'multi_select': {
          const arr = Array.isArray(val)
            ? val.filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
            : [];
          if (arr.length === 0) {
            if (q.required) nextErrors[q.key] = copy.requiredMultiError(q.label);
          } else {
            payloadAnswers[q.key] = Array.from(new Set(arr));
          }
          break;
        }
        case 'boolean': {
          if (typeof val !== 'boolean') {
            if (q.required) nextErrors[q.key] = copy.requiredBooleanError(q.label);
          } else {
            payloadAnswers[q.key] = val;
          }
          break;
        }
        case 'text': {
          const str = typeof val === 'string' ? val.trim() : '';
          if (!str) {
            if (q.required) nextErrors[q.key] = copy.requiredTextError(q.label);
          } else if (str.length > ASK_USER_MAX_TEXT_ANSWER_LENGTH) {
            nextErrors[q.key] = copy.textTooLongError(ASK_USER_MAX_TEXT_ANSWER_LENGTH);
          } else {
            payloadAnswers[q.key] = str;
          }
          break;
        }
      }
    }

    const errorCount = Object.keys(nextErrors).length;
    if (errorCount > 0) {
      setFieldErrors(nextErrors);
      message.warning(copy.validationSummaryToast(errorCount));
      return;
    }

    setSubmitting(true);
    setSubmitError(null);
    try {
      const res = await answerAskUserPrompt(sessionId, prompt.id, {
        answers: payloadAnswers,
        resume: true,
      });
      message.success(
        res.resumed ? copy.answeredToastResumed : copy.answeredToastSaved,
      );
      onSubmitted(res);
    } catch (err) {
      const status = getHttpStatus(err);
      if (status === 409) {
        onConflictRefresh();
      }
      setSubmitError(getErrMsg(err, copy.submitFailed));
      showApiError(err, copy.submitFailed);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      data-testid={`workbench-ask-user-card-${prompt.id}`}
      data-ask-user-status="pending"
      style={{
        background: token.colorBgContainer,
        border: `1px solid ${token.colorPrimaryBorder}`,
        borderLeft: `4px solid ${token.colorPrimary}`,
        borderRadius: token.borderRadiusLG,
        padding: '14px 16px',
        boxShadow: token.boxShadowTertiary,
      }}
    >
      {/* 卡片头部 */}
      <div
        style={{
          display: 'flex',
          alignItems: 'flex-start',
          justifyContent: 'space-between',
          gap: 12,
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
          <QuestionCircleFilled
            style={{ color: token.colorPrimary, fontSize: 16, flexShrink: 0 }}
            aria-hidden
          />
          <Text strong style={{ fontSize: 14, color: token.colorTextHeading }}>
            {prompt.title}
          </Text>
          <Tag color="processing" style={{ marginInlineEnd: 0 }}>
            {copy.statusLabel.pending}
          </Tag>
        </div>

        {prompt.expiresAt ? (
          <Tag
            icon={<ClockCircleOutlined />}
            color={expired ? 'error' : 'default'}
            style={{ marginInlineEnd: 0, fontSize: 12 }}
          >
            {copy.expiresAtLabel(formatDateTime(prompt.expiresAt))}
          </Tag>
        ) : null}
      </div>

      {prompt.description ? (
        <div
          style={{
            marginTop: 6,
            fontSize: 13,
            lineHeight: 1.55,
            color: token.colorTextSecondary,
          }}
        >
          {prompt.description}
        </div>
      ) : null}

      {expired ? (
        <Alert
          type="warning"
          showIcon
          title={copy.expiredHint}
          style={{ marginTop: 10 }}
        />
      ) : null}

      {/* 问题列表 */}
      <div
        style={{
          marginTop: 14,
          display: 'flex',
          flexDirection: 'column',
          gap: 14,
        }}
      >
        {prompt.questions.map((question) => {
          const errMsg = fieldErrors[question.key];
          const val = draft[question.key];
          return (
            <div
              key={question.key}
              data-testid={`ask-user-question-${question.key}`}
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  flexWrap: 'wrap',
                }}
              >
                <Text strong style={{ fontSize: 13, color: token.colorText }}>
                  {question.required ? (
                    <span
                      style={{ color: token.colorError, marginRight: 4 }}
                      aria-hidden="true"
                    >
                      *
                    </span>
                  ) : null}
                  {question.label}
                </Text>
                {!question.required ? (
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    ({copy.optionalTag})
                  </Text>
                ) : null}
                {question.kind === 'multi_select' ? (
                  <Tag style={{ marginInlineEnd: 0, fontSize: 11 }}>
                    {copy.multiSelectHint}
                  </Tag>
                ) : null}
              </div>

              {question.kind === 'single_select' ? (
                <Radio.Group
                  value={typeof val === 'string' ? val : undefined}
                  disabled={disabled || submitting}
                  onChange={(e) => updateAnswer(question.key, e.target.value)}
                  style={{ width: '100%' }}
                >
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {(question.options ?? []).map((opt) => {
                      const selected = val === opt.value;
                      return (
                        <div
                          key={opt.value}
                          style={{
                            border: `1px solid ${
                              selected
                                ? token.colorPrimary
                                : errMsg
                                  ? token.colorErrorBorder
                                  : token.colorBorderSecondary
                            }`,
                            background: selected
                              ? token.colorPrimaryBg
                              : token.colorFillAlter,
                            borderRadius: token.borderRadius,
                            transition: 'border-color 0.15s, background-color 0.15s',
                          }}
                        >
                          <Radio
                            value={opt.value}
                            style={{
                              width: '100%',
                              alignItems: 'flex-start',
                              padding: '8px 12px',
                              marginInlineEnd: 0,
                            }}
                          >
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                              <span
                                style={{
                                  fontWeight: selected ? 600 : 500,
                                  color: token.colorText,
                                  fontSize: 13,
                                }}
                              >
                                {opt.label}
                              </span>
                              {opt.description ? (
                                <span
                                  style={{
                                    fontSize: 12,
                                    color: token.colorTextSecondary,
                                    lineHeight: 1.45,
                                  }}
                                >
                                  {opt.description}
                                </span>
                              ) : null}
                            </div>
                          </Radio>
                        </div>
                      );
                    })}
                  </div>
                </Radio.Group>
              ) : null}

              {question.kind === 'multi_select' ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {(question.options ?? []).map((opt) => {
                    const currentArr = Array.isArray(val) ? (val as string[]) : [];
                    const checked = currentArr.includes(opt.value);
                    const toggle = () => {
                      if (disabled || submitting) return;
                      const next = checked
                        ? currentArr.filter((v) => v !== opt.value)
                        : [...currentArr, opt.value];
                      updateAnswer(question.key, next);
                    };
                    return (
                      <div
                        key={opt.value}
                        style={{
                          border: `1px solid ${
                            checked
                              ? token.colorPrimary
                              : errMsg
                                ? token.colorErrorBorder
                                : token.colorBorderSecondary
                          }`,
                          background: checked
                            ? token.colorPrimaryBg
                            : token.colorFillAlter,
                          borderRadius: token.borderRadius,
                          transition: 'border-color 0.15s, background-color 0.15s',
                        }}
                      >
                        <Checkbox
                          checked={checked}
                          disabled={disabled || submitting}
                          onChange={toggle}
                          style={{
                            width: '100%',
                            alignItems: 'flex-start',
                            padding: '8px 12px',
                            marginInlineStart: 0,
                          }}
                        >
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                            <span
                              style={{
                                fontWeight: checked ? 600 : 500,
                                color: token.colorText,
                                fontSize: 13,
                              }}
                            >
                              {opt.label}
                            </span>
                            {opt.description ? (
                              <span
                                style={{
                                  fontSize: 12,
                                  color: token.colorTextSecondary,
                                  lineHeight: 1.45,
                                }}
                              >
                                {opt.description}
                              </span>
                            ) : null}
                          </div>
                        </Checkbox>
                      </div>
                    );
                  })}
                </div>
              ) : null}

              {question.kind === 'boolean' ? (
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <Switch
                    checked={Boolean(val)}
                    disabled={disabled || submitting}
                    checkedChildren={copy.yesLabel}
                    unCheckedChildren={copy.noLabel}
                    onChange={(checked) => updateAnswer(question.key, checked)}
                  />
                  <Text style={{ fontSize: 13, color: token.colorTextSecondary }}>
                    {val ? copy.yesLabel : copy.noLabel}
                  </Text>
                </div>
              ) : null}

              {question.kind === 'text' ? (
                <Input
                  value={typeof val === 'string' ? val : ''}
                  disabled={disabled || submitting}
                  status={errMsg ? 'error' : undefined}
                  maxLength={ASK_USER_MAX_TEXT_ANSWER_LENGTH}
                  showCount
                  allowClear
                  placeholder={copy.textPlaceholder}
                  onChange={(e) => updateAnswer(question.key, e.target.value)}
                />
              ) : null}

              {errMsg ? (
                <div
                  role="alert"
                  style={{ fontSize: 12, color: token.colorError, lineHeight: 1.4 }}
                >
                  {errMsg}
                </div>
              ) : null}
            </div>
          );
        })}
      </div>

      {submitError ? (
        <Alert
          type="error"
          showIcon
          title={submitError}
          style={{ marginTop: 12 }}
        />
      ) : null}

      {/* 卡片底栏 */}
      <div
        style={{
          marginTop: 14,
          paddingTop: 12,
          borderTop: `1px solid ${token.colorBorderSecondary}`,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
          flexWrap: 'wrap',
        }}
      >
        <Text type="secondary" style={{ fontSize: 12 }}>
          {copy.questionSummary(prompt.questions.length, requiredCount)}
        </Text>

        <Button
          type="primary"
          icon={<SendOutlined />}
          loading={submitting}
          disabled={disabled || submitting}
          data-testid={`workbench-ask-user-submit-${prompt.id}`}
          onClick={() => void handleSubmit()}
        >
          {submitting ? copy.submitting : copy.submitAndResume}
        </Button>
      </div>
    </div>
  );
}

interface ReadonlyPromptCardProps {
  prompt: AskUserPromptView;
  justResumed: boolean;
  isEn: boolean;
  copy: AskUserCopy;
}

function renderFrozenAnswerValue(
  question: AskUserQuestion,
  rawValue: unknown,
  isEn: boolean,
  copy: AskUserCopy,
  secondaryColor: string,
) {
  if (rawValue === undefined || rawValue === null) {
    return (
      <Text style={{ fontSize: 13, color: secondaryColor }}>{copy.notProvided}</Text>
    );
  }
  if (question.kind === 'single_select' && typeof rawValue === 'string') {
    const opt = question.options?.find((o) => o.value === rawValue);
    return (
      <Tag color="blue" style={{ marginInlineEnd: 0 }}>
        {opt ? opt.label : rawValue}
      </Tag>
    );
  }
  if (question.kind === 'multi_select' && Array.isArray(rawValue)) {
    if (rawValue.length === 0) {
      return (
        <Text style={{ fontSize: 13, color: secondaryColor }}>{copy.notProvided}</Text>
      );
    }
    return (
      <Space size={[4, 4]} wrap>
        {rawValue.map((item) => {
          const val = String(item);
          const opt = question.options?.find((o) => o.value === val);
          return (
            <Tag key={val} color="blue" style={{ marginInlineEnd: 0 }}>
              {opt ? opt.label : val}
            </Tag>
          );
        })}
      </Space>
    );
  }
  if (question.kind === 'boolean' && typeof rawValue === 'boolean') {
    return (
      <Tag color={rawValue ? 'success' : 'default'} style={{ marginInlineEnd: 0 }}>
        {rawValue ? copy.yesLabel : copy.noLabel}
      </Tag>
    );
  }
  return (
    <Text style={{ fontSize: 13, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
      {formatAskUserAnswerSummary(question, rawValue, isEn)}
    </Text>
  );
}

function ReadonlyPromptCard({
  prompt,
  justResumed,
  isEn,
  copy,
}: ReadonlyPromptCardProps) {
  const { token } = theme.useToken();
  const isAnswered = prompt.status === 'answered';
  const accentColor = isAnswered ? token.colorSuccess : token.colorTextQuaternary;

  return (
    <div
      data-testid={`workbench-ask-user-answered-${prompt.id}`}
      data-ask-user-status={prompt.status}
      style={{
        background: token.colorFillQuaternary,
        border: `1px solid ${token.colorBorderSecondary}`,
        borderLeft: `3px solid ${accentColor}`,
        borderRadius: token.borderRadiusLG,
        padding: '12px 14px',
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
          {isAnswered ? (
            <CheckCircleFilled
              style={{ color: token.colorSuccess, fontSize: 15, flexShrink: 0 }}
              aria-hidden
            />
          ) : (
            <StopOutlined
              style={{ color: token.colorTextQuaternary, fontSize: 15, flexShrink: 0 }}
              aria-hidden
            />
          )}
          <Text strong style={{ fontSize: 13, color: token.colorText }}>
            {prompt.title}
          </Text>
          <Tag
            color={isAnswered ? 'success' : 'default'}
            style={{ marginInlineEnd: 0 }}
          >
            {copy.statusLabel[prompt.status]}
          </Tag>
          {justResumed ? (
            <Tag
              icon={<ThunderboltOutlined />}
              color="processing"
              style={{ marginInlineEnd: 0 }}
            >
              {copy.resumedTag}
            </Tag>
          ) : null}
        </div>

        {prompt.answeredAt ? (
          <Text type="secondary" style={{ fontSize: 12 }}>
            {copy.answeredAtLabel(formatDateTime(prompt.answeredAt))}
          </Text>
        ) : null}
      </div>

      {isAnswered ? (
        <div
          style={{
            marginTop: 10,
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
            paddingTop: 8,
            borderTop: `1px dashed ${token.colorBorderSecondary}`,
          }}
        >
          {prompt.questions.map((question) => (
            <div
              key={question.key}
              style={{
                display: 'flex',
                alignItems: 'baseline',
                justifyContent: 'space-between',
                gap: 12,
                flexWrap: 'wrap',
              }}
            >
              <Text
                type="secondary"
                style={{ fontSize: 12, flexShrink: 0 }}
              >
                {question.label}
              </Text>
              <div style={{ textAlign: 'right', maxWidth: '100%' }}>
                {renderFrozenAnswerValue(
                  question,
                  prompt.answers?.[question.key],
                  isEn,
                  copy,
                  token.colorTextTertiary,
                )}
              </div>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export default function WorkbenchAskUserCard({
  sessionId,
  refreshKey,
  pollIntervalMs = 0,
  showAnsweredHistory = true,
  disabled = false,
  onAnswered,
  className,
}: WorkbenchAskUserCardProps) {
  const { i18n } = useTranslation();
  const isEn = (i18n.language || 'zh').toLowerCase().startsWith('en');
  const copy = isEn ? EN_COPY : ZH_COPY;

  const normalizedSessionId = sessionId?.trim() || '';
  const [items, setItems] = useState<AskUserPromptView[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [justAnsweredResumed, setJustAnsweredResumed] = useState<Record<string, boolean>>({});
  const [historyExpanded, setHistoryExpanded] = useState(false);

  const abortRef = useRef<AbortController | null>(null);

  const loadPrompts = useCallback(
    async (sid: string, options?: { manual?: boolean }) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      if (options?.manual) setRefreshing(true);
      try {
        const res = await listAskUserPrompts(sid, undefined, controller.signal);
        if (controller.signal.aborted) return;
        setItems(Array.isArray(res.items) ? res.items : []);
        setLoadError(null);
      } catch (err) {
        if (controller.signal.aborted) return;
        // 404（新会话尚未落库或无权限）静默不喧宾夺主；仅真实异常提示可重试
        if (isNotFoundError(err)) {
          setItems([]);
          setLoadError(null);
          return;
        }
        setLoadError(getErrMsg(err, copy.loadFailed));
      } finally {
        if (!controller.signal.aborted && options?.manual) {
          setRefreshing(false);
        }
      }
    },
    [copy.loadFailed],
  );

  // 切换会话时重置本地状态并重新拉取
  useEffect(() => {
    setItems([]);
    setLoadError(null);
    setJustAnsweredResumed({});
    setHistoryExpanded(false);

    if (!normalizedSessionId) {
      abortRef.current?.abort();
      return;
    }

    void loadPrompts(normalizedSessionId);
    return () => {
      abortRef.current?.abort();
    };
  }, [normalizedSessionId, loadPrompts]);

  // 外部 refreshKey 变更时同步刷新
  const lastRefreshKeyRef = useRef(refreshKey);
  useEffect(() => {
    if (lastRefreshKeyRef.current === refreshKey) return;
    lastRefreshKeyRef.current = refreshKey;
    if (!normalizedSessionId) return;
    void loadPrompts(normalizedSessionId);
  }, [refreshKey, normalizedSessionId, loadPrompts]);

  // 可选轮询（页面隐藏时暂停）
  useEffect(() => {
    if (!normalizedSessionId || pollIntervalMs <= 0) return;
    const timer = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        return;
      }
      void loadPrompts(normalizedSessionId);
    }, pollIntervalMs);
    return () => window.clearInterval(timer);
  }, [normalizedSessionId, pollIntervalMs, loadPrompts]);

  const handleSubmitted = useCallback(
    (response: AnswerAskUserPromptResponse) => {
      setItems((prev) => {
        const exists = prev.some((item) => item.id === response.prompt.id);
        if (!exists) return [response.prompt, ...prev];
        return prev.map((item) =>
          item.id === response.prompt.id ? response.prompt : item,
        );
      });
      setJustAnsweredResumed((prev) => ({
        ...prev,
        [response.prompt.id]: response.resumed,
      }));
      onAnswered?.(response);
    },
    [onAnswered],
  );

  const pendingPrompts = useMemo(
    () => items.filter((item) => item.status === 'pending'),
    [items],
  );

  const readonlyPrompts = useMemo(() => {
    if (!showAnsweredHistory) {
      // 即使关闭历史展示，刚在当前视图作答完毕的卡片也应立刻转为只读留痕卡
      return items.filter(
        (item) => item.status !== 'pending' && item.id in justAnsweredResumed,
      );
    }
    return items.filter(
      (item) =>
        item.status === 'answered' ||
        (item.status !== 'pending' && item.id in justAnsweredResumed),
    );
  }, [items, showAnsweredHistory, justAnsweredResumed]);

  if (!normalizedSessionId) return null;

  if (loadError && items.length === 0) {
    return (
      <div className={className} data-testid="workbench-ask-user-error" style={{ margin: '10px 0' }}>
        <Alert
          type="error"
          showIcon
          title={copy.loadFailed}
          description={loadError}
          action={
            <Button
              size="small"
              icon={<ReloadOutlined />}
              loading={refreshing}
              onClick={() => void loadPrompts(normalizedSessionId, { manual: true })}
            >
              {copy.retry}
            </Button>
          }
        />
      </div>
    );
  }

  if (pendingPrompts.length === 0 && readonlyPrompts.length === 0) {
    return null;
  }

  // 刚作答的卡片永远保持展开；其余历史已答卡默认展示前 MAX_DEFAULT_HISTORY_CARDS 条，超出折叠
  const pinnedReadonly = readonlyPrompts.filter((p) => p.id in justAnsweredResumed);
  const olderReadonly = readonlyPrompts.filter((p) => !(p.id in justAnsweredResumed));
  const visibleOlder = historyExpanded
    ? olderReadonly
    : olderReadonly.slice(0, MAX_DEFAULT_HISTORY_CARDS);
  const hiddenCount = Math.max(0, olderReadonly.length - visibleOlder.length);

  return (
    <div
      className={className}
      data-testid="workbench-ask-user-list"
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
        margin: '10px 0',
      }}
    >
      {pendingPrompts.map((prompt) => (
        <PendingPromptCard
          key={prompt.id}
          prompt={prompt}
          sessionId={normalizedSessionId}
          disabled={disabled}
          copy={copy}
          onSubmitted={handleSubmitted}
          onConflictRefresh={() => void loadPrompts(normalizedSessionId, { manual: true })}
        />
      ))}

      {pinnedReadonly.map((prompt) => (
        <ReadonlyPromptCard
          key={prompt.id}
          prompt={prompt}
          justResumed={Boolean(justAnsweredResumed[prompt.id])}
          isEn={isEn}
          copy={copy}
        />
      ))}

      {visibleOlder.map((prompt) => (
        <ReadonlyPromptCard
          key={prompt.id}
          prompt={prompt}
          justResumed={false}
          isEn={isEn}
          copy={copy}
        />
      ))}

      {olderReadonly.length > MAX_DEFAULT_HISTORY_CARDS ? (
        <div>
          <Button
            type="link"
            size="small"
            icon={historyExpanded ? <UpOutlined /> : <DownOutlined />}
            style={{ paddingInline: 0 }}
            onClick={() => setHistoryExpanded((v) => !v)}
          >
            {historyExpanded ? copy.collapseHistory : copy.showMoreHistory(hiddenCount)}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

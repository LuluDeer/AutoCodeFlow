/**
 * W46-7 · 工作台助手消息底部「👍 认可 / 👎 纠正并提炼经验」微组件。
 *
 * 对接 `POST /api/memory-governance/session-feedback`：
 *  - 点击「👍 认可」立即上报正向反馈；
 *  - 点击「👎 纠正并提炼经验」展开轻量内联纠偏输入框，提交后若成功提炼出待审经验
 *    （`extractedMemoryId` 非空），立即弹出绿色提示告知已送入记忆审阅队列；
 *  - 若命中「按源遗忘」排除闸门（`excludedByForgetGate`），清晰提示已记录反馈但跳过经验提炼。
 */
import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties, KeyboardEvent } from 'react';
import { Alert, Button, Input, Space, Tag, Tooltip, Typography, theme } from 'antd';
import {
  CheckCircleFilled,
  CopyOutlined,
  DislikeFilled,
  DislikeOutlined,
  LikeFilled,
  LikeOutlined,
  SendOutlined,
  StopOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import {
  CORRECTION_TEXT_MAX_LENGTH,
  submitSessionFeedback,
  type SessionFeedbackRating,
  type SessionFeedbackReflectResult,
} from '../../api/memoryAssetBridge';
import { copyText } from '../../utils/clipboard';
import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';

const { Text } = Typography;

export interface SessionFeedbackButtonProps {
  /** 目标会话 ID（UUID）。 */
  sessionId: string;
  /** 被反馈的助手消息轮次序号（从 0 起，可选）。 */
  turnSeq?: number;
  /** 关联数字员工 ID（可选；省略时后端自动从会话上下文解析）。 */
  employeeId?: string;
  /** 初始已选评分（可选）。 */
  initialRating?: SessionFeedbackRating | null;
  /** 是否禁用交互。 */
  disabled?: boolean;
  /** 按钮尺寸，默认 `'small'` 以贴合对话消息底部。 */
  size?: 'small' | 'middle';
  /** 提交成功回调。 */
  onSubmitted?: (result: SessionFeedbackReflectResult) => void;
  className?: string;
  style?: CSSProperties;
}

interface CopyBundle {
  groupAria: string;
  upLabel: string;
  upDoneLabel: string;
  downLabel: string;
  downDoneLabel: string;
  correctionTitle: string;
  correctionPlaceholder: string;
  correctionHint: string;
  shortcutHint: string;
  cancel: string;
  submitAndExtract: string;
  submitFeedbackOnly: string;
  toastUpSuccess: string;
  toastDownSavedOnly: string;
  toastExtractedSuccess: string;
  toastForgetGateSkipped: string;
  toastMissingEmployee: string;
  bannerExtractedTitle: string;
  bannerExtractedDesc: string;
  bannerForgetGateTitle: string;
  bannerForgetGateDesc: string;
  bannerMissingEmployeeTitle: string;
  copyMemoryId: string;
  copied: string;
  copyFailed: string;
}

const COPY: Record<'zh' | 'en', CopyBundle> = {
  zh: {
    groupAria: '助手回复反馈与经验提炼',
    upLabel: '认可',
    upDoneLabel: '已认可',
    downLabel: '纠正并提炼经验',
    downDoneLabel: '已纠偏',
    correctionTitle: '纠偏说明（自动提炼待审经验）',
    correctionPlaceholder: '描述期望做法、遗漏前提或纠偏要点；提交后将自动提炼待审经验送入记忆审阅队列…',
    correctionHint: '填写纠偏内容将自动生成待审经验候选，经管理员审阅后沉淀复用',
    shortcutHint: 'Ctrl / ⌘ + Enter 快速提交',
    cancel: '取消',
    submitAndExtract: '提交并提炼经验',
    submitFeedbackOnly: '仅提交反馈',
    toastUpSuccess: '已记录正向认可反馈',
    toastDownSavedOnly: '纠偏反馈已记录',
    toastExtractedSuccess: '纠偏反馈已提交，已自动提炼待审经验并送入记忆审阅队列！',
    toastForgetGateSkipped: '反馈已记录；该会话已命中「按源遗忘」闸门，已跳过自动经验提炼',
    toastMissingEmployee: '反馈已记录；当前会话未关联数字员工，暂未自动提炼待审经验',
    bannerExtractedTitle: '已提炼待审经验并送入记忆审阅队列',
    bannerExtractedDesc: '管理员可在「记忆治理 → 待审经验」中审阅并升格为知识库或 SOP 修订建议。',
    bannerForgetGateTitle: '反馈已记录（按源遗忘闸门已拦截经验提炼）',
    bannerForgetGateDesc: '该会话已配置按源遗忘排除策略，不会自动写入经验记忆库。',
    bannerMissingEmployeeTitle: '反馈已记录（会话未绑定数字员工上下文，未提炼待审经验）',
    copyMemoryId: '复制待审记忆 ID',
    copied: '已复制记忆 ID',
    copyFailed: '复制失败，请手动选中复制',
  },
  en: {
    groupAria: 'Assistant response feedback and experience extraction',
    upLabel: 'Helpful',
    upDoneLabel: 'Helpful',
    downLabel: 'Correct & extract',
    downDoneLabel: 'Corrected',
    correctionTitle: 'Correction note (auto-extracts pending experience)',
    correctionPlaceholder:
      'Describe the expected approach or what went wrong; an experience candidate will be queued for memory review…',
    correctionHint:
      'Adding correction details automatically extracts a pending experience for admin review',
    shortcutHint: 'Ctrl / ⌘ + Enter to submit',
    cancel: 'Cancel',
    submitAndExtract: 'Submit & extract',
    submitFeedbackOnly: 'Submit feedback',
    toastUpSuccess: 'Positive feedback recorded',
    toastDownSavedOnly: 'Feedback recorded',
    toastExtractedSuccess:
      'Correction submitted — a pending experience has been extracted and sent to the memory review queue!',
    toastForgetGateSkipped:
      'Feedback saved, but this session hit the source-forget gate — automatic memory extraction was skipped.',
    toastMissingEmployee:
      'Feedback saved; no digital employee context is linked to this session, so extraction was skipped.',
    bannerExtractedTitle: 'Pending experience extracted and queued for review',
    bannerExtractedDesc:
      'Admins can review it under Memory Governance → Pending Review and promote it to KB or SOP proposals.',
    bannerForgetGateTitle: 'Feedback recorded (blocked by source-forget gate)',
    bannerForgetGateDesc:
      'This session is excluded from memory ingestion, so automatic experience extraction was skipped.',
    bannerMissingEmployeeTitle:
      'Feedback recorded (no digital employee context attached; extraction skipped)',
    copyMemoryId: 'Copy pending memory ID',
    copied: 'Memory ID copied',
    copyFailed: 'Copy failed',
  },
};

function shortId(id: string): string {
  return id.length > 12 ? `${id.slice(0, 8)}…` : id;
}

export function SessionFeedbackButton({
  sessionId,
  turnSeq,
  employeeId,
  initialRating = null,
  disabled = false,
  size = 'small',
  onSubmitted,
  className,
  style,
}: SessionFeedbackButtonProps) {
  const { i18n } = useTranslation();
  const { token } = theme.useToken();
  const isZh = (i18n.resolvedLanguage ?? i18n.language ?? 'zh').toLowerCase().startsWith('zh');
  const copy = isZh ? COPY.zh : COPY.en;

  const [selectedRating, setSelectedRating] = useState<SessionFeedbackRating | null>(initialRating);
  const [composerOpen, setComposerOpen] = useState(false);
  const [correctionText, setCorrectionText] = useState('');
  const [submittingRating, setSubmittingRating] = useState<SessionFeedbackRating | null>(null);
  const [lastResult, setLastResult] = useState<SessionFeedbackReflectResult | null>(null);
  const correctionTrigger = useRef<HTMLButtonElement>(null);
  const restoreTriggerFocus = useRef(false);
  const closeCorrection = useCallback(() => {
    restoreTriggerFocus.current = true;
    setComposerOpen(false);
  }, []);
  useLayoutEffect(() => {
    if (composerOpen || !restoreTriggerFocus.current) return;
    restoreTriggerFocus.current = false;
    correctionTrigger.current?.focus();
  }, [composerOpen]);

  const busy = submittingRating !== null;

  const notifyOutcome = useCallback(
    (result: SessionFeedbackReflectResult, rating: SessionFeedbackRating) => {
      if (result.extractedMemoryId) {
        message.success(copy.toastExtractedSuccess, 5);
        return;
      }
      if (result.excludedByForgetGate) {
        message.warning(copy.toastForgetGateSkipped, 5);
        return;
      }
      if (result.extractionSkippedReason === 'missing_employee_context') {
        message.info(copy.toastMissingEmployee, 4);
        return;
      }
      message.success(rating === 'up' ? copy.toastUpSuccess : copy.toastDownSavedOnly, 3);
    },
    [copy],
  );

  const handleThumbUp = useCallback(async () => {
    if (disabled || busy) return;
    setSubmittingRating('up');
    try {
      const res = await submitSessionFeedback({
        sessionId,
        ...(typeof turnSeq === 'number' ? { turnSeq } : {}),
        rating: 'up',
        ...(employeeId ? { employeeId } : {}),
      });
      setSelectedRating('up');
      setComposerOpen(false);
      setLastResult(res);
      notifyOutcome(res, 'up');
      onSubmitted?.(res);
    } catch (err) {
      showApiError(err);
    } finally {
      setSubmittingRating(null);
    }
  }, [disabled, busy, sessionId, turnSeq, employeeId, notifyOutcome, onSubmitted]);

  const handleToggleDown = useCallback(() => {
    if (disabled || busy) return;
    setComposerOpen((prev) => !prev);
  }, [disabled, busy]);

  const handleSubmitCorrection = useCallback(async () => {
    if (disabled || busy) return;
    const trimmed = correctionText.trim();
    setSubmittingRating('down');
    try {
      const res = await submitSessionFeedback({
        sessionId,
        ...(typeof turnSeq === 'number' ? { turnSeq } : {}),
        rating: 'down',
        ...(trimmed ? { correctionText: trimmed } : {}),
        ...(employeeId ? { employeeId } : {}),
      });
      setSelectedRating('down');
      setLastResult(res);
      setComposerOpen(false);
      setCorrectionText('');
      notifyOutcome(res, 'down');
      onSubmitted?.(res);
    } catch (err) {
      showApiError(err);
    } finally {
      setSubmittingRating(null);
    }
  }, [disabled, busy, correctionText, sessionId, turnSeq, employeeId, notifyOutcome, onSubmitted]);

  const handleTextareaKeyDown = useCallback(
    (e: KeyboardEvent<HTMLTextAreaElement>) => {
      if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229 || e.repeat) return;
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        void handleSubmitCorrection();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeCorrection();
      }
    },
    [closeCorrection, handleSubmitCorrection],
  );

  const handleCopyMemoryId = useCallback(
    async (memoryId: string) => {
      const ok = await copyText(memoryId);
      if (ok) message.success(copy.copied);
      else message.error(copy.copyFailed);
    },
    [copy.copied, copy.copyFailed],
  );

  const hasCorrection = correctionText.trim().length > 0;
  const isUpActive = selectedRating === 'up';
  const isDownActive = selectedRating === 'down' || composerOpen;
  const upLabel = isUpActive ? copy.upDoneLabel : copy.upLabel;
  const downLabel = selectedRating === 'down' && !composerOpen ? copy.downDoneLabel : copy.downLabel;

  return (
    <div
      className={className}
      style={style}
      data-testid="session-feedback-control"
    >
      <div
        role="group"
        aria-label={copy.groupAria}
        style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}
      >
        <Button
          size={size}
          aria-label={upLabel}
          title={upLabel}
          aria-pressed={isUpActive}
          type={isUpActive ? 'primary' : 'text'}
          ghost={isUpActive}
          icon={isUpActive ? <LikeFilled /> : <LikeOutlined />}
          loading={submittingRating === 'up'}
          disabled={disabled || submittingRating === 'down'}
          onClick={() => void handleThumbUp()}
          data-testid="session-feedback-up"
          style={{
            color: isUpActive ? token.colorSuccess : token.colorTextSecondary,
            borderColor: isUpActive ? token.colorSuccessBorder : undefined,
          }}
        >
          <span className="wb-ux-feedback-label">{upLabel}</span>
        </Button>

        <Button
          ref={correctionTrigger}
          aria-label={downLabel}
          title={downLabel}
          aria-pressed={selectedRating === 'down'}
          size={size}
          type={isDownActive ? 'default' : 'text'}
          icon={selectedRating === 'down' ? <DislikeFilled /> : <DislikeOutlined />}
          disabled={disabled || busy}
          aria-expanded={composerOpen}
          onClick={handleToggleDown}
          data-testid="session-feedback-down"
          style={{
            color: isDownActive ? token.colorWarningText : token.colorTextSecondary,
            borderColor: isDownActive ? token.colorWarningBorder : undefined,
            background: isDownActive ? token.colorWarningBg : undefined,
          }}
        >
          <span className="wb-ux-feedback-label">{downLabel}</span>
        </Button>
      </div>

      {composerOpen ? (
        <div
          data-testid="session-feedback-composer"
          style={{
            border: `1px solid ${token.colorBorderSecondary}`,
            background: token.colorBgElevated,
            borderRadius: token.borderRadius,
            padding: 10,
            maxWidth: 560,
          }}
        >
          <Space orientation="vertical" size={8} style={{ width: '100%' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 4 }}>
              <Text strong style={{ fontSize: 12 }}>
                {copy.correctionTitle}
              </Text>
              <Text type="secondary" style={{ fontSize: 11 }}>
                {copy.shortcutHint}
              </Text>
            </div>

            <Input.TextArea
              autoFocus
              aria-label={copy.correctionTitle}
              value={correctionText}
              onChange={(e) => setCorrectionText(e.target.value)}
              onKeyDown={handleTextareaKeyDown}
              autoSize={{ minRows: 2, maxRows: 5 }}
              maxLength={CORRECTION_TEXT_MAX_LENGTH}
              showCount
              placeholder={copy.correctionPlaceholder}
              disabled={busy}
              data-testid="session-feedback-input"
            />

            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: 8,
                paddingTop: 2,
              }}
            >
              <Text type="secondary" style={{ fontSize: 12 }}>
                {copy.correctionHint}
              </Text>
              <Space size={6} wrap>
                <Button
                  size="small"
                  disabled={busy}
                  onClick={closeCorrection}
                  data-testid="session-feedback-cancel"
                >
                  {copy.cancel}
                </Button>
                <Button
                  size="small"
                  type="primary"
                  icon={<SendOutlined />}
                  loading={submittingRating === 'down'}
                  onClick={() => void handleSubmitCorrection()}
                  data-testid="session-feedback-submit"
                >
                  {hasCorrection ? copy.submitAndExtract : copy.submitFeedbackOnly}
                </Button>
              </Space>
            </div>
          </Space>
        </div>
      ) : null}

      {lastResult?.extractedMemoryId ? (
        <Alert
          type="success"
          showIcon
          icon={<CheckCircleFilled />}
          data-testid="session-feedback-extracted-banner"
          style={{ maxWidth: 560 }}
          title={
            <Space size={6} wrap>
              <span>{copy.bannerExtractedTitle}</span>
              <Tooltip title={`${copy.copyMemoryId}: ${lastResult.extractedMemoryId}`}>
                <Tag
                  color="success"
                  icon={<CopyOutlined />}
                  style={{ cursor: 'pointer', marginInlineEnd: 0 }}
                  onClick={() => void handleCopyMemoryId(lastResult.extractedMemoryId!)}
                >
                  {shortId(lastResult.extractedMemoryId)}
                </Tag>
              </Tooltip>
            </Space>
          }
          description={copy.bannerExtractedDesc}
        />
      ) : lastResult?.excludedByForgetGate ? (
        <Alert
          type="warning"
          showIcon
          icon={<StopOutlined />}
          data-testid="session-feedback-forget-gate-banner"
          style={{ maxWidth: 560 }}
          title={copy.bannerForgetGateTitle}
          description={copy.bannerForgetGateDesc}
        />
      ) : lastResult?.extractionSkippedReason === 'missing_employee_context' ? (
        <Alert
          type="info"
          showIcon
          data-testid="session-feedback-missing-employee-banner"
          style={{ maxWidth: 560 }}
          title={copy.bannerMissingEmployeeTitle}
        />
      ) : null}
    </div>
  );
}

export default SessionFeedbackButton;

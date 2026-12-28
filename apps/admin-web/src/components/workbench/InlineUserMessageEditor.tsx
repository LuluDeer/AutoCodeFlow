/**
 * Wave 57 工作台「用户消息行内编辑并分叉」编辑器
 * （对接 BE-12 `POST /api/agent/plan-crew/sessions/:sessionId/edit-fork`）。
 *
 * 能力边界：
 * - 就地展开在任意用户消息气泡内，顶部以清晰横幅 upfront 告知：
 *   「保存将开启全新分支 · 原会话上的 N 条后续回复将完整保留」；
 * - 支持 `Cmd/Ctrl+Enter` 提交分叉、`Escape` 取消编辑（完整守卫 CJK IME 组合态）；
 * - 校验空白正文与 32,000 字符上限，严格遵循 BE-12 白名单请求体；
 * - 提交失败时保留用户草稿并内联展示错误，可一键重试；成功后回调 `onForked(forkedSessionId, res)`。
 */
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react';
import { Alert, Button } from 'antd';
import {
  BranchesOutlined,
  CloseOutlined,
  EditOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { editAndForkSession } from '../../api/sessionQuery';
import { isMacPlatform } from '../../layouts/shortcut-hint';
import { getErrMsg } from '../../utils/error';
import { groupDigits } from '../../utils/number-format';
import { message } from '../../utils/toast';
import {
  EDIT_FORK_MAX_CONTENT_CHARS,
  type InlineUserMessageEditorProps,
} from './sessionQueryTypes';
import './cross-session-search.css';

export type { InlineUserMessageEditorProps };

interface EditorCopy {
  editTriggerLabel: string;
  editorAriaLabel: (stepSeq: number) => string;
  impactBanner: (subsequentRepliesCount: number) => string;
  stepTag: (stepSeq: number) => string;
  placeholder: string;
  emptyValidationError: string;
  maxLengthValidationError: (max: string) => string;
  submitErrorFallback: string;
  forkSuccessToast: (siblingIndex: number) => string;
  saveAndForkBtn: string;
  savingBtn: string;
  cancelBtn: string;
  submitHintLabel: string;
  cancelHintLabel: string;
  unchangedHint: string;
}

const ZH_COPY: EditorCopy = {
  editTriggerLabel: '编辑并分叉',
  editorAriaLabel: (stepSeq) => `编辑第 ${stepSeq} 步用户消息并创建新分支`,
  impactBanner: (count) =>
    count > 0
      ? `保存将开启全新分支 · 原会话上的 ${count} 条后续回复将完整保留`
      : '保存将开启全新分支 · 原会话内容将完整保留',
  stepTag: (stepSeq) => `步骤 #${stepSeq}`,
  placeholder: '修改此条用户消息以开启新分支…',
  emptyValidationError: '消息正文不能为空，请输入内容后再保存分叉。',
  maxLengthValidationError: (max) => `消息正文不能超过 ${max} 个字符。`,
  submitErrorFallback: '创建编辑分支失败，请检查后重试',
  forkSuccessToast: (siblingIndex) => `已创建新分支（分支 #${siblingIndex}）`,
  saveAndForkBtn: '保存并开启新分支',
  savingBtn: '正在创建分支…',
  cancelBtn: '取消',
  submitHintLabel: '保存分叉',
  cancelHintLabel: '取消',
  unchangedHint: '未改动原文（保存仍会创建新分支）',
};

const EN_COPY: EditorCopy = {
  editTriggerLabel: 'Edit & Fork',
  editorAriaLabel: (stepSeq) => `Edit user message at step ${stepSeq} and fork a new branch`,
  impactBanner: (count) => {
    if (count <= 0) {
      return 'Saving starts a new branch · Original session stays preserved';
    }
    if (count === 1) {
      return 'Saving starts a new branch · 1 subsequent reply stays preserved on the original session';
    }
    return `Saving starts a new branch · ${count} subsequent replies stay preserved on the original session`;
  },
  stepTag: (stepSeq) => `Step #${stepSeq}`,
  placeholder: 'Edit this message to branch from here...',
  emptyValidationError: 'Message content cannot be empty.',
  maxLengthValidationError: (max) => `Message content cannot exceed ${max} characters.`,
  submitErrorFallback: 'Failed to fork edited message. Please try again.',
  forkSuccessToast: (siblingIndex) => `Created new branch (Branch #${siblingIndex})`,
  saveAndForkBtn: 'Save & Fork Branch',
  savingBtn: 'Forking branch...',
  cancelBtn: 'Cancel',
  submitHintLabel: 'fork',
  cancelHintLabel: 'cancel',
  unchangedHint: 'Unchanged text (saving still creates a new branch)',
};

export function InlineUserMessageEditor({
  sessionId,
  stepSeq,
  initialContent,
  subsequentRepliesCount,
  onForked,
  onCancel,
  title,
  disabled = false,
  defaultEditing = true,
  editing: controlledEditing,
  onEditingChange,
}: InlineUserMessageEditorProps) {
  const { i18n } = useTranslation();
  const isEn = (i18n.resolvedLanguage ?? i18n.language ?? 'zh')
    .toLowerCase()
    .startsWith('en');
  const copy = isEn ? EN_COPY : ZH_COPY;

  const [innerEditing, setInnerEditing] = useState(defaultEditing);
  const isEditing = controlledEditing ?? innerEditing;

  const [draft, setDraft] = useState(initialContent);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const submittingRef = useRef(false);
  const mountedRef = useRef(true);

  const isMac = useMemo(() => {
    if (typeof navigator === 'undefined') return false;
    return isMacPlatform(navigator.platform, navigator.userAgent);
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Re-initialize draft when target step/session changes or when entering edit mode.
  useEffect(() => {
    if (isEditing) {
      setDraft(initialContent);
      setError(null);
    }
  }, [sessionId, stepSeq, initialContent, isEditing]);

  // Focus textarea and place caret at end when opening editor.
  useEffect(() => {
    if (!isEditing) return undefined;
    const raf = requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (!el) return;
      el.focus();
      const end = el.value.length;
      try {
        el.setSelectionRange(end, end);
      } catch {
        /* jsdom or non-selectable textarea fallback */
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [isEditing, sessionId, stepSeq]);

  const setEditingState = useCallback(
    (next: boolean) => {
      if (controlledEditing === undefined) {
        setInnerEditing(next);
      }
      onEditingChange?.(next);
    },
    [controlledEditing, onEditingChange],
  );

  const safeSubsequentCount =
    Number.isFinite(subsequentRepliesCount) && subsequentRepliesCount > 0
      ? Math.trunc(subsequentRepliesCount)
      : 0;

  const trimmedDraft = draft.trim();
  const draftLength = draft.length;
  const isOverLimit = trimmedDraft.length > EDIT_FORK_MAX_CONTENT_CHARS;
  const isEmpty = trimmedDraft.length === 0;
  const isUnchanged = trimmedDraft === initialContent.trim();

  const handleCancel = useCallback(() => {
    if (submittingRef.current) return;
    setDraft(initialContent);
    setError(null);
    setEditingState(false);
    onCancel?.();
  }, [initialContent, onCancel, setEditingState]);

  const handleSubmit = useCallback(async () => {
    if (disabled || submittingRef.current) return;

    const cleaned = draft.trim();
    if (!cleaned) {
      setError(copy.emptyValidationError);
      return;
    }
    if (cleaned.length > EDIT_FORK_MAX_CONTENT_CHARS) {
      setError(copy.maxLengthValidationError(groupDigits(EDIT_FORK_MAX_CONTENT_CHARS)));
      return;
    }

    submittingRef.current = true;
    setSubmitting(true);
    setError(null);

    try {
      const response = await editAndForkSession(
        sessionId,
        {
          editStepSeq: stepSeq,
          editedContent: cleaned,
          ...(title?.trim() ? { title: title.trim() } : {}),
        },
        { skipGlobalToast: true },
      );

      if (!mountedRef.current) return;
      message.success(copy.forkSuccessToast(response.siblingIndex));
      if (controlledEditing === undefined && !defaultEditing) {
        setInnerEditing(false);
      }
      onEditingChange?.(false);
      onForked(response.forkedSessionId, response);
    } catch (err: unknown) {
      if (!mountedRef.current) return;
      // Preserve user's edited draft on failure so they can adjust or retry immediately.
      setError(getErrMsg(err, copy.submitErrorFallback));
    } finally {
      submittingRef.current = false;
      if (mountedRef.current) {
        setSubmitting(false);
      }
    }
  }, [
    disabled,
    draft,
    copy,
    sessionId,
    stepSeq,
    title,
    controlledEditing,
    defaultEditing,
    onEditingChange,
    onForked,
  ]);

  const handleKeyDown = useCallback(
    (event: KeyboardEvent<HTMLTextAreaElement>) => {
      if (event.nativeEvent.isComposing || event.keyCode === 229) return;
      if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        event.stopPropagation();
        void handleSubmit();
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        handleCancel();
      }
    },
    [handleSubmit, handleCancel],
  );

  if (!isEditing) {
    return (
      <Button
        size="small"
        type="text"
        icon={<EditOutlined aria-hidden="true" />}
        disabled={disabled}
        data-testid="inline-user-msg-edit-trigger"
        onClick={() => setEditingState(true)}
      >
        {copy.editTriggerLabel}
      </Button>
    );
  }

  const submitShortcut = isMac ? '⌘↵' : 'Ctrl+↵';

  return (
    <div
      className="acf-iue-root"
      data-testid="inline-user-msg-editor"
      data-session-id={sessionId}
      data-step-seq={stepSeq}
      data-selection-quote-ignore="true"
    >
      <div
        className="acf-iue-banner"
        role="status"
        data-testid="inline-user-msg-impact-banner"
      >
        <span className="acf-iue-banner-main">
          <BranchesOutlined className="acf-iue-banner-icon" aria-hidden="true" />
          <span>{copy.impactBanner(safeSubsequentCount)}</span>
        </span>
        <span className="acf-iue-step-tag acf-css-mono">
          {copy.stepTag(stepSeq)}
        </span>
      </div>

      <textarea
        ref={textareaRef}
        className="acf-iue-textarea"
        rows={3}
        value={draft}
        disabled={disabled || submitting}
        placeholder={copy.placeholder}
        aria-label={copy.editorAriaLabel(stepSeq)}
        aria-invalid={Boolean(error) || isOverLimit}
        data-testid="inline-user-msg-textarea"
        onChange={(e) => {
          setDraft(e.target.value);
          if (error) setError(null);
        }}
        onKeyDown={handleKeyDown}
      />

      {error ? (
        <Alert
          type="error"
          showIcon
          title={error}
          data-testid="inline-user-msg-error"
        />
      ) : null}

      <div className="acf-iue-footer">
        <div className="acf-iue-meta">
          <span
            className={isOverLimit ? 'acf-iue-counter--danger' : undefined}
            data-testid="inline-user-msg-char-count"
          >
            {groupDigits(draftLength)} / {groupDigits(EDIT_FORK_MAX_CONTENT_CHARS)}
          </span>
          <span className="acf-iue-shortcut-hint">
            <kbd className="acf-iue-kbd">{submitShortcut}</kbd>
            <span>{copy.submitHintLabel}</span>
          </span>
          <span className="acf-iue-shortcut-hint">
            <kbd className="acf-iue-kbd">Esc</kbd>
            <span>{copy.cancelHintLabel}</span>
          </span>
          {isUnchanged && !isEmpty ? (
            <span data-testid="inline-user-msg-unchanged-hint">{copy.unchangedHint}</span>
          ) : null}
        </div>

        <div className="acf-iue-actions">
          <Button
            size="small"
            icon={<CloseOutlined aria-hidden="true" />}
            disabled={submitting}
            data-testid="inline-user-msg-cancel"
            onClick={handleCancel}
          >
            {copy.cancelBtn}
          </Button>
          <Button
            size="small"
            type="primary"
            icon={<BranchesOutlined aria-hidden="true" />}
            loading={submitting}
            disabled={disabled || isEmpty || isOverLimit}
            data-testid="inline-user-msg-submit"
            onClick={() => void handleSubmit()}
          >
            {submitting ? copy.savingBtn : copy.saveAndForkBtn}
          </Button>
        </div>
      </div>
    </div>
  );
}

export default InlineUserMessageEditor;

/**
 * R8 / D14「编辑用户消息」inline 表单。
 *
 * 本地草稿受控：初始值来自 initialText；输入时实时校验并显示字符计数。
 * 只把 trim 后的文本通过 onSave 交给上层（上层构造 forkSession 入参并发起）。
 */
import React, { useEffect, useId, useRef, useState } from 'react';
import { Button, Textarea, cn } from '../../ui';
import { USER_MESSAGE_EDIT_MAX_CHARS, validateUserMessageEdit } from '../user-message-edit';
import { userMessageEditT } from '../user-message-edit-texts';

export interface UserMessageEditFormProps {
  initialText: string;
  busy?: boolean;
  error?: string | null;
  onSave: (text: string) => void;
  onCancel: () => void;
  maxLength?: number;
}

function normalizeMaxLength(maxLength: number | undefined): number {
  if (typeof maxLength !== 'number' || !Number.isFinite(maxLength) || maxLength <= 0) {
    return USER_MESSAGE_EDIT_MAX_CHARS;
  }
  return Math.min(Math.floor(maxLength), USER_MESSAGE_EDIT_MAX_CHARS);
}

export function UserMessageEditForm({
  initialText,
  busy = false,
  error = null,
  onSave,
  onCancel,
  maxLength = USER_MESSAGE_EDIT_MAX_CHARS,
}: UserMessageEditFormProps): React.JSX.Element {
  const [draft, setDraft] = useState(() => (typeof initialText === 'string' ? initialText : ''));
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const fieldId = useId();

  // 进入编辑：聚焦 textarea 并把光标放到末尾（只做一次，之后输入不抢光标）。
  useEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    input.focus();
    const end = typeof input.value === 'string' ? input.value.length : 0;
    try {
      input.setSelectionRange(end, end);
    } catch {
      /* 个别测试替身没有 selection API；聚焦本身已生效。 */
    }
  }, []);

  const limit = normalizeMaxLength(maxLength);
  const validation = validateUserMessageEdit(draft);
  const trimmed = validation.ok ? validation.text : draft.trim();
  const empty = trimmed === '';
  const tooLong = trimmed.length > limit;
  const canSave = !busy && validation.ok && trimmed.length <= limit;

  const localReason = empty
    ? userMessageEditT('userMessageEdit.empty')
    : tooLong
      ? userMessageEditT('userMessageEdit.tooLong', limit)
      : null;
  const externalError = typeof error === 'string' && error.trim() !== '' ? error : null;
  const shownError = externalError ?? localReason;

  function handleSave(): void {
    if (!canSave || !validation.ok) return;
    onSave(validation.text);
  }

  function handleKeyDown(event: React.KeyboardEvent<HTMLTextAreaElement>): void {
    if (event.key === 'Escape') {
      event.preventDefault?.();
      event.stopPropagation?.();
      onCancel();
      return;
    }
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.nativeEvent?.isComposing) {
      event.preventDefault?.();
      handleSave();
    }
  }

  const countId = `${fieldId}-count`;
  const errorId = `${fieldId}-error`;
  const describedBy = shownError ? `${countId} ${errorId}` : countId;

  return (
    <div
      data-testid="wb-user-edit-form"
      role="form"
      aria-label={userMessageEditT('userMessageEdit.formLabel')}
      aria-busy={busy || undefined}
      className="space-y-2 rounded-xl border border-border-subtle bg-card p-2.5"
    >
      <Textarea
        ref={inputRef}
        data-testid="wb-user-edit-input"
        aria-label={userMessageEditT('userMessageEdit.inputLabel')}
        aria-describedby={describedBy}
        aria-invalid={shownError ? true : undefined}
        invalid={Boolean(shownError)}
        placeholder={userMessageEditT('userMessageEdit.placeholder')}
        value={draft}
        rows={4}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={handleKeyDown}
        className="min-h-[96px] w-full"
      />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-ui-xs text-fg-muted">
          <span
            id={countId}
            data-testid="wb-user-edit-count"
            aria-label={userMessageEditT('userMessageEdit.countAria')}
            className={cn('tabular-nums', tooLong && 'text-danger')}
          >
            {draft.length}/{limit}
          </span>
          <span aria-hidden="true">·</span>
          <span>{userMessageEditT('userMessageEdit.hint')}</span>
        </div>
        <div className="flex items-center gap-1.5">
          <Button
            type="button"
            variant="secondary"
            size="xs"
            data-testid="wb-user-edit-cancel"
            onClick={onCancel}
          >
            {userMessageEditT('userMessageEdit.cancel')}
          </Button>
          <Button
            type="button"
            variant="primary"
            size="xs"
            data-testid="wb-user-edit-save"
            disabled={!canSave}
            onClick={handleSave}
          >
            {userMessageEditT(busy ? 'userMessageEdit.busy' : 'userMessageEdit.save')}
          </Button>
        </div>
      </div>
      <p
        id={errorId}
        data-testid="wb-user-edit-error"
        role="alert"
        className={cn('min-h-4 text-ui-xs', shownError ? 'text-danger' : 'sr-only')}
      >
        {shownError ?? ''}
      </p>
    </div>
  );
}

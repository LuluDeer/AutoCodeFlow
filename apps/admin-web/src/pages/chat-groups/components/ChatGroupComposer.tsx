import { Button, Checkbox, Input, Select } from 'antd';
import type { KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';

import {
  activeChatGroupMembers,
  chatGroupPreviewText,
  type ChatGroupMember,
  type ChatGroupMessage,
  type ChatGroupRecipientPreview,
} from '../chatGroupTypes';

export interface ChatGroupComposerProps {
  members: readonly ChatGroupMember[];
  value: string;
  onChange: (value: string) => void;
  onSend: () => void;
  sending: boolean;
  error: string | null;
  disabled: boolean;
  mentionKeys: string[];
  onMentionKeysChange: (keys: string[]) => void;
  whisperKeys: string[];
  onWhisperKeysChange: (keys: string[]) => void;
  important: boolean;
  onImportantChange: (value: boolean) => void;
  replyTo: ChatGroupMessage | null;
  onCancelReply: () => void;
  preview: ChatGroupRecipientPreview | null;
  previewError: boolean;
}

/** 群消息输入区：@ 成员、私语、重要、回复引用、发送前「将通知 N 人」与失败重试。 */
export function ChatGroupComposer({
  members,
  value,
  onChange,
  onSend,
  sending,
  error,
  disabled,
  mentionKeys,
  onMentionKeysChange,
  whisperKeys,
  onWhisperKeysChange,
  important,
  onImportantChange,
  replyTo,
  onCancelReply,
  preview,
  previewError,
}: ChatGroupComposerProps) {
  const { t } = useTranslation();
  const activeMembers = activeChatGroupMembers(members);
  const options = activeMembers.map((m) => ({
    value: m.memberKey,
    label: m.roleLabel ? `${m.displayName} · ${m.roleLabel}` : m.displayName,
  }));

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
      event.preventDefault();
      if (!disabled && !sending && value.trim()) onSend();
    }
  };

  return (
    <div className="acf-cg-composer">
      {replyTo ? (
        <div className="acf-cg-composer-reply" data-testid="chat-group-composer-reply">
          <span>
            {t('chatGroups.messages.replyTo', {
              name: replyTo.senderLabel,
              preview: chatGroupPreviewText(replyTo.content, 50),
            })}
          </span>
          <Button size="small" type="link" onClick={onCancelReply} data-testid="chat-group-composer-cancel-reply">
            {t('chatGroups.messages.cancelReply')}
          </Button>
        </div>
      ) : null}
      <Input.TextArea
        data-testid="chat-group-composer-input"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={handleKeyDown}
        placeholder={t('chatGroups.composer.placeholder')}
        autoSize={{ minRows: 2, maxRows: 6 }}
        disabled={disabled}
        aria-label={t('chatGroups.composer.placeholder')}
      />
      <div className="acf-cg-composer-row">
        <Select
          mode="multiple"
          allowClear
          data-testid="chat-group-composer-mention"
          aria-label={t('chatGroups.composer.mentionLabel')}
          placeholder={t('chatGroups.composer.mentionPlaceholder')}
          value={mentionKeys}
          onChange={onMentionKeysChange}
          options={options}
          disabled={disabled}
          maxTagCount="responsive"
        />
        <Select
          mode="multiple"
          allowClear
          data-testid="chat-group-composer-whisper"
          aria-label={t('chatGroups.composer.whisperLabel')}
          placeholder={t('chatGroups.composer.whisperPlaceholder')}
          value={whisperKeys}
          onChange={onWhisperKeysChange}
          options={options}
          disabled={disabled}
          maxTagCount="responsive"
        />
        <Checkbox
          checked={important}
          onChange={(e) => onImportantChange(e.target.checked)}
          disabled={disabled}
          data-testid="chat-group-composer-important"
        >
          {t('chatGroups.composer.important')}
        </Checkbox>
        <span style={{ flex: 1 }} />
        <Button
          type="primary"
          onClick={onSend}
          loading={sending}
          disabled={disabled || sending || value.trim().length === 0}
          data-testid="chat-group-composer-send"
        >
          {sending ? t('chatGroups.composer.sending') : t('chatGroups.composer.send')}
        </Button>
      </div>
      <div className="acf-cg-composer-preview" data-testid="chat-group-composer-preview">
        {preview
          ? t('chatGroups.composer.preview', { count: preview.activeIds.length })
          : null}
        {preview && preview.incomplete ? (
          <span> · {t('chatGroups.composer.previewIncomplete')}</span>
        ) : null}
        {previewError ? (
          <span className="acf-cg-error-text"> · {t('chatGroups.composer.previewError')}</span>
        ) : null}
      </div>
      {error ? (
        <div className="acf-cg-composer-error" role="alert" data-testid="chat-group-composer-error">
          <span>{error}</span>
          <Button size="small" onClick={onSend} data-testid="chat-group-composer-retry">
            {t('chatGroups.list.retry')}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

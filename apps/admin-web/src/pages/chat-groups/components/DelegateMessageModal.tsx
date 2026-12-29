import { Button, Input, Modal, Select } from 'antd';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { delegateChatGroupMessage } from '../../../api/chatGroups';
import {
  activeEmployeeMembers,
  chatGroupPreviewText,
  type ChatGroupMember,
  type ChatGroupMessage,
} from '../chatGroupTypes';

export interface DelegateMessageModalProps {
  open: boolean;
  groupId: string;
  message: ChatGroupMessage | null;
  members: readonly ChatGroupMember[];
  onClose: () => void;
  onDone: () => void;
}

/** 把一条群消息转为待受理委派（pending→accept 人工受理闸不变）。 */
export function DelegateMessageModal({
  open,
  groupId,
  message,
  members,
  onClose,
  onDone,
}: DelegateMessageModalProps) {
  const { t } = useTranslation();
  const employees = activeEmployeeMembers(members);
  const [fromId, setFromId] = useState<string | null>(null);
  const [toId, setToId] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [expectedOutcome, setExpectedOutcome] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setFromId(null);
    setToId(null);
    setTitle(message ? chatGroupPreviewText(message.content, 60) : '');
    setExpectedOutcome('');
  }, [open, message]);

  const options = employees.map((m) => ({
    value: m.memberRef,
    label: m.displayName,
  }));

  const handleSubmit = async () => {
    if (!message) return;
    if (!fromId || !toId) {
      setError(t('chatGroups.delegate.needTwoEmployees'));
      return;
    }
    if (fromId === toId) {
      setError(t('chatGroups.delegate.sameEmployee'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await delegateChatGroupMessage(groupId, message.id, {
        fromEmployeeId: fromId,
        toEmployeeId: toId,
        ...(title.trim() ? { title: title.trim() } : {}),
        ...(expectedOutcome.trim() ? { expectedOutcome: expectedOutcome.trim() } : {}),
      });
      onDone();
    } catch {
      setError(t('chatGroups.delegate.failed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      onCancel={onClose}
      title={t('chatGroups.delegate.title')}
      footer={null}
      destroyOnHidden
    >
      {employees.length < 2 ? (
        <div className="acf-cg-error-text" data-testid="chat-group-delegate-not-enough">
          {t('chatGroups.delegate.needTwoEmployees')}
        </div>
      ) : null}
      <div className="acf-cg-modal-field">
        <label>{t('chatGroups.delegate.from')}</label>
        <Select
          data-testid="chat-group-delegate-from"
          value={fromId}
          onChange={setFromId}
          options={options}
          placeholder={t('chatGroups.delegate.from')}
        />
      </div>
      <div className="acf-cg-modal-field">
        <label>{t('chatGroups.delegate.to')}</label>
        <Select
          data-testid="chat-group-delegate-to"
          value={toId}
          onChange={setToId}
          options={options}
          placeholder={t('chatGroups.delegate.to')}
        />
      </div>
      <div className="acf-cg-modal-field">
        <label>{t('chatGroups.delegate.titleLabel')}</label>
        <Input
          data-testid="chat-group-delegate-title"
          value={title}
          maxLength={200}
          onChange={(e) => setTitle(e.target.value)}
        />
      </div>
      <div className="acf-cg-modal-field">
        <label>{t('chatGroups.delegate.expectedOutcome')}</label>
        <Input
          data-testid="chat-group-delegate-outcome"
          value={expectedOutcome}
          onChange={(e) => setExpectedOutcome(e.target.value)}
        />
      </div>
      {error ? (
        <div className="acf-cg-error-text" role="alert" data-testid="chat-group-delegate-error">
          {error}
        </div>
      ) : null}
      <div className="acf-cg-main-actions" style={{ justifyContent: 'flex-end', marginTop: 16 }}>
        <Button onClick={onClose} data-testid="chat-group-delegate-cancel">
          {t('chatGroups.delegate.cancel')}
        </Button>
        <Button
          type="primary"
          loading={busy}
          disabled={employees.length < 2}
          onClick={() => void handleSubmit()}
          data-testid="chat-group-delegate-submit"
        >
          {t('chatGroups.delegate.submit')}
        </Button>
      </div>
    </Modal>
  );
}

import { Button, Drawer, Select, Tag } from 'antd';
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import {
  addChatGroupMember,
  removeChatGroupMember,
  updateChatGroupMember,
} from '../../../api/chatGroups';
import { employeesApi } from '../../../api/employees';
import { usersApi } from '../../../api/users';
import {
  CHAT_GROUP_LISTEN_MODES,
  CHAT_GROUP_NOTIFICATION_LEVELS,
  type ChatGroupListenMode,
  type ChatGroupMember,
  type ChatGroupMemberType,
  type ChatGroupNotificationLevel,
} from '../chatGroupTypes';

export interface ChatGroupMemberDrawerProps {
  open: boolean;
  onClose: () => void;
  groupId: string;
  members: readonly ChatGroupMember[];
  onChanged: () => void | Promise<void>;
}

/** 群成员抽屉：查看/改监听档位与通知级别/移除/添加（人 或 数字员工）。 */
export function ChatGroupMemberDrawer({
  open,
  onClose,
  groupId,
  members,
  onChanged,
}: ChatGroupMemberDrawerProps) {
  const { t } = useTranslation();
  const [users, setUsers] = useState<Array<{ id: number; label: string }>>([]);
  const [employees, setEmployees] = useState<Array<{ id: string; label: string }>>([]);
  const [addType, setAddType] = useState<ChatGroupMemberType>('employee');
  const [addRef, setAddRef] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    usersApi
      .listAll()
      .then((rows) => {
        if (cancelled) return;
        setUsers(rows.map((u) => ({ id: u.id, label: u.username })));
      })
      .catch(() => {
        if (!cancelled) setUsers([]);
      });
    employeesApi
      .list({ pageSize: 100 })
      .then((page) => {
        if (cancelled) return;
        setEmployees(page.items.map((e) => ({ id: e.id, label: e.name })));
      })
      .catch(() => {
        if (!cancelled) setEmployees([]);
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  const run = useCallback(
    async (fn: () => Promise<unknown>, failureMessage: string) => {
      setBusy(true);
      setError(null);
      try {
        await fn();
        await onChanged();
      } catch {
        setError(failureMessage);
      } finally {
        setBusy(false);
      }
    },
    [onChanged],
  );

  const handleAdd = () => {
    if (!addRef) return;
    void run(
      () =>
        addChatGroupMember(groupId, {
          memberType: addType,
          memberRef: addType === 'human' ? Number(addRef) : addRef,
        }),
      t('chatGroups.members.addFailed'),
    ).then(() => setAddRef(null));
  };

  const listenOptions = CHAT_GROUP_LISTEN_MODES.map((mode) => ({
    value: mode,
    label: mode === 'active' ? t('chatGroups.members.listenActive') : t('chatGroups.members.listenPassive'),
  }));
  const notifyOptions = CHAT_GROUP_NOTIFICATION_LEVELS.map((level) => ({
    value: level,
    label:
      level === 'all'
        ? t('chatGroups.members.notifyAll')
        : level === 'important'
          ? t('chatGroups.members.notifyImportant')
          : t('chatGroups.members.notifyNone'),
  }));

  return (
    <Drawer
      open={open}
      onClose={onClose}
      width={420}
      title={t('chatGroups.members.title')}
      data-testid="chat-group-member-drawer"
    >
      {members.length === 0 ? (
        <div className="acf-cg-placeholder">{t('chatGroups.members.empty')}</div>
      ) : (
        members.map((member) => (
          <div key={member.memberKey} className="acf-cg-member-row" data-testid={`chat-group-member-row-${member.memberKey}`}>
            <div className="acf-cg-member-head">
              <span>
                <strong>{member.displayName}</strong>{' '}
                <Tag>{member.memberType === 'employee' ? t('chatGroups.members.typeEmployee') : t('chatGroups.members.typeHuman')}</Tag>
                {member.roleLabel ? <Tag>{member.roleLabel}</Tag> : null}
                {!member.active ? <Tag>{t('chatGroups.members.inactive')}</Tag> : null}
              </span>
              <Button
                size="small"
                danger
                disabled={busy || !member.active}
                data-testid={`chat-group-member-remove-${member.memberKey}`}
                onClick={() =>
                  void run(
                    () => removeChatGroupMember(groupId, member.memberKey),
                    t('chatGroups.members.removeFailed'),
                  )
                }
              >
                {t('chatGroups.members.remove')}
              </Button>
            </div>
            <div className="acf-cg-member-controls">
              <Select
                size="small"
                data-testid={`chat-group-member-listen-${member.memberKey}`}
                aria-label={t('chatGroups.members.listenMode')}
                value={member.listenMode}
                options={listenOptions}
                disabled={busy}
                onChange={(value: ChatGroupListenMode) =>
                  void run(
                    () => updateChatGroupMember(groupId, member.memberKey, { listenMode: value }),
                    t('chatGroups.members.updateFailed'),
                  )
                }
              />
              <Select
                size="small"
                data-testid={`chat-group-member-notify-${member.memberKey}`}
                aria-label={t('chatGroups.members.notificationLevel')}
                value={member.notificationLevel}
                options={notifyOptions}
                disabled={busy}
                onChange={(value: ChatGroupNotificationLevel) =>
                  void run(
                    () => updateChatGroupMember(groupId, member.memberKey, { notificationLevel: value }),
                    t('chatGroups.members.updateFailed'),
                  )
                }
              />
            </div>
          </div>
        ))
      )}
      <div className="acf-cg-modal-field" style={{ marginTop: 16 }}>
        <label>{t('chatGroups.members.add')}</label>
        <div className="acf-cg-composer-row">
          <Select
            size="small"
            data-testid="chat-group-member-add-type"
            value={addType}
            options={[
              { value: 'employee', label: t('chatGroups.members.typeEmployee') },
              { value: 'human', label: t('chatGroups.members.typeHuman') },
            ]}
            onChange={(value: ChatGroupMemberType) => {
              setAddType(value);
              setAddRef(null);
            }}
          />
          <Select
            size="small"
            showSearch
            optionFilterProp="label"
            style={{ minWidth: 180 }}
            data-testid="chat-group-member-add-ref"
            placeholder={addType === 'employee' ? t('chatGroups.members.addEmployee') : t('chatGroups.members.addHuman')}
            value={addRef}
            onChange={(value: string) => setAddRef(value)}
            options={(addType === 'employee' ? employees : users).map((o) => ({
              value: String(o.id),
              label: o.label,
            }))}
          />
          <Button
            size="small"
            type="primary"
            disabled={busy || !addRef}
            data-testid="chat-group-member-add-submit"
            onClick={handleAdd}
          >
            {t('chatGroups.members.addSubmit')}
          </Button>
        </div>
      </div>
      {error ? (
        <div className="acf-cg-error-text" role="alert">
          {error}
        </div>
      ) : null}
    </Drawer>
  );
}

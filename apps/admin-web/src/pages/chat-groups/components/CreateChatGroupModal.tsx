import { Button, Input, Modal, Select } from 'antd';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { createChatGroup } from '../../../api/chatGroups';
import { employeesApi } from '../../../api/employees';
import { usersApi } from '../../../api/users';
import type { ChatGroupDetail } from '../chatGroupTypes';

export interface CreateChatGroupModalProps {
  open: boolean;
  onClose: () => void;
  onCreated: (group: ChatGroupDetail) => void;
}

/** 新建群：名称/描述 + 选人 + 选数字员工。 */
export function CreateChatGroupModal({ open, onClose, onCreated }: CreateChatGroupModalProps) {
  const { t } = useTranslation();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [userIds, setUserIds] = useState<number[]>([]);
  const [employeeIds, setEmployeeIds] = useState<string[]>([]);
  const [users, setUsers] = useState<Array<{ value: number; label: string }>>([]);
  const [employees, setEmployees] = useState<Array<{ value: string; label: string }>>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    usersApi
      .listAll()
      .then((rows) => {
        if (!cancelled) setUsers(rows.map((u) => ({ value: u.id, label: u.username })));
      })
      .catch(() => {
        if (!cancelled) setUsers([]);
      });
    employeesApi
      .list({ pageSize: 100 })
      .then((page) => {
        if (!cancelled) setEmployees(page.items.map((e) => ({ value: e.id, label: e.name })));
      })
      .catch(() => {
        if (!cancelled) setEmployees([]);
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  const handleSubmit = async () => {
    const trimmed = name.trim();
    if (!trimmed) {
      setError(t('chatGroups.create.nameRequired'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const created = await createChatGroup({
        name: trimmed,
        ...(description.trim() ? { description: description.trim() } : {}),
        ...(userIds.length > 0 ? { memberUserIds: userIds } : {}),
        ...(employeeIds.length > 0 ? { memberEmployeeIds: employeeIds } : {}),
      });
      setName('');
      setDescription('');
      setUserIds([]);
      setEmployeeIds([]);
      onCreated(created);
    } catch {
      setError(t('chatGroups.create.failed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      onCancel={onClose}
      title={t('chatGroups.create.title')}
      footer={null}
      destroyOnHidden
    >
      <div className="acf-cg-modal-field">
        <label htmlFor="chat-group-create-name">{t('chatGroups.create.name')}</label>
        <Input
          id="chat-group-create-name"
          data-testid="chat-group-create-name"
          value={name}
          maxLength={120}
          onChange={(e) => setName(e.target.value)}
          placeholder={t('chatGroups.create.name')}
        />
      </div>
      <div className="acf-cg-modal-field">
        <label htmlFor="chat-group-create-description">{t('chatGroups.create.description')}</label>
        <Input
          id="chat-group-create-description"
          data-testid="chat-group-create-description"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder={t('chatGroups.create.description')}
        />
      </div>
      <div className="acf-cg-modal-field">
        <label>{t('chatGroups.create.members')}</label>
        <Select
          mode="multiple"
          allowClear
          data-testid="chat-group-create-users"
          placeholder={t('chatGroups.create.members')}
          value={userIds}
          onChange={setUserIds}
          options={users}
          optionFilterProp="label"
          maxTagCount="responsive"
        />
      </div>
      <div className="acf-cg-modal-field">
        <label>{t('chatGroups.create.employees')}</label>
        <Select
          mode="multiple"
          allowClear
          data-testid="chat-group-create-employees"
          placeholder={t('chatGroups.create.employees')}
          value={employeeIds}
          onChange={setEmployeeIds}
          options={employees}
          optionFilterProp="label"
          maxTagCount="responsive"
        />
      </div>
      {error ? (
        <div className="acf-cg-error-text" role="alert" data-testid="chat-group-create-error">
          {error}
        </div>
      ) : null}
      <div className="acf-cg-main-actions" style={{ justifyContent: 'flex-end', marginTop: 16 }}>
        <Button onClick={onClose} data-testid="chat-group-create-cancel">
          {t('chatGroups.create.cancel')}
        </Button>
        <Button type="primary" loading={busy} onClick={() => void handleSubmit()} data-testid="chat-group-create-submit">
          {t('chatGroups.create.submit')}
        </Button>
      </div>
    </Modal>
  );
}

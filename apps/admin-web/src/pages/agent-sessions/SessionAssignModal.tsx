/**
 * Wave 41（r77 B-1/B-3）：会话交接弹窗（选人只读共享 / 清空交接）。
 *
 * 管理员打开时经 `usersApi.listAll` 拉取全部已启用同事供搜索选择；
 * 若当前登录用户无 `/users` 枚举权限（例如普通发起人）或列表加载失败，
 * 降级为可输入正整数用户编号的紧凑输入态（并支持清空当前交接）。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Button, InputNumber, Modal, Select, Space, Tag, Typography } from 'antd';
import { useTranslation } from 'react-i18next';
import type { AgentSession } from '../../api/agent';
import { usersApi, type User } from '../../api/users';
import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import {
  assignAgentSession,
  filterActiveColleagues,
  readAssignedToUserId,
} from './sessionAssign';

const { Text } = Typography;

export interface SessionAssignModalProps {
  open: boolean;
  session: AgentSession;
  onClose: () => void;
  onAssigned: (sessionId: string) => Promise<void> | void;
}

export default function SessionAssignModal({
  open,
  session,
  onClose,
  onAssigned,
}: SessionAssignModalProps) {
  const { t } = useTranslation();
  const currentAssigneeId = readAssignedToUserId(session);
  const [selectedUserId, setSelectedUserId] = useState<number | null>(currentAssigneeId);
  const [users, setUsers] = useState<User[]>([]);
  const [loadingUsers, setLoadingUsers] = useState(false);
  const [usersLoadFailed, setUsersLoadFailed] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const [reloadTick, setReloadTick] = useState(0);

  useEffect(() => {
    if (!open) return;
    setSelectedUserId(readAssignedToUserId(session));
  }, [open, session]);

  useEffect(() => {
    if (!open) return;
    const ac = new AbortController();
    setLoadingUsers(true);
    setUsersLoadFailed(false);
    usersApi
      .listAll(ac.signal)
      .then((rows) => {
        if (ac.signal.aborted) return;
        setUsers(filterActiveColleagues(rows));
      })
      .catch(() => {
        if (ac.signal.aborted) return;
        setUsers([]);
        setUsersLoadFailed(true);
      })
      .finally(() => {
        if (!ac.signal.aborted) setLoadingUsers(false);
      });
    return () => ac.abort();
  }, [open, reloadTick]);

  const userOptions = useMemo(
    () =>
      users.map((u) => ({
        value: u.id,
        label: u.email ? `${u.username}（${u.email}）` : `${u.username}（#${u.id}）`,
      })),
    [users],
  );

  const submitTarget = useCallback(
    async (targetUserId: number | null): Promise<void> => {
      if (submittingRef.current) return;
      submittingRef.current = true;
      setSubmitting(true);
      try {
        await assignAgentSession(session.id, targetUserId);
        message.success(
          targetUserId === null
            ? t('agents.assign.clearedOk')
            : t('agents.assign.assignedOk', {
                userId: targetUserId,
              }),
        );
        onClose();
        await onAssigned(session.id);
      } catch (err: unknown) {
        showApiError(
          err,
          t('agents.assign.failed'),
        );
      } finally {
        submittingRef.current = false;
        setSubmitting(false);
      }
    },
    [session.id, onClose, onAssigned, t],
  );

  const unchanged = selectedUserId === currentAssigneeId;

  return (
    <Modal
      open={open}
      title={t('agents.assign.modalTitle')}
      okText={t('agents.assign.confirm')}
      cancelText={t('common.cancel')}
      confirmLoading={submitting}
      okButtonProps={{ disabled: unchanged }}
      onOk={() => void submitTarget(selectedUserId)}
      onCancel={() => {
        if (!submitting) onClose();
      }}
      destroyOnHidden
    >
      <Space orientation="vertical" size={12} style={{ width: '100%' }}>
        <Text type="secondary" style={{ fontSize: 12 }}>
          {t('agents.assign.hint')}
        </Text>
        <div>
          <Text strong style={{ marginRight: 8 }}>
            {t('agents.assign.currentLabel')}
          </Text>
          {currentAssigneeId !== null ? (
            <Space size={6} wrap>
              <Tag color="cyan" data-testid="agent-session-assign-current">
                {t('agents.assign.badge', {
                  userId: currentAssigneeId,
                })}
              </Tag>
              <Button
                size="small"
                type="link"
                danger
                disabled={submitting}
                data-testid="agent-session-assign-clear"
                onClick={() => void submitTarget(null)}
              >
                {t('agents.assign.clearAction')}
              </Button>
            </Space>
          ) : (
            <Text type="secondary">
              {t('agents.assign.none')}
            </Text>
          )}
        </div>

        {usersLoadFailed ? (
          <Space orientation="vertical" size={8} style={{ width: '100%' }}>
            <Alert
              type="info"
              showIcon
              title={t('agents.assign.directoryUnavailable')}
              action={
                <Button
                  size="small"
                  onClick={() => setReloadTick((n) => n + 1)}
                  disabled={loadingUsers || submitting}
                >
                  {t('common.retry')}
                </Button>
              }
            />
            <InputNumber
              data-testid="agent-session-assign-input-id"
              style={{ width: '100%' }}
              min={1}
              precision={0}
              value={selectedUserId}
              disabled={submitting}
              placeholder={t('agents.assign.inputPlaceholder')}
              onChange={(val) =>
                setSelectedUserId(typeof val === 'number' && val >= 1 ? Math.trunc(val) : null)
              }
            />
          </Space>
        ) : (
          <Select<number | null>
            data-testid="agent-session-assign-select"
            style={{ width: '100%' }}
            allowClear
            showSearch
            optionFilterProp="label"
            loading={loadingUsers}
            disabled={submitting}
            value={selectedUserId}
            options={userOptions}
            placeholder={t('agents.assign.selectPlaceholder')}
            onChange={(val) => setSelectedUserId(typeof val === 'number' ? val : null)}
          />
        )}
      </Space>
    </Modal>
  );
}

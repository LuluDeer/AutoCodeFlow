import { useState } from 'react';
import { Button, Dropdown, Input, Modal, Typography } from 'antd';
import type { MenuProps } from 'antd';
import { MoreOutlined } from '@ant-design/icons';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { usersApi, type User } from '../../api/users';
import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';

/**
 * R346 员工离职治理 v1（契约 §2.2）：入口 + 影响说明 + 可选 reason。
 *
 * 入口刻意收进「更多」菜单而非再加一个文字按钮：用户表操作列固定 250px，
 * 现有编辑/重置密码/删除三个文字按钮已接近满宽；多一个 danger 文字按钮会
 * 把 fixed-right 列撑破。
 *
 * ⚠️ 弹窗状态必须由页面持有（本文件只导出受控 Modal + 行内 Trigger）：
 * antd Table 的 fixed-right 单元格在列表重取/尺寸变化时可能重挂载，若 open
 * 状态放在行内组件里，弹窗会在打开后随单元格卸载而消失（R346 D 首跑实证）。
 * 页面根部只放一个 Modal，表格怎么刷新都不会卸载它。
 */
export interface UserOffboardingModalProps {
  /** null = 关闭；非 null 即打开并展示该用户。 */
  user: User | null;
  onClose: () => void;
  /** 离职办理成功后回调（R40-S11：页面据此自动打开交接报告抽屉）。 */
  onOffboarded?: (user: User) => void;
}

export interface UserOffboardingTriggerProps {
  user: User;
  /** 当前登录用户自己那行：入口禁用（后端 USER_SELF_OFFBOARD_FORBIDDEN 兜底）。 */
  isSelf: boolean;
  onClick: () => void;
}

/** 行内入口：「更多」图标 →「离职处理」菜单项。 */
export function UserOffboardingTrigger({
  user,
  isSelf,
  onClick,
}: UserOffboardingTriggerProps) {
  const { t } = useTranslation();
  // isActive 缺省（旧后端/旧数据）按启用口径，与状态列 Tag/开关一致。
  const active = user.isActive !== false;
  const canOffboard = active && !isSelf;

  const menu: MenuProps = {
    items: [
      {
        key: 'offboard',
        danger: true,
        disabled: !canOffboard,
        label: t('users.offboard.trigger'),
      },
    ],
    onClick: ({ key }) => {
      if (key === 'offboard' && canOffboard) onClick();
    },
  };

  return (
    <Dropdown trigger={['click']} placement="bottomRight" menu={menu}>
      <Button
        type="text"
        size="small"
        danger
        disabled={!canOffboard}
        aria-label={t('users.offboard.trigger')}
        title={
          isSelf
            ? t('users.offboard.selfForbidden')
            : t('users.offboard.trigger')
        }
        icon={<MoreOutlined />}
        style={{ paddingInline: 0 }}
      />
    </Dropdown>
  );
}

/** 受控离职弹窗：页面根部只渲染这一个实例。 */
export default function UserOffboardingModal({
  user,
  onClose,
  onOffboarded,
}: UserOffboardingModalProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const open = user !== null;

  const handleConfirm = async () => {
    if (!user || submitting) return;
    setSubmitting(true);
    try {
      // 契约：trim 空不传 reason（不落 users 列，只进审计 detail）。
      const trimmed = reason.trim();
      const result = trimmed
        ? await usersApi.offboard(user.id, { reason: trimmed })
        : await usersApi.offboard(user.id);
      message.success(
        `${t('users.offboard.done', { name: user.username })} ${t(
          'users.offboard.doneCounts',
          {
            grantsRevoked: result.grantsRevoked,
            nodesOrphaned: result.nodesOrphaned,
            threadsClosed: result.threadsClosed,
          },
        )}`,
      );
      // 用户行状态（isActive/sessionVersion）已变，列表必须重取。
      queryClient.invalidateQueries({ queryKey: ['users'] });
      setReason('');
      // R40-S11：成功后通知页面自动打开交接报告抽屉（失败不回调，保留弹窗可重试）。
      onOffboarded?.(user);
      onClose();
    } catch (err) {
      // 失败不关窗：保留已填 reason，管理员可直接重试。
      showApiError(err, t('users.offboard.fail'));
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancel = () => {
    if (submitting) return;
    setReason('');
    onClose();
  };

  return (
    <Modal
      open={open}
      title={t('users.offboard.title', { name: user?.username ?? '' })}
      okText={t('users.offboard.confirm')}
      cancelText={t('users.offboard.cancel')}
      okButtonProps={{ danger: true }}
      cancelButtonProps={{ disabled: submitting }}
      confirmLoading={submitting}
      onOk={() => {
        void handleConfirm();
      }}
      onCancel={handleCancel}
      destroyOnHidden
    >
      <Typography.Paragraph style={{ marginBottom: 12 }}>
        {t('users.offboard.desc', { name: user?.username ?? '' })}
      </Typography.Paragraph>
      <ul style={{ paddingInlineStart: 20, marginTop: 0 }}>
        <li>{t('users.offboard.deactivate')}</li>
        <li>{t('users.offboard.sessions')}</li>
        <li>{t('users.offboard.revokeGrants')}</li>
        <li>{t('users.offboard.orphanNodes')}</li>
        <li>{t('users.offboard.closeThreads')}</li>
      </ul>
      <Typography.Text>{t('users.offboard.reason')}</Typography.Text>
      <Input.TextArea
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        maxLength={200}
        rows={3}
        showCount
        placeholder={t('users.offboard.reasonPlaceholder')}
        style={{ marginTop: 8 }}
      />
    </Modal>
  );
}

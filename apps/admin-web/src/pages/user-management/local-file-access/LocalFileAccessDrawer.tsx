/**
 * W43-H（X-11）：本地文件访问授权抽屉（只读）。
 *
 * 展示某用户名下的本地文件访问票据：关联员工/会话/线程/节点、票据状态、
 * 授权范围、凭据哈希与设备指纹的前 8 位脱敏前缀、过期时间。数据全部来自
 * 后端 `GET /users/:id/local-file-access`，不生成模拟数据；完整凭据/完整指纹
 * 不下发，前端也不拼接还原。
 *
 * 词条走 `users` i18n 单元（路由门禁已随 UserManagementPage 装载）。
 */
import {
  Alert,
  Descriptions,
  Drawer,
  Empty,
  List,
  Spin,
  Tag,
  Typography,
} from 'antd';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import type { User } from '../../../api/users';
import { formatDateTime } from '../../../utils/timeFormat';
import { showApiError } from '../../../utils/error';
import {
  localFileAccessApi,
  type LocalFileAccessItem,
  type LocalFileAccessScope,
  type LocalFileAccessState,
} from './api';

const STATE_COLORS: Record<LocalFileAccessState, string> = {
  created: 'default',
  bound: 'blue',
  approved: 'green',
  denied: 'red',
  consumed: 'default',
};

/** 票据状态 → 静态词条（switch 内 t() 均为字面量，守卫可静态判键）。 */
function stateLabel(t: TFunction, state: LocalFileAccessState): string {
  switch (state) {
    case 'created':
      return t('users.localFileAccess.state.created');
    case 'bound':
      return t('users.localFileAccess.state.bound');
    case 'approved':
      return t('users.localFileAccess.state.approved');
    case 'denied':
      return t('users.localFileAccess.state.denied');
    case 'consumed':
      return t('users.localFileAccess.state.consumed');
    default:
      return state;
  }
}

/** 授权范围 → 静态词条。 */
function scopeLabel(t: TFunction, scope: LocalFileAccessScope): string {
  switch (scope) {
    case 'file':
      return t('users.localFileAccess.scope.file');
    case 'directory':
      return t('users.localFileAccess.scope.directory');
    default:
      return scope;
  }
}

interface LocalFileAccessDrawerProps {
  /** null = 关闭；非 null 即打开并展示该用户的授权票据。 */
  user: User | null;
  onClose: () => void;
}

/** 前缀展示：null/空串归一为「未绑定」占位。 */
function renderPrefix(value: string | null, placeholder: string): string {
  return value && value.length > 0 ? value : placeholder;
}

function AccessTicketCard({
  item,
  t,
}: {
  item: LocalFileAccessItem;
  t: TFunction;
}) {
  const unbound = t('users.localFileAccess.unbound');
  return (
    <List.Item>
      <Descriptions column={1} size="small" bordered>
        <Descriptions.Item label={t('users.localFileAccess.field.employee')}>
          {item.employeeName ?? item.employeeId}
        </Descriptions.Item>
        <Descriptions.Item label={t('users.localFileAccess.field.session')}>
          {item.sessionId}
        </Descriptions.Item>
        <Descriptions.Item label={t('users.localFileAccess.field.thread')}>
          {item.threadId}
        </Descriptions.Item>
        <Descriptions.Item label={t('users.localFileAccess.field.node')}>
          {item.nodeId ?? unbound}
        </Descriptions.Item>
        <Descriptions.Item label={t('users.localFileAccess.field.state')}>
          <Tag color={STATE_COLORS[item.state]}>{stateLabel(t, item.state)}</Tag>
          <Tag>{scopeLabel(t, item.scope)}</Tag>
        </Descriptions.Item>
        <Descriptions.Item label={t('users.localFileAccess.field.credentialPrefix')}>
          {renderPrefix(item.credentialHashPrefix, unbound)}
        </Descriptions.Item>
        <Descriptions.Item label={t('users.localFileAccess.field.devicePrefix')}>
          {renderPrefix(item.deviceFingerprintPrefix, unbound)}
        </Descriptions.Item>
        <Descriptions.Item label={t('users.localFileAccess.field.expiresAt')}>
          {formatDateTime(item.expiresAt)}
        </Descriptions.Item>
        <Descriptions.Item label={t('users.localFileAccess.field.createdAt')}>
          {formatDateTime(item.createdAt)}
        </Descriptions.Item>
      </Descriptions>
    </List.Item>
  );
}

export default function LocalFileAccessDrawer({
  user,
  onClose,
}: LocalFileAccessDrawerProps) {
  const { t } = useTranslation();

  const { data, isLoading, error } = useQuery({
    queryKey: ['users-local-file-access', user?.id],
    enabled: user !== null,
    queryFn: ({ signal }) => localFileAccessApi.list(user!.id, signal),
  });

  const items = data?.items ?? [];

  return (
    <Drawer
      open={user !== null}
      title={t('users.localFileAccess.drawer.title', { name: user?.username ?? '' })}
      onClose={onClose}
      size={420}
      destroyOnHidden
    >
      <Typography.Paragraph type="secondary">
        {t('users.localFileAccess.description')}
      </Typography.Paragraph>

      {isLoading ? (
        <div style={{ padding: 24, textAlign: 'center' }}>
          <Spin />
        </div>
      ) : error ? (
        <Alert
          type="error"
          showIcon
          title={t('users.localFileAccess.error')}
          onClose={() => showApiError(error, t('users.localFileAccess.error'))}
        />
      ) : items.length === 0 ? (
        <Empty description={t('users.localFileAccess.empty')} />
      ) : (
        <List
          size="small"
          dataSource={items}
          renderItem={(item) => <AccessTicketCard item={item} t={t} />}
        />
      )}
    </Drawer>
  );
}

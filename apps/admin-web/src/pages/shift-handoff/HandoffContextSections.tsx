/**
 * W6-2 交接快照分区展示（只读）。
 *
 * 新建弹窗的「快照预览」与详情抽屉的「自动采集快照」共用这一份渲染，避免两处
 * 对同一份 JSONB 各写一套解释。`degraded` 非空时**必须**显式提示：分区采集失败
 * 已降级为 0，展示成「真的没有」会误导接班人。
 */
import { Alert, Empty, Space, Tag, Typography } from 'antd';
import { useTranslation } from 'react-i18next';

import type { ShiftHandoffContext } from './types';
import { formatDateTime } from '../../utils/timeFormat';
import { oncallViaLabel, sectionLabel } from './labels';

const { Text } = Typography;

export interface HandoffContextSectionsProps {
  context: ShiftHandoffContext;
}

export default function HandoffContextSections({ context }: HandoffContextSectionsProps) {
  const { t } = useTranslation();
  const degraded = context.degraded ?? [];

  return (
    <Space orientation="vertical" size={16} style={{ width: '100%' }}>
      {degraded.length > 0 && (
        <Alert
          type="warning"
          showIcon
          title={t('shiftHandoff.detail.contextDegraded', {
            sections: degraded.map((section) => sectionLabel(t, section)).join(' / '),
          })}
        />
      )}

      <div>
        <Text strong>{t('shiftHandoff.detail.openTasks', { count: context.openTasks.count })}</Text>
        {context.openTasks.items.length === 0 ? (
          <div>
            <Text type="secondary">{t('shiftHandoff.detail.openTasksEmpty')}</Text>
          </div>
        ) : (
          <Space orientation="vertical" size={4} style={{ width: '100%', marginTop: 4 }}>
            {context.openTasks.items.map((item) => (
              <Space key={item.id} size={8} wrap>
                <span style={{ wordBreak: 'break-all' }}>{item.name || item.id}</span>
                <Tag>{item.status}</Tag>
              </Space>
            ))}
          </Space>
        )}
      </div>

      <Space size={24} wrap>
        <Space orientation="vertical" size={2}>
          <Text type="secondary">{t('shiftHandoff.detail.pendingApprovals')}</Text>
          <Text strong>{context.pendingApprovals.count}</Text>
        </Space>
        <Space orientation="vertical" size={2}>
          <Text type="secondary">{t('shiftHandoff.detail.activeSessions')}</Text>
          <Text strong>{context.activeSessions.count}</Text>
        </Space>
        <Space orientation="vertical" size={2}>
          <Text type="secondary">{t('shiftHandoff.detail.oncall')}</Text>
          {context.oncall.length === 0 ? (
            <Text type="secondary">{t('shiftHandoff.detail.oncallEmpty')}</Text>
          ) : (
            <Space size={8} wrap>
              {context.oncall.map((duty) => (
                <Tag key={duty.scheduleId} color={duty.userId == null ? 'default' : 'blue'}>
                  {`${duty.name} · ${
                    duty.userId == null
                      ? oncallViaLabel(t, 'none')
                      : t('shiftHandoff.oncall.user', { id: duty.userId })
                  } · ${oncallViaLabel(t, duty.via)}`}
                </Tag>
              ))}
            </Space>
          )}
        </Space>
      </Space>

      {context.collectedAt && (
        <Text type="secondary" style={{ fontSize: 12 }}>
          {t('shiftHandoff.detail.collectedAt', { time: formatDateTime(context.collectedAt) })}
        </Text>
      )}

      {degraded.length === 0 && context.openTasks.items.length === 0 && context.oncall.length === 0 && (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={null} style={{ margin: 0 }} />
      )}
    </Space>
  );
}

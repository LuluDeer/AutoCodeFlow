/**
 * W4-2 / UX-OPT-6 单条待办卡片：严重度 Tag + 分类 Tag + 紧急度三档标签与左侧竖条 +
 * 截止时间相对文案 + 微浮交互 + 跳转动作。
 */
import { Button, Space, Tag, Typography } from 'antd';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';

import ApprovalUrgencyBadge, {
  computeApprovalUrgency,
  urgencyRowClassName,
} from '../../components/inbox/ApprovalUrgencyBadge';
import { KIND_LABEL_KEYS, SEVERITY_LABEL_KEYS, SEVERITY_TAG_COLOR } from './meta';
import { formatDueText } from './relativeDue';
import type { MyTodoItem } from './types';

interface TodoItemCardProps {
  item: MyTodoItem;
}

export default function TodoItemCard({ item }: TodoItemCardProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();

  const waitingSince =
    typeof item.meta?.waitingSince === 'string' ? item.meta.waitingSince : null;
  const urgency = computeApprovalUrgency({ waitingSince, dueAt: item.dueAt });
  const urgencyClass = urgencyRowClassName(urgency.level);
  const urgencyLabels = {
    elevated: t('myTodo.urgency.elevated'),
    urgent: t('myTodo.urgency.urgent'),
    dueSoon: t('myTodo.urgency.dueSoon'),
    overdue: t('myTodo.urgency.overdue'),
  };

  return (
    <div
      data-testid="my-todo-card"
      data-urgency-level={urgency.level}
      className={['my-todo-card', 'acf-motion-card-lift', urgencyClass].filter(Boolean).join(' ')}
    >
      <Space orientation="vertical" size="small" style={{ width: '100%' }}>
        <Space wrap size="small">
          <Tag color={SEVERITY_TAG_COLOR[item.severity]}>
            {t(SEVERITY_LABEL_KEYS[item.severity])}
          </Tag>
          <Tag>{t(KIND_LABEL_KEYS[item.kind])}</Tag>
          <ApprovalUrgencyBadge
            waitingSince={waitingSince}
            dueAt={item.dueAt}
            labels={urgencyLabels}
          />
          {item.dueAt ? <span className="my-todo-due">{formatDueText(item.dueAt, t)}</span> : null}
        </Space>
        <Typography.Text strong>{item.title}</Typography.Text>
        <Button size="small" onClick={() => navigate(item.actionUrl)}>
          {t('myTodo.jumpAction')}
        </Button>
      </Space>
    </div>
  );
}

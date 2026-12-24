/**
 * W4-2 单条待办卡片：严重度 Tag + 分类 Tag + 截止时间相对文案 + 跳转动作。
 */
import { Button, Space, Tag, Typography } from 'antd';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';

import { KIND_LABEL_KEYS, SEVERITY_LABEL_KEYS, SEVERITY_TAG_COLOR } from './meta';
import { formatDueText } from './relativeDue';
import type { MyTodoItem } from './types';

interface TodoItemCardProps {
  item: MyTodoItem;
}

export default function TodoItemCard({ item }: TodoItemCardProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();

  return (
    <div className="my-todo-card">
      <Space orientation="vertical" size="small" style={{ width: '100%' }}>
        <Space wrap size="small">
          <Tag color={SEVERITY_TAG_COLOR[item.severity]}>
            {t(SEVERITY_LABEL_KEYS[item.severity])}
          </Tag>
          <Tag>{t(KIND_LABEL_KEYS[item.kind])}</Tag>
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

/**
 * Wave 42 AUTO-1：`run_task` 动作配置面（任务选择器 + 手填 Task ID 兜底）。
 *
 * 任务列表拉取 `/api/tasks?page=1&pageSize=100` 供快速选择；列表加载失败或任务不在
 * 首页时仍可直接粘贴 Task ID（后端在执行时以所有者身份校验存在性与操作权限）。
 */
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Input, Select, Space, Typography } from 'antd';

import { tasksApi } from '../../api/tasks';

interface TaskActionFieldsProps {
  taskId: string;
  onTaskIdChange: (value: string) => void;
}

interface TaskOption {
  value: string;
  label: string;
}

export default function TaskActionFields({
  taskId,
  onTaskIdChange,
}: TaskActionFieldsProps) {
  const { t } = useTranslation();
  const [options, setOptions] = useState<TaskOption[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    let cancelled = false;
    setLoading(true);
    setLoadFailed(false);
    void tasksApi
      .list({ page: 1, pageSize: 100 }, controller.signal)
      .then((result) => {
        if (cancelled) return;
        setOptions(
          (result.items ?? []).map((task) => ({
            value: task.id,
            label: task.name ? `${task.name} · ${task.id.slice(0, 8)}` : task.id,
          })),
        );
      })
      .catch(() => {
        if (cancelled) return;
        setLoadFailed(true);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, []);

  return (
    <Space orientation="vertical" size="small" style={{ width: '100%' }}>
      <div>
        <Typography.Text type="secondary">{t('personalAutomations.tasks.label')}</Typography.Text>
        <Select<string>
          value={taskId || undefined}
          onChange={(value) => onTaskIdChange(value ?? '')}
          loading={loading}
          showSearch
          allowClear
          optionFilterProp="label"
          placeholder={t('personalAutomations.tasks.placeholder')}
          style={{ width: '100%' }}
          aria-label={t('personalAutomations.tasks.ariaSelector')}
          options={options}
          notFoundContent={
            loading
              ? t('personalAutomations.tasks.loading')
              : loadFailed
                ? t('personalAutomations.tasks.loadFailed')
                : t('personalAutomations.tasks.empty')
          }
        />
      </div>
      <div>
        <Typography.Text type="secondary">{t('personalAutomations.tasks.taskIdLabel')}</Typography.Text>
        <Input
          value={taskId}
          onChange={(event) => onTaskIdChange(event.target.value)}
          maxLength={64}
          placeholder={t('personalAutomations.tasks.taskIdPlaceholder')}
          aria-label={t('personalAutomations.tasks.taskIdAria')}
        />
        {loadFailed ? (
          <Typography.Text type="warning" style={{ fontSize: 12 }}>
            {t('personalAutomations.tasks.loadFailedHint')}
          </Typography.Text>
        ) : null}
      </div>
    </Space>
  );
}
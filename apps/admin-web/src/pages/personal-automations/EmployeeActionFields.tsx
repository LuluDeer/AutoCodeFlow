/**
 * Wave 42 AUTO-1：`run_employee` 动作配置面。
 *
 * - 员工选择器：拉取 `/api/employee-desk`（我的可用员工 = 已发布 + 有效授权 + 能力交集非空），
 *   只展示当前用户有 active grant 的员工；加载失败时降级为手填员工 ID；
 * - Prompt 模板编辑器：≤4000 字，附 `{{event.*}}` 变量提示 chips，点击追加；
 * - 可选「会话启动后发摘要通知」勾选。
 */
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Button, Checkbox, Input, Select, Space, Typography } from 'antd';

import { fetchEmployeeDesk } from '../../api/employee-desk';

const PROMPT_MAX = 4000;

const VARIABLE_CHIPS = [
  '{{event.title}}',
  '{{event.summary}}',
  '{{event.source}}',
  '{{event.status}}',
  '{{event.taskId}}',
];

interface EmployeeActionFieldsProps {
  employeeId: string;
  onEmployeeIdChange: (value: string) => void;
  promptTemplate: string;
  onPromptTemplateChange: (value: string) => void;
  notifySummary: boolean;
  onNotifySummaryChange: (value: boolean) => void;
}

interface EmployeeOption {
  value: string;
  label: string;
}

export default function EmployeeActionFields({
  employeeId,
  onEmployeeIdChange,
  promptTemplate,
  onPromptTemplateChange,
  notifySummary,
  onNotifySummaryChange,
}: EmployeeActionFieldsProps) {
  const { t } = useTranslation();
  const [options, setOptions] = useState<EmployeeOption[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    let cancelled = false;
    setLoading(true);
    setLoadFailed(false);
    void fetchEmployeeDesk({ page: 1, pageSize: 100 })
      .then((result) => {
        if (cancelled) return;
        setOptions(
          (result.data ?? []).map((item) => ({
            value: item.employeeId,
            label: item.title ? `${item.name} · ${item.title}` : item.name,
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

  const appendVariable = (variable: string) => {
    if (promptTemplate.length + variable.length > PROMPT_MAX) return;
    const separator =
      promptTemplate.length > 0 && !/\s$/.test(promptTemplate) ? ' ' : '';
    onPromptTemplateChange(`${promptTemplate}${separator}${variable}`.slice(0, PROMPT_MAX));
  };

  return (
    <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
      <div>
        <Typography.Text type="secondary">{t('personalAutomations.employeeFields.digitalEmployee')}</Typography.Text>
        {loadFailed ? (
          <>
            <Alert
              type="warning"
              showIcon
              title={t('personalAutomations.employeeFields.loadFailed')}
            />
            <Input
              value={employeeId}
              onChange={(event) => onEmployeeIdChange(event.target.value)}
              maxLength={64}
              placeholder={t('personalAutomations.employeeFields.employeeIdPlaceholder')}
              aria-label={t('personalAutomations.employeeFields.employeeIdAria')}
            />
          </>
        ) : (
          <Select<string>
            value={employeeId || undefined}
            onChange={(value) => onEmployeeIdChange(value ?? '')}
            loading={loading}
            showSearch
            allowClear
            optionFilterProp="label"
            placeholder={t('personalAutomations.employeeFields.selectEmployee')}
            style={{ width: '100%' }}
            aria-label={t('personalAutomations.employeeFields.digitalEmployee')}
            options={options}
            notFoundContent={
              loading
                ? t('personalAutomations.employeeFields.loading')
                : t('personalAutomations.employeeFields.noEmployees')
            }
          />
        )}
      </div>

      <div>
        <Space
          orientation="horizontal"
          size="small"
          style={{ width: '100%', justifyContent: 'space-between' }}
        >
          <Typography.Text type="secondary">{t('personalAutomations.employeeFields.promptTemplate')}</Typography.Text>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {promptTemplate.length} / {PROMPT_MAX}
          </Typography.Text>
        </Space>
        <Input.TextArea
          value={promptTemplate}
          onChange={(event) => onPromptTemplateChange(event.target.value)}
          rows={7}
          maxLength={PROMPT_MAX}
          placeholder={t('personalAutomations.employeeFields.promptPlaceholder')}
          aria-label={t('personalAutomations.employeeFields.promptTemplateAria')}
        />
      </div>

      <div>
        <Typography.Text type="secondary">{t('personalAutomations.employeeFields.insertVariable')}</Typography.Text>
        <Space wrap size="small" style={{ marginTop: 4 }}>
          {VARIABLE_CHIPS.map((variable) => (
            <Button
              key={variable}
              size="small"
              onClick={() => appendVariable(variable)}
              aria-label={t('personalAutomations.employeeFields.insertVariableAria', { variable })}
            >
              <Typography.Text code>{variable}</Typography.Text>
            </Button>
          ))}
        </Space>
      </div>

      <Checkbox
        checked={notifySummary}
        onChange={(event) => onNotifySummaryChange(event.target.checked)}
      >
        {t('personalAutomations.employeeFields.notifySummary')}
      </Checkbox>
    </Space>
  );
}
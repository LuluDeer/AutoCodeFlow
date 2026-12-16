import { useEffect, useState } from 'react';
import {
  Button,
  Input,
  Select,
  Space,
  Tag,
  Alert,
  Tooltip,
  Typography,
} from 'antd';
import {
  SaveOutlined,
  RocketOutlined,
  PlusOutlined,
  DeleteOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import type {
  EmployeeTriggerConfig,
  EmployeeVersion,
  UpdateVersionPayload,
} from '../../api/employees';
import type { Capability } from '../../api/capabilities';
import '../../i18n';

const { Text } = Typography;
const { TextArea } = Input;

interface VersionEditorProps {
  version: EmployeeVersion;
  capabilities: Capability[];
  capabilitiesLoadError: unknown;
  saving: boolean;
  publishing: boolean;
  /**
   * 员工已归档。归档员工的后端守卫是「不可再新建版本、不可发布」（publish 直接
   * 400），但详情页此前仍给草稿版本渲染可点击的「发布」——用户点确认、填完二次
   * 确认后被后端拒绝。发布入口必须与「新建版本」入口同口径地禁用。
   */
  archived?: boolean;
  onSave: (payload: UpdateVersionPayload) => void;
  onPublish: (version: EmployeeVersion) => void;
}

interface TriggerRow {
  expression: string;
  timezone: string;
}

const DEFAULT_TIMEZONE = 'Asia/Shanghai';

/**
 * 草稿版本编辑器：人格提示词、能力集合、定时触发器行、changelog。
 * 仅 draft 可编辑（后端 PATCH 同样守卫）；published / deprecated 只读展示。
 */
export default function VersionEditor({
  version,
  capabilities,
  capabilitiesLoadError,
  saving,
  publishing,
  archived = false,
  onSave,
  onPublish,
}: VersionEditorProps) {
  const { t } = useTranslation();
  const editable = version.status === 'draft';
  // 归档员工：草稿仍可编辑（后端 PATCH 允许），但发布已被后端拒绝——入口必须
  // 在点击前就不可用，而不是让用户走完二次确认才吃到 400。
  const publishDisabled = archived;

  const [personaPrompt, setPersonaPrompt] = useState(version.personaPrompt ?? '');
  const [capabilitySet, setCapabilitySet] = useState<string[]>(version.capabilitySet ?? []);
  const [triggers, setTriggers] = useState<TriggerRow[]>(
    (version.triggerConfig ?? []).map((c) => ({ expression: c.expression, timezone: c.timezone })),
  );
  const [changelog, setChangelog] = useState(version.changelog ?? '');

  // 切换选中版本时同步本地编辑态（避免上一版本草稿残留到下一行）。
  useEffect(() => {
    setPersonaPrompt(version.personaPrompt ?? '');
    setCapabilitySet(version.capabilitySet ?? []);
    setTriggers(
      (version.triggerConfig ?? []).map((c) => ({ expression: c.expression, timezone: c.timezone })),
    );
    setChangelog(version.changelog ?? '');
  }, [version]);

  const capabilityOptions = capabilities.map((c) => ({
    value: c.key,
    label: `${c.label} (${c.key})`,
  }));

  const updateTrigger = (index: number, patch: Partial<TriggerRow>) => {
    setTriggers((prev) => prev.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  };

  const addTrigger = () => {
    setTriggers((prev) => [...prev, { expression: '', timezone: DEFAULT_TIMEZONE }]);
  };

  const removeTrigger = (index: number) => {
    setTriggers((prev) => prev.filter((_, i) => i !== index));
  };

  const handleSave = () => {
    // 表达式为空的行按「未添加」归一掉：避免空 cron 行落进 triggerConfig，
    // 空时区回落默认值；格式合法性仍由后端 PATCH 守卫。
    const triggerConfig: EmployeeTriggerConfig[] = triggers
      .filter((row) => row.expression.trim() !== '')
      .map((row) => ({
        kind: 'cron',
        expression: row.expression.trim(),
        timezone: row.timezone.trim() || DEFAULT_TIMEZONE,
      }));
    onSave({
      personaPrompt: personaPrompt,
      capabilitySet,
      triggerConfig,
      changelog,
    });
  };

  return (
    <Space orientation="vertical" size={16} style={{ width: '100%' }}>
      {!editable && (
        <Alert type="info" showIcon title={t('empDetail.editor.readonly')} />
      )}

      {capabilitiesLoadError !== null && (
        <Alert
          type="warning"
          showIcon
          title={t('empDetail.editor.capabilitiesLoadFail')}
        />
      )}

      <div>
        <Text strong>{t('empDetail.editor.personaPrompt')}</Text>
        <TextArea
          rows={5}
          value={personaPrompt}
          disabled={!editable}
          placeholder={t('empDetail.editor.personaPromptPlaceholder')}
          onChange={(e) => setPersonaPrompt(e.target.value)}
          style={{ marginTop: 8 }}
        />
      </div>

      <div>
        <Text strong>{t('empDetail.editor.capabilitySet')}</Text>
        <Select
          mode="multiple"
          style={{ width: '100%', marginTop: 8 }}
          disabled={!editable}
          value={capabilitySet}
          showSearch
          optionFilterProp="label"
          placeholder={t('empDetail.editor.capabilityPlaceholder')}
          options={capabilityOptions}
          notFoundContent={t('empDetail.editor.capabilityEmpty')}
          onChange={(values: string[]) => setCapabilitySet(values)}
        />
      </div>

      <div>
        <Text strong>{t('empDetail.editor.triggers')}</Text>
        <Space orientation="vertical" size={8} style={{ width: '100%', marginTop: 8 }}>
          {triggers.map((row, index) => (
            <Space key={index} wrap size={8} align="start">
              <Space orientation="vertical" size={4}>
                <Text type="secondary" style={{ fontSize: 12 }}>
                  {t('empDetail.editor.trigger.expression')}
                </Text>
                <Input
                  placeholder={t('empDetail.editor.trigger.expressionPlaceholder')}
                  value={row.expression}
                  disabled={!editable}
                  onChange={(e) => updateTrigger(index, { expression: e.target.value })}
                  style={{ width: 220 }}
                />
              </Space>
              <Space orientation="vertical" size={4}>
                <Text type="secondary" style={{ fontSize: 12 }}>
                  {t('empDetail.editor.trigger.timezone')}
                </Text>
                <Input
                  placeholder={t('empDetail.editor.trigger.timezonePlaceholder')}
                  value={row.timezone}
                  disabled={!editable}
                  onChange={(e) => updateTrigger(index, { timezone: e.target.value })}
                  style={{ width: 200 }}
                />
              </Space>
              <Button
                type="text"
                size="small"
                danger
                disabled={!editable}
                icon={<DeleteOutlined />}
                onClick={() => removeTrigger(index)}
                aria-label={t('empDetail.editor.trigger.remove')}
              />
            </Space>
          ))}
          <Button
            type="dashed"
            size="small"
            icon={<PlusOutlined />}
            disabled={!editable}
            onClick={addTrigger}
          >
            {t('empDetail.editor.trigger.add')}
          </Button>
        </Space>
      </div>

      <div>
        <Text strong>{t('empDetail.editor.changelog')}</Text>
        <TextArea
          rows={2}
          value={changelog}
          disabled={!editable}
          onChange={(e) => setChangelog(e.target.value)}
          style={{ marginTop: 8 }}
        />
      </div>

      <Space>
        {editable && (
          <Button
            type="primary"
            icon={<SaveOutlined />}
            loading={saving}
            onClick={handleSave}
          >
            {t('empDetail.editor.save')}
          </Button>
        )}
        {editable && (
          <Tooltip title={publishDisabled ? t('empDetail.publishDisabledArchived') : undefined}>
            <Button
              danger
              icon={<RocketOutlined />}
              loading={publishing}
              disabled={publishDisabled}
              onClick={() => onPublish(version)}
              data-testid="publish-version-button"
            >
              {t('empDetail.publish')}
            </Button>
          </Tooltip>
        )}
      </Space>

      {version.status === 'published' && (
        <Tag color="green">{t('empDetail.version.status.published')}</Tag>
      )}
    </Space>
  );
}

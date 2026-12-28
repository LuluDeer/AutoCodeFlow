/* ALLOW: Wave 42 AUTO-1 个人自动化规则编辑器：表单/触发器配置/动作编排集中在本组件，主函数 327 行属本切片新增；拆分属独立重构任务。 */
/**
 * W7-10：个人自动化规则编辑器（新建 / 编辑，Drawer）。
 *
 * Wave 42 AUTO-1 扩展：
 * - schedule 增加可视化 Cron 预设（Weekdays 9:00 / Daily 8:30 / Hourly / Every 30m / Custom）；
 * - webhook 触发：可复制 Webhook URL + Generate / Rotate Token（一次性明文展示）；
 * - run_employee 动作：员工选择器 + Prompt 模板编辑（{{event.*}} 变量 chips）+ 可选摘要通知；
 * - run_task 动作：任务选择器 / Task ID 输入。
 * 触发器 / 动作配置子表单拆到同目录独立组件，主编辑器只负责状态与提交校验。
 */
import { useEffect, useState } from 'react';
import {
  Alert,
  Button,
  Drawer,
  Input,
  Select,
  Space,
  Typography,
} from 'antd';
import { useTranslation } from 'react-i18next';

import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import {
  createPersonalAutomation,
  updatePersonalAutomation,
} from '../../api/personalAutomations';
import CronPresetField from './CronPresetField';
import EmployeeActionFields from './EmployeeActionFields';
import TaskActionFields from './TaskActionFields';
import WebhookTriggerFields from './WebhookTriggerFields';
import { detectCronPreset } from './cronPresets';
import {
  ACTION_TYPE_OPTIONS,
  TRIGGER_TYPE_OPTIONS,
  actionTypeLabel,
  triggerTypeLabel,
} from './labels';
import type {
  CreatePersonalAutomationPayload,
  PersonalAutomation,
  PersonalAutomationActionConfig,
  PersonalAutomationActionType,
  PersonalAutomationTriggerConfig,
  PersonalAutomationTriggerType,
} from './types';

const PROMPT_TEMPLATE_MAX = 4000;

interface PersonalAutomationEditorProps {
  open: boolean;
  /** null = 新建；非 null = 编辑既有规则。 */
  automation: PersonalAutomation | null;
  /** 新建时从精选模板预填的初始值（编辑模式忽略）。 */
  prefill?: CreatePersonalAutomationPayload | null;
  onClose: () => void;
  onSaved: () => void;
  /** Webhook 令牌轮换成功后的回调（刷新列表展示前缀）。 */
  onTokenRotated?: () => void;
}

export default function PersonalAutomationEditor({
  open,
  automation,
  prefill = null,
  onClose,
  onSaved,
  onTokenRotated,
}: PersonalAutomationEditorProps) {
  const { t } = useTranslation();

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [triggerType, setTriggerType] = useState<PersonalAutomationTriggerType>('manual');
  const [taskId, setTaskId] = useState('');
  const [projectId, setProjectId] = useState('');
  const [cron, setCron] = useState('');
  const [cronPreset, setCronPreset] = useState('custom');
  const [keyword, setKeyword] = useState('');
  const [actionType, setActionType] = useState<PersonalAutomationActionType>('record');
  const [notifyTitle, setNotifyTitle] = useState('');
  const [notifyBody, setNotifyBody] = useState('');
  const [employeeId, setEmployeeId] = useState('');
  const [promptTemplate, setPromptTemplate] = useState('');
  const [notifySummary, setNotifySummary] = useState(false);
  const [actionTaskId, setActionTaskId] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    const sourceTrigger = automation?.triggerConfig ?? prefill?.triggerConfig ?? {};
    const sourceAction = automation?.actionConfig ?? prefill?.actionConfig ?? {};
    const nextCron = sourceTrigger.cron ?? '';

    setName(automation?.name ?? prefill?.name ?? '');
    setDescription(automation?.description ?? prefill?.description ?? '');
    setTriggerType(automation?.triggerType ?? prefill?.triggerType ?? 'manual');
    setTaskId(sourceTrigger.taskId ?? '');
    setProjectId(sourceTrigger.projectId ?? '');
    setCron(nextCron);
    setCronPreset(detectCronPreset(nextCron));
    setKeyword(sourceTrigger.keyword ?? '');
    setActionType(automation?.actionType ?? prefill?.actionType ?? 'record');
    setNotifyTitle(sourceAction.title ?? '');
    setNotifyBody(sourceAction.body ?? '');
    setEmployeeId(sourceAction.employeeId ?? '');
    setPromptTemplate(sourceAction.promptTemplate ?? '');
    setNotifySummary(Boolean(sourceAction.notifySummary));
    setActionTaskId(sourceAction.taskId ?? '');
  }, [open, automation, prefill]);

  const handleSave = async () => {
    const trimmedName = name.trim();
    if (!trimmedName) {
      message.error(t('personalAutomations.form.nameRequired'));
      return;
    }
    if (triggerType === 'schedule') {
      const segments = cron.trim().split(/\s+/).filter(Boolean);
      if (segments.length !== 5 && segments.length !== 6) {
        message.error(t('personalAutomations.form.cronRequired'));
        return;
      }
    }
    if (actionType === 'run_employee') {
      if (!employeeId.trim()) {
        message.error(t('personalAutomations.form.employeeRequired'));
        return;
      }
      if (!promptTemplate.trim()) {
        message.error(t('personalAutomations.form.promptRequired'));
        return;
      }
      if (promptTemplate.trim().length > PROMPT_TEMPLATE_MAX) {
        message.error(
          t('personalAutomations.form.promptTooLong', { max: PROMPT_TEMPLATE_MAX }),
        );
        return;
      }
    }
    if (actionType === 'run_task' && !actionTaskId.trim()) {
      message.error(t('personalAutomations.form.taskRequired'));
      return;
    }

    const triggerConfig: PersonalAutomationTriggerConfig = {};
    if (triggerType === 'task_failed' || triggerType === 'approval_pending') {
      if (taskId.trim()) triggerConfig.taskId = taskId.trim();
      if (projectId.trim()) triggerConfig.projectId = projectId.trim();
    }
    if (triggerType === 'schedule' && cron.trim()) triggerConfig.cron = cron.trim();
    if (triggerType === 'mention' && keyword.trim()) triggerConfig.keyword = keyword.trim();
    // 事件规则级冷却窗不在本轮表单里改，编辑时原样保留。
    const cooldownMs =
      automation?.triggerConfig?.cooldownMs ?? prefill?.triggerConfig?.cooldownMs;
    if (typeof cooldownMs === 'number') triggerConfig.cooldownMs = cooldownMs;

    const actionConfig: PersonalAutomationActionConfig = {};
    if (actionType === 'notify') {
      if (notifyTitle.trim()) actionConfig.title = notifyTitle.trim();
      if (notifyBody.trim()) actionConfig.body = notifyBody.trim();
    }
    if (actionType === 'run_employee') {
      actionConfig.employeeId = employeeId.trim();
      actionConfig.promptTemplate = promptTemplate.trim();
      actionConfig.notifySummary = notifySummary;
    }
    if (actionType === 'run_task') {
      actionConfig.taskId = actionTaskId.trim();
    }

    const payload: CreatePersonalAutomationPayload = {
      name: trimmedName,
      description: description.trim() || null,
      triggerType,
      triggerConfig,
      actionType,
      actionConfig,
    };

    setSaving(true);
    try {
      if (automation) {
        await updatePersonalAutomation(automation.id, payload);
        message.success(t('personalAutomations.updateSuccess'));
      } else {
        await createPersonalAutomation(payload);
        message.success(t('personalAutomations.createSuccess'));
      }
      onSaved();
    } catch (error: unknown) {
      showApiError(error);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Drawer
      open={open}
      onClose={onClose}
      size={600}
      keyboard
      destroyOnHidden
      title={
        automation
          ? t('personalAutomations.editTitle')
          : t('personalAutomations.createTitle')
      }
      footer={
        <Space>
          <Button onClick={onClose}>{t('personalAutomations.cancelLabel')}</Button>
          <Button type="primary" loading={saving} onClick={() => void handleSave()}>
            {t('personalAutomations.saveLabel')}
          </Button>
        </Space>
      }
    >
      <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
        <div>
          <Typography.Text type="secondary">{t('personalAutomations.form.name')}</Typography.Text>
          <Input
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={160}
            placeholder={t('personalAutomations.form.namePlaceholder')}
            aria-label={t('personalAutomations.form.name')}
          />
        </div>

        <div>
          <Typography.Text type="secondary">
            {t('personalAutomations.form.description')}
          </Typography.Text>
          <Input.TextArea
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            rows={2}
            maxLength={2000}
            placeholder={t('personalAutomations.form.descriptionPlaceholder')}
            aria-label={t('personalAutomations.form.description')}
          />
        </div>

        <div>
          <Typography.Text type="secondary">
            {t('personalAutomations.form.triggerType')}
          </Typography.Text>
          <Select<PersonalAutomationTriggerType>
            value={triggerType}
            onChange={setTriggerType}
            style={{ width: '100%' }}
            aria-label={t('personalAutomations.form.triggerType')}
            options={TRIGGER_TYPE_OPTIONS.map((type) => ({
              value: type,
              label: triggerTypeLabel(t, type),
            }))}
          />
        </div>

        {triggerType === 'task_failed' || triggerType === 'approval_pending' ? (
          <>
            {triggerType === 'task_failed' ? (
              <div>
                <Typography.Text type="secondary">
                  {t('personalAutomations.form.taskId')}
                </Typography.Text>
                <Input
                  value={taskId}
                  onChange={(event) => setTaskId(event.target.value)}
                  maxLength={64}
                  aria-label={t('personalAutomations.form.taskId')}
                />
              </div>
            ) : null}
            <div>
              <Typography.Text type="secondary">
                {t('personalAutomations.form.projectId')}
              </Typography.Text>
              <Input
                value={projectId}
                onChange={(event) => setProjectId(event.target.value)}
                maxLength={64}
                aria-label={t('personalAutomations.form.projectId')}
              />
            </div>
          </>
        ) : null}

        {triggerType === 'mention' ? (
          <div>
            <Typography.Text type="secondary">
              {t('personalAutomations.form.keyword')}
            </Typography.Text>
            <Input
              value={keyword}
              onChange={(event) => setKeyword(event.target.value)}
              maxLength={120}
              aria-label={t('personalAutomations.form.keyword')}
            />
          </div>
        ) : null}

        {triggerType === 'schedule' ? (
          <>
            <CronPresetField
              presetKey={cronPreset}
              onPresetChange={setCronPreset}
              cron={cron}
              onCronChange={setCron}
              presetsLabel="Schedule preset"
              cronLabel={t('personalAutomations.form.cron')}
              customHint="Standard 5-field cron: minute hour day-of-month month day-of-week"
            />
            <Alert type="info" showIcon title={t('personalAutomations.form.scheduleHint')} />
          </>
        ) : null}

        {triggerType === 'webhook' ? (
          <WebhookTriggerFields
            automationId={automation?.id ?? null}
            tokenPrefix={automation?.webhookTokenPrefix ?? null}
            hasToken={automation?.hasWebhookToken ?? false}
            onRotated={onTokenRotated}
          />
        ) : null}

        {triggerType === 'manual' ? (
          <Alert type="info" showIcon title={t('personalAutomations.form.manualHint')} />
        ) : null}

        <div>
          <Typography.Text type="secondary">
            {t('personalAutomations.form.actionType')}
          </Typography.Text>
          <Select<PersonalAutomationActionType>
            value={actionType}
            onChange={setActionType}
            style={{ width: '100%' }}
            aria-label={t('personalAutomations.form.actionType')}
            options={ACTION_TYPE_OPTIONS.map((type) => ({
              value: type,
              label: actionTypeLabel(t, type),
            }))}
          />
        </div>

        {actionType === 'notify' ? (
          <>
            <div>
              <Typography.Text type="secondary">
                {t('personalAutomations.form.notifyTitle')}
              </Typography.Text>
              <Input
                value={notifyTitle}
                onChange={(event) => setNotifyTitle(event.target.value)}
                maxLength={200}
                aria-label={t('personalAutomations.form.notifyTitle')}
              />
            </div>
            <div>
              <Typography.Text type="secondary">
                {t('personalAutomations.form.notifyBody')}
              </Typography.Text>
              <Input.TextArea
                value={notifyBody}
                onChange={(event) => setNotifyBody(event.target.value)}
                rows={3}
                maxLength={2000}
                aria-label={t('personalAutomations.form.notifyBody')}
              />
            </div>
          </>
        ) : null}

        {actionType === 'record' ? (
          <Alert type="info" showIcon title={t('personalAutomations.form.recordHint')} />
        ) : null}

        {actionType === 'run_employee' ? (
          <EmployeeActionFields
            employeeId={employeeId}
            onEmployeeIdChange={setEmployeeId}
            promptTemplate={promptTemplate}
            onPromptTemplateChange={setPromptTemplate}
            notifySummary={notifySummary}
            onNotifySummaryChange={setNotifySummary}
          />
        ) : null}

        {actionType === 'run_task' ? (
          <TaskActionFields taskId={actionTaskId} onTaskIdChange={setActionTaskId} />
        ) : null}
      </Space>
    </Drawer>
  );
}
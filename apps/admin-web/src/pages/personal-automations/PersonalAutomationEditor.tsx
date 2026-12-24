/**
 * W7-10：个人自动化规则编辑器（新建 / 编辑，Drawer）。
 *
 * 触发配置按触发类型显示简单字段（taskId / projectId / cron / keyword）；
 * schedule 仅存 cron 不调度，前端只做 5/6 段非空校验，完整校验由后端兜底。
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
import { ACTION_TYPE_OPTIONS, TRIGGER_TYPE_OPTIONS, actionTypeLabel, triggerTypeLabel } from './labels';
import type {
  CreatePersonalAutomationPayload,
  PersonalAutomation,
  PersonalAutomationActionConfig,
  PersonalAutomationActionType,
  PersonalAutomationTriggerConfig,
  PersonalAutomationTriggerType,
} from './types';

interface PersonalAutomationEditorProps {
  open: boolean;
  /** null = 新建；非 null = 编辑既有规则。 */
  automation: PersonalAutomation | null;
  onClose: () => void;
  onSaved: () => void;
}

export default function PersonalAutomationEditor({
  open,
  automation,
  onClose,
  onSaved,
}: PersonalAutomationEditorProps) {
  const { t } = useTranslation();

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [triggerType, setTriggerType] = useState<PersonalAutomationTriggerType>('manual');
  const [taskId, setTaskId] = useState('');
  const [projectId, setProjectId] = useState('');
  const [cron, setCron] = useState('');
  const [keyword, setKeyword] = useState('');
  const [actionType, setActionType] = useState<PersonalAutomationActionType>('record');
  const [notifyTitle, setNotifyTitle] = useState('');
  const [notifyBody, setNotifyBody] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setName(automation?.name ?? '');
    setDescription(automation?.description ?? '');
    setTriggerType(automation?.triggerType ?? 'manual');
    setTaskId(automation?.triggerConfig?.taskId ?? '');
    setProjectId(automation?.triggerConfig?.projectId ?? '');
    setCron(automation?.triggerConfig?.cron ?? '');
    setKeyword(automation?.triggerConfig?.keyword ?? '');
    setActionType(automation?.actionType ?? 'record');
    setNotifyTitle(automation?.actionConfig?.title ?? '');
    setNotifyBody(automation?.actionConfig?.body ?? '');
  }, [open, automation]);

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

    const triggerConfig: PersonalAutomationTriggerConfig = {};
    if (triggerType === 'task_failed' || triggerType === 'approval_pending') {
      if (taskId.trim()) triggerConfig.taskId = taskId.trim();
      if (projectId.trim()) triggerConfig.projectId = projectId.trim();
    }
    if (triggerType === 'schedule' && cron.trim()) triggerConfig.cron = cron.trim();
    if (triggerType === 'mention' && keyword.trim()) triggerConfig.keyword = keyword.trim();

    const actionConfig: PersonalAutomationActionConfig = {};
    if (actionType === 'notify') {
      if (notifyTitle.trim()) actionConfig.title = notifyTitle.trim();
      if (notifyBody.trim()) actionConfig.body = notifyBody.trim();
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
      size={560}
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
            <div>
              <Typography.Text type="secondary">
                {t('personalAutomations.form.cron')}
              </Typography.Text>
              <Input
                value={cron}
                onChange={(event) => setCron(event.target.value)}
                maxLength={120}
                placeholder="*/5 * * * *"
                aria-label={t('personalAutomations.form.cron')}
              />
            </div>
            <Alert type="info" showIcon title={t('personalAutomations.form.scheduleHint')} />
          </>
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
        ) : (
          <Alert type="info" showIcon title={t('personalAutomations.form.recordHint')} />
        )}
      </Space>
    </Drawer>
  );
}

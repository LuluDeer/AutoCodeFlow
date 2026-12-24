/**
 * W7-1：公告编辑器（新建 / 编辑，Drawer 使用 `size`，不传 width）。
 *
 * 仅管理员可打开；校验标题 / 正文必填、受众配置与 expiresAt 晚于当前时间。
 * 状态变更（发布 / 归档）由列表或详情抽屉上的独立动作承担，编辑器只提交
 * 内容字段。所有文案走 i18n（unit `announcements`）。
 */
import { useEffect, useState } from 'react';
import dayjs, { type Dayjs } from 'dayjs';
import {
  Button,
  DatePicker,
  Drawer,
  Input,
  Select,
  Space,
  Switch,
  Typography,
} from 'antd';
import { useTranslation } from 'react-i18next';

import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import {
  createAnnouncement,
  updateAnnouncement,
} from '../../api/announcements';
import type {
  Announcement,
  AnnouncementAudienceType,
  AnnouncementPriority,
  CreateAnnouncementPayload,
} from './types';

interface AnnouncementEditorProps {
  open: boolean;
  /** null = 新建；非 null = 编辑既有公告。 */
  announcement: Announcement | null;
  onClose: () => void;
  onSaved: () => void;
}

const PRIORITY_OPTIONS: AnnouncementPriority[] = [
  'normal',
  'important',
  'urgent',
];
const AUDIENCE_OPTIONS: AnnouncementAudienceType[] = [
  'all',
  'role',
  'project',
];

function splitList(value: string): string[] {
  const seen = new Set<string>();
  for (const item of value.split(',')) {
    const trimmed = item.trim();
    if (trimmed) seen.add(trimmed);
  }
  return [...seen];
}

export default function AnnouncementEditor({
  open,
  announcement,
  onClose,
  onSaved,
}: AnnouncementEditorProps) {
  const { t } = useTranslation();

  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [category, setCategory] = useState('');
  const [priority, setPriority] = useState<AnnouncementPriority>('normal');
  const [audienceType, setAudienceType] =
    useState<AnnouncementAudienceType>('all');
  const [audienceRoles, setAudienceRoles] = useState('');
  const [audienceProjects, setAudienceProjects] = useState('');
  const [pinned, setPinned] = useState(false);
  const [expiresAt, setExpiresAt] = useState<Dayjs | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setTitle(announcement?.title ?? '');
    setContent(announcement?.content ?? '');
    setCategory(announcement?.category ?? '');
    setPriority(announcement?.priority ?? 'normal');
    setAudienceType(announcement?.audienceType ?? 'all');
    setAudienceRoles((announcement?.audienceRoles ?? []).join(', '));
    setAudienceProjects((announcement?.audienceProjectIds ?? []).join(', '));
    setPinned(announcement?.pinned ?? false);
    setExpiresAt(announcement?.expiresAt ? dayjs(announcement.expiresAt) : null);
  }, [open, announcement]);

  const handleSave = async () => {
    const trimmedTitle = title.trim();
    if (!trimmedTitle) {
      message.error(t('announcements.form.titleRequired'));
      return;
    }
    const trimmedContent = content.trim();
    if (!trimmedContent) {
      message.error(t('announcements.form.contentRequired'));
      return;
    }

    const roles = splitList(audienceRoles);
    const projects = splitList(audienceProjects);
    if (audienceType === 'role' && roles.length === 0) {
      message.error(t('announcements.form.audienceRequired'));
      return;
    }
    if (audienceType === 'project' && projects.length === 0) {
      message.error(t('announcements.form.audienceRequired'));
      return;
    }
    if (expiresAt && expiresAt.valueOf() <= Date.now()) {
      message.error(t('announcements.form.expiresAtInvalid'));
      return;
    }

    const payload: CreateAnnouncementPayload = {
      title: trimmedTitle,
      content: trimmedContent,
      category: category.trim() || null,
      priority,
      audienceType,
      audienceRoles: audienceType === 'role' ? roles : [],
      audienceProjectIds: audienceType === 'project' ? projects : [],
      pinned,
      expiresAt: expiresAt ? expiresAt.toISOString() : null,
    };

    setSaving(true);
    try {
      if (announcement) {
        await updateAnnouncement(announcement.id, payload);
        message.success(t('announcements.updateSuccess'));
      } else {
        await createAnnouncement(payload);
        message.success(t('announcements.createSuccess'));
      }
      onSaved();
    } catch (error: unknown) {
      showApiError(
        error,
        t(
          announcement
            ? 'announcements.updateFailed'
            : 'announcements.createFailed',
        ),
      );
    } finally {
      setSaving(false);
    }
  };

  const footer = (
    <Space>
      <Button onClick={onClose}>{t('announcements.cancelLabel')}</Button>
      <Button
        type="primary"
        loading={saving}
        onClick={() => void handleSave()}
      >
        {t('announcements.saveLabel')}
      </Button>
    </Space>
  );

  return (
    <Drawer
      open={open}
      size="large"
      title={
        announcement
          ? t('announcements.editTitle')
          : t('announcements.createTitle')
      }
      onClose={onClose}
      footer={footer}
    >
      <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
        <div>
          <Typography.Text type="secondary">
            {t('announcements.form.title')}
          </Typography.Text>
          <Input
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder={t('announcements.form.titlePlaceholder')}
            maxLength={200}
            aria-label={t('announcements.form.title')}
          />
        </div>

        <div>
          <Typography.Text type="secondary">
            {t('announcements.form.content')}
          </Typography.Text>
          <Input.TextArea
            value={content}
            onChange={(event) => setContent(event.target.value)}
            placeholder={t('announcements.form.contentPlaceholder')}
            rows={8}
            maxLength={50000}
            aria-label={t('announcements.form.content')}
          />
        </div>

        <Space wrap size="middle" align="start">
          <div>
            <Typography.Text type="secondary">
              {t('announcements.form.category')}
            </Typography.Text>
            <div>
              <Input
                value={category}
                onChange={(event) => setCategory(event.target.value)}
                placeholder={t('announcements.form.categoryPlaceholder')}
                maxLength={32}
                style={{ minWidth: 220 }}
                aria-label={t('announcements.form.category')}
              />
            </div>
          </div>
          <div>
            <Typography.Text type="secondary">
              {t('announcements.form.priority')}
            </Typography.Text>
            <div>
              <Select<AnnouncementPriority>
                value={priority}
                onChange={(value) => setPriority(value)}
                style={{ minWidth: 160 }}
                aria-label={t('announcements.form.priority')}
                options={PRIORITY_OPTIONS.map((value) => ({
                  value,
                  label: t(`announcements.priority.${value}`),
                }))}
              />
            </div>
          </div>
          <div>
            <Typography.Text type="secondary">
              {t('announcements.form.audienceType')}
            </Typography.Text>
            <div>
              <Select<AnnouncementAudienceType>
                value={audienceType}
                onChange={(value) => setAudienceType(value)}
                style={{ minWidth: 180 }}
                aria-label={t('announcements.form.audienceType')}
                options={AUDIENCE_OPTIONS.map((value) => ({
                  value,
                  label: t(`announcements.audience.${value}`),
                }))}
              />
            </div>
          </div>
        </Space>

        <Typography.Text type="secondary">
          {t('announcements.form.audienceHint')}
        </Typography.Text>

        {audienceType === 'role' ? (
          <div>
            <Typography.Text type="secondary">
              {t('announcements.form.audienceRoles')}
            </Typography.Text>
            <Input
              value={audienceRoles}
              onChange={(event) => setAudienceRoles(event.target.value)}
              placeholder={t('announcements.form.audienceRolesPlaceholder')}
              aria-label={t('announcements.form.audienceRoles')}
            />
          </div>
        ) : null}

        {audienceType === 'project' ? (
          <div>
            <Typography.Text type="secondary">
              {t('announcements.form.audienceProjects')}
            </Typography.Text>
            <Input
              value={audienceProjects}
              onChange={(event) => setAudienceProjects(event.target.value)}
              placeholder={t('announcements.form.audienceProjectsPlaceholder')}
              aria-label={t('announcements.form.audienceProjects')}
            />
          </div>
        ) : null}

        <Space wrap size="middle" align="start">
          <div>
            <Typography.Text type="secondary">
              {t('announcements.form.expiresAt')}
            </Typography.Text>
            <div>
              <DatePicker
                showTime
                value={expiresAt}
                onChange={(value) => setExpiresAt(value)}
                placeholder={t('announcements.form.expiresAtPlaceholder')}
                aria-label={t('announcements.form.expiresAt')}
              />
            </div>
          </div>
          <div>
            <Space size="small">
              <Switch
                checked={pinned}
                onChange={(checked) => setPinned(checked)}
                aria-label={t('announcements.form.pinned')}
              />
              <Typography.Text>{t('announcements.form.pinned')}</Typography.Text>
            </Space>
            <div>
              <Typography.Text type="secondary">
                {t('announcements.form.pinnedHint')}
              </Typography.Text>
            </div>
          </div>
        </Space>
      </Space>
    </Drawer>
  );
}

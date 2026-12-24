/**
 * W7-6：反馈提交 / 编辑抽屉。
 *
 * 新建可设置匿名（匿名提交后其他用户看不到提交人与联系方式）；编辑仅改
 * title / content / category / contact（匿名属性创建后不可更改）。
 * 文案全走 i18n（unit `userFeedback`）。
 */
import { useEffect, useState } from 'react';
import { Button, Drawer, Input, Select, Space, Switch, Typography } from 'antd';
import { useTranslation } from 'react-i18next';

import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import {
  createUserFeedback,
  updateUserFeedback,
} from '../../api/userFeedback';
import {
  USER_FEEDBACK_CATEGORIES,
  type UserFeedback,
  type UserFeedbackCategory,
} from './types';

interface UserFeedbackEditorDrawerProps {
  open: boolean;
  /** null = 新建；非 null = 编辑既有反馈。 */
  feedback: UserFeedback | null;
  onClose: () => void;
  onSaved: (saved: UserFeedback) => void;
}

export default function UserFeedbackEditorDrawer({
  open,
  feedback,
  onClose,
  onSaved,
}: UserFeedbackEditorDrawerProps) {
  const { t } = useTranslation();

  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [category, setCategory] = useState<UserFeedbackCategory>('other');
  const [anonymous, setAnonymous] = useState(false);
  const [contact, setContact] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setTitle(feedback?.title ?? '');
    setContent(feedback?.content ?? '');
    setCategory(feedback?.category ?? 'other');
    setAnonymous(false);
    setContact(feedback?.contact ?? '');
  }, [open, feedback]);

  const handleSave = async () => {
    const titleValue = title.trim();
    const contentValue = content.trim();
    if (!titleValue) {
      message.error(t('userFeedback.form.titleRequired'));
      return;
    }
    if (!contentValue) {
      message.error(t('userFeedback.form.contentRequired'));
      return;
    }
    const contactValue = contact.trim() || null;

    setSaving(true);
    try {
      let saved: UserFeedback;
      if (feedback) {
        saved = await updateUserFeedback(feedback.id, {
          title: titleValue,
          content: contentValue,
          category,
          contact: contactValue,
        });
        message.success(t('userFeedback.updateSuccess'));
      } else {
        saved = await createUserFeedback({
          title: titleValue,
          content: contentValue,
          category,
          anonymous,
          contact: contactValue,
        });
        message.success(t('userFeedback.createSuccess'));
      }
      onSaved(saved);
    } catch (error: unknown) {
      showApiError(error);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Drawer
      open={open}
      title={feedback ? t('userFeedback.editTitle') : t('userFeedback.createTitle')}
      onClose={onClose}
      size={560}
      destroyOnHidden
      footer={
        <Space
          orientation="horizontal"
          size="small"
          style={{ justifyContent: 'flex-end', width: '100%' }}
        >
          <Button onClick={onClose}>{t('userFeedback.cancelLabel')}</Button>
          <Button type="primary" loading={saving} onClick={() => void handleSave()}>
            {t('userFeedback.saveLabel')}
          </Button>
        </Space>
      }
    >
      <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
        <Space orientation="vertical" size={4} style={{ width: '100%' }}>
          <Typography.Text strong>{t('userFeedback.form.title')}</Typography.Text>
          <Input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder={t('userFeedback.form.titlePlaceholder')}
            aria-label={t('userFeedback.form.title')}
            maxLength={200}
          />
        </Space>

        <Space orientation="vertical" size={4} style={{ width: '100%' }}>
          <Typography.Text strong>{t('userFeedback.form.content')}</Typography.Text>
          <Input.TextArea
            value={content}
            onChange={(e) => setContent(e.target.value)}
            placeholder={t('userFeedback.form.contentPlaceholder')}
            aria-label={t('userFeedback.form.content')}
            rows={8}
            maxLength={20000}
          />
        </Space>

        <Space orientation="vertical" size={4} style={{ width: '100%' }}>
          <Typography.Text strong>{t('userFeedback.form.category')}</Typography.Text>
          <Select<UserFeedbackCategory>
            value={category}
            onChange={setCategory}
            aria-label={t('userFeedback.form.category')}
            style={{ width: '100%' }}
            options={USER_FEEDBACK_CATEGORIES.map((value) => ({
              value,
              label: t(`userFeedback.category.${value}`),
            }))}
          />
        </Space>

        {!feedback ? (
          <Space orientation="vertical" size={4} style={{ width: '100%' }}>
            <Space size="small">
              <Switch
                checked={anonymous}
                onChange={setAnonymous}
                aria-label={t('userFeedback.form.anonymous')}
              />
              <Typography.Text strong>{t('userFeedback.form.anonymous')}</Typography.Text>
            </Space>
            <Typography.Text type="secondary">
              {t('userFeedback.anonymousHint')}
            </Typography.Text>
          </Space>
        ) : null}

        <Space orientation="vertical" size={4} style={{ width: '100%' }}>
          <Typography.Text strong>{t('userFeedback.form.contact')}</Typography.Text>
          <Input
            value={contact}
            onChange={(e) => setContact(e.target.value)}
            placeholder={t('userFeedback.form.contactPlaceholder')}
            aria-label={t('userFeedback.form.contact')}
            maxLength={200}
          />
        </Space>
      </Space>
    </Drawer>
  );
}

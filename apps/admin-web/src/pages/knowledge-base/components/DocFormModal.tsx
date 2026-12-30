/**
 * R40-S4 KB Docs：新建 / 编辑文档表单弹窗。
 *
 * 编辑态携带乐观锁 version；提交时由页面层调用 api.create / api.update，
 * 409 版本冲突由页面层统一 toast 并触发刷新。
 */
import { useEffect, useMemo, useRef, useState, useCallback } from 'react';
import { useFormValidationA11y } from '../../../utils/formValidationA11y';
import { prefersReducedMotion } from '../../../utils/scroll-reduced';
import { Form, Input, Modal, Select } from 'antd';
import { useTranslation } from 'react-i18next';
import type { KbDoc, KbDocVisibility, ProjectOption } from '../types';

export interface DocFormValues {
  title: string;
  folder: string;
  tags: string[];
  visibility: KbDocVisibility;
  projectId?: string;
  aclUserIds: number[];
  content: string;
}

interface DocFormModalProps {
  open: boolean;
  mode: 'create' | 'edit';
  doc: KbDoc | null;
  projects: ProjectOption[];
  submitting: boolean;
  onClose: () => void;
  onSubmit: (values: DocFormValues) => void;
}

/** 逗号分隔的用户 id 文本 ↔ number[] 归一。 */
function parseAclText(text: string): number[] {
  const seen = new Set<number>();
  for (const part of text.split(',')) {
    const n = Number.parseInt(part.trim(), 10);
    if (Number.isInteger(n) && n > 0) seen.add(n);
  }
  return [...seen];
}

export default function DocFormModal({
  open,
  mode,
  doc,
  projects,
  submitting,
  onClose,
  onSubmit,
}: DocFormModalProps) {
  const { t } = useTranslation();
  const [form] = Form.useForm();
  const isEdit = mode === 'edit';
  const formA11yRef = useRef<HTMLDivElement>(null);
  const [formA11yMounted, setFormA11yMounted] = useState(false);
  const setFormA11yNode = useCallback((el: HTMLDivElement | null) => {
    formA11yRef.current = el;
    setFormA11yMounted((prev) => (prev === !!el ? prev : !!el));
  }, []);
  const [validationFailCount, setValidationFailCount] = useState(0);
  useFormValidationA11y(
    formA11yRef,
    'kb-doc-form',
    validationFailCount ? `validation-failed-${validationFailCount}` : '',
    prefersReducedMotion(),
    formA11yMounted,
  );

  const visibilityOptions = useMemo(
    () => [
      {
        value: 'private' as const,
        label: t('knowledgeBase.visibility.private'),
      },
      {
        value: 'project' as const,
        label: t('knowledgeBase.visibility.project'),
      },
      {
        value: 'authenticated' as const,
        label: t('knowledgeBase.visibility.authenticated'),
      },
    ],
    [t],
  );

  useEffect(() => {
    if (!open) return;
    if (isEdit && doc) {
      form.setFieldsValue({
        title: doc.title,
        folder: doc.folder,
        tags: doc.tags,
        visibility: doc.visibility,
        projectId: doc.projectId ?? undefined,
        aclText: doc.aclUserIds.join(', '),
        content: doc.content,
      });
    } else {
      form.setFieldsValue({
        title: '',
        folder: '',
        tags: [],
        visibility: 'private',
        projectId: undefined,
        aclText: '',
        content: '',
      });
    }
  }, [open, isEdit, doc, form]);

  const handleOk = async () => {
    let values: DocFormValues & { aclText?: string };
    try {
      values = await form.validateFields() as DocFormValues & { aclText?: string };
    } catch {
      setValidationFailCount((n) => n + 1);
      return;
    }
    onSubmit({
      title: values.title.trim(),
      folder: (values.folder ?? '').trim(),
      tags: Array.isArray(values.tags) ? values.tags : [],
      visibility: values.visibility,
      projectId: values.visibility === 'project' ? values.projectId : undefined,
      aclUserIds: parseAclText(values.aclText ?? ''),
      content: values.content,
    });
  };

  return (
    <Modal
      open={open}
      title={
        isEdit
          ? t('knowledgeBase.form.editTitle')
          : t('knowledgeBase.form.createTitle')
      }
      onCancel={onClose}
      onOk={handleOk}
      okText={
        isEdit ? t('knowledgeBase.form.save') : t('knowledgeBase.form.create')
      }
      cancelText={t('knowledgeBase.form.cancel')}
      confirmLoading={submitting}
      destroyOnHidden
      width={640}
    >
      <div ref={setFormA11yNode}>
      <Form form={form} layout="vertical" preserve={false}>
        <Form.Item
          label={t('knowledgeBase.form.title')}
          name="title"
          rules={[
            { required: true, message: t('knowledgeBase.form.titleRequired') },
            { max: 200 },
          ]}
        >
          <Input
            maxLength={200}
            placeholder={t('knowledgeBase.form.titlePlaceholder')}
          />
        </Form.Item>

        <Form.Item
          label={t('knowledgeBase.form.folder')}
          name="folder"
          rules={[{ max: 500 }]}
        >
          <Input placeholder={t('knowledgeBase.form.folderPlaceholder')} />
        </Form.Item>

        <Form.Item label={t('knowledgeBase.form.tags')} name="tags">
          <Select
            mode="tags"
            placeholder={t('knowledgeBase.form.tagsPlaceholder')}
            allowClear
          />
        </Form.Item>

        <Form.Item
          label={t('knowledgeBase.form.visibility')}
          name="visibility"
          rules={[{ required: true }]}
        >
          <Select options={visibilityOptions} />
        </Form.Item>

        <Form.Item shouldUpdate>
          {() =>
            form.getFieldValue('visibility') === 'project' ? (
              <Form.Item
                label={t('knowledgeBase.form.project')}
                name="projectId"
                rules={[
                  {
                    required: true,
                    message: t('knowledgeBase.form.projectRequired'),
                  },
                ]}
              >
                <Select
                  options={projects.map((p) => ({
                    value: p.id,
                    label: p.name,
                  }))}
                  placeholder={t('knowledgeBase.form.projectPlaceholder')}
                />
              </Form.Item>
            ) : null
          }
        </Form.Item>

        <Form.Item
          label={t('knowledgeBase.form.acl')}
          name="aclText"
          extra={t('knowledgeBase.form.aclHelp')}
        >
          <Input placeholder={t('knowledgeBase.form.aclPlaceholder')} />
        </Form.Item>

        <Form.Item
          label={t('knowledgeBase.form.content')}
          name="content"
          rules={[
            {
              required: true,
              message: t('knowledgeBase.form.contentRequired'),
            },
          ]}
        >
          <Input.TextArea
            rows={12}
            maxLength={20000}
            placeholder={t('knowledgeBase.form.contentPlaceholder')}
          />
        </Form.Item>
      </Form>
      </div>
    </Modal>
  );
}

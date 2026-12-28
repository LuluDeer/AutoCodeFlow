/**
 * SOP 发布确认弹窗（外提自 SopsPage，守页面体量棘轮）。
 *
 * 保留既有 A11Y-SOPS-01 字段标签（`sops-publish-bump` / `sops-publish-changelog`）、
 * `aria-busy` 与 `maxLength={2000}` 契约完全不变。
 */
import { Form, Input, Modal, Select, Space, Typography } from 'antd';
import { useTranslation } from 'react-i18next';
import type { Sop } from '../../api/sops';

const { Text } = Typography;

const PUBLISH_FIELD_ID = {
  bump: 'sops-publish-bump',
  changelog: 'sops-publish-changelog',
} as const;

export interface PublishSopFormState {
  bump: 'patch' | 'minor' | 'major';
  changelog: string;
}

export interface PublishSopModalProps {
  target: Sop | null;
  form: PublishSopFormState;
  onFormChange: (next: PublishSopFormState) => void;
  submitting: boolean;
  onSubmit: () => void;
  onCancel: () => void;
}

export default function PublishSopModal({
  target,
  form,
  onFormChange,
  submitting,
  onSubmit,
  onCancel,
}: PublishSopModalProps) {
  const { t } = useTranslation();

  return (
    <Modal
      title={t('sops.publish.title', { slug: target?.slug ?? '' })}
      open={target !== null}
      onOk={onSubmit}
      onCancel={onCancel}
      confirmLoading={submitting}
      // A11Y: antd v6 confirmLoading 不下发 aria-busy，发布在途读屏需显式「忙」提示。
      okButtonProps={{ 'aria-busy': submitting }}
      width={560}
      okText={t('sops.publish.confirmBtn')}
    >
      {/* A11Y-SOPS-01：版本档位与变更说明补可见标签 */}
      <Form layout="vertical" component={false}>
        <Space orientation="vertical" style={{ width: '100%' }} size="small">
          <Form.Item
            label={t('sops.field.publishBump')}
            htmlFor={PUBLISH_FIELD_ID.bump}
            style={{ marginBottom: 0 }}
          >
            <Select
              id={PUBLISH_FIELD_ID.bump}
              style={{ width: '100%' }}
              value={form.bump}
              onChange={(v) => onFormChange({ ...form, bump: v })}
              options={[
                { value: 'patch', label: t('sops.publish.bump.patch') },
                { value: 'minor', label: t('sops.publish.bump.minor') },
                { value: 'major', label: t('sops.publish.bump.major') },
              ]}
            />
          </Form.Item>
          <Form.Item
            label={t('sops.field.publishChangelog')}
            htmlFor={PUBLISH_FIELD_ID.changelog}
            style={{ marginBottom: 0 }}
          >
            <Input.TextArea
              id={PUBLISH_FIELD_ID.changelog}
              rows={3}
              placeholder={t('sops.publish.changelogPlaceholder')}
              value={form.changelog}
              // maxLength 对齐 PublishSopDto @MaxLength(2000)
              maxLength={2000}
              onChange={(e) => onFormChange({ ...form, changelog: e.target.value })}
            />
          </Form.Item>
          <Text type="secondary">{t('sops.publish.note')}</Text>
        </Space>
      </Form>
    </Modal>
  );
}

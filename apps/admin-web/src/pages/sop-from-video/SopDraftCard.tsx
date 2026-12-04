/**
 * 视频转 SOP 的**草稿编辑卡** —— 从 `SopFromVideoPage` 外提。
 *
 * 为什么单独成文件：`SopFromVideoPage` 在 `scripts/source-size-baseline.json`
 * 里是**逐文件棘轮**（nonCommentLines 498 / functionLines 533，只减不增），
 * 本轮实测 503 / 541 双双越线。本卡是页内唯一一块**只读 props、不碰会话状态**
 * 的表单区：字段值全部来自 page 的 antd form 实例，提交动作由 page 传入。
 *
 * 纯搬移：`Form`/`Form.Item` 的 `name`/`rules`（含 slug 的
 * `/^[a-z0-9][a-z0-9-]{0,127}$/`）、`maxLength`（255/128）、rows（12/6）、
 * assumptions 的 `<ul>` 结构、i18n key 与「保存 / 去 SOP 列表」两个按钮的
 * 文案与顺序全部逐字保留；`data-testid` 一个未动。
 */
import { Alert, Button, Card, Col, Form, Input, Row, Space, Typography } from 'antd';
import type { FormInstance } from 'antd';
import { useTranslation } from 'react-i18next';
import type { SopSessionDraft } from '../../api/ai';

export interface SopDraftCardProps {
  draft: SopSessionDraft;
  form: FormInstance<{
    title: string;
    slug: string;
    bodyMarkdown: string;
    frontMatterYaml: string;
  }>;
  saving: boolean;
  onSave: () => void;
  onOpenSops: () => void;
}

export default function SopDraftCard({
  draft,
  form,
  saving,
  onSave,
  onOpenSops,
}: SopDraftCardProps) {
  const { t } = useTranslation();

  return (
    <Card size="small" title={t('sopFromVideo.draft.title')} style={{ marginTop: 8 }}>
      {draft.assumptions.length > 0 && (
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 12 }}
          title={t('sopFromVideo.draft.assumptions')}
          description={
            <ul style={{ margin: 0, paddingLeft: 18 }}>
              {draft.assumptions.map((a) => (
                <li key={a}>{a}</li>
              ))}
            </ul>
          }
        />
      )}
      <Typography.Paragraph type="secondary">
        {t('sopFromVideo.draft.model', {
          provider: draft.provider,
          model: draft.model,
        })}
      </Typography.Paragraph>
      <Form form={form} layout="vertical">
        <Row gutter={12}>
          <Col span={14}>
            <Form.Item
              name="title"
              label={t('sopFromVideo.draft.sopTitle')}
              rules={[{ required: true }]}
            >
              <Input maxLength={255} />
            </Form.Item>
          </Col>
          <Col span={10}>
            <Form.Item
              name="slug"
              label={t('sopFromVideo.draft.slug')}
              rules={[
                { required: true },
                {
                  pattern: /^[a-z0-9][a-z0-9-]{0,127}$/,
                  message: t('sopFromVideo.draft.slug'),
                },
              ]}
            >
              <Input maxLength={128} />
            </Form.Item>
          </Col>
        </Row>
        <Form.Item
          name="bodyMarkdown"
          label={t('sopFromVideo.draft.body')}
          rules={[{ required: true }]}
        >
          <Input.TextArea rows={12} />
        </Form.Item>
        <Form.Item
          name="frontMatterYaml"
          label={t('sopFromVideo.draft.frontMatter')}
        >
          <Input.TextArea rows={6} />
        </Form.Item>
        <Space>
          <Button type="primary" loading={saving} onClick={onSave}>
            {t('sopFromVideo.save')}
          </Button>
          <Button onClick={onOpenSops}>
            {t('sopFromVideo.openSops')}
          </Button>
        </Space>
      </Form>
    </Card>
  );
}

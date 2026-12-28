/**
 * R40-S4 KB Docs：文档详情阅读抽屉。
 *
 * 纯文本安全预览：无 markdown 渲染依赖，正文以 `<pre>` 白名单样式直出，
 * 不使用 dangerouslySetInnerHTML。编辑 / 归档 / 历史版本入口由页面层接线。
 */
import { Button, Drawer, Space, Tag, Typography } from 'antd';
import {
  HistoryOutlined,
  EditOutlined,
  InboxOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import type { KbDoc } from '../types';
import SensitivityTag from './SensitivityTag';

interface DocDetailDrawerProps {
  doc: KbDoc | null;
  canWrite: boolean;
  onClose: () => void;
  onEdit: (doc: KbDoc) => void;
  onArchive: (doc: KbDoc) => void;
  onShowHistory: (doc: KbDoc) => void;
}

const { Title, Text, Paragraph } = Typography;

export default function DocDetailDrawer({
  doc,
  canWrite,
  onClose,
  onEdit,
  onArchive,
  onShowHistory,
}: DocDetailDrawerProps) {
  const { t } = useTranslation();

  const visibilityLabel =
    doc && typeof doc.visibility === 'string' && doc.visibility.trim()
      ? t(`knowledgeBase.visibility.${doc.visibility}`)
      : '';

  return (
    <Drawer
      open={!!doc}
      title={doc?.title ?? t('knowledgeBase.detail.title')}
      onClose={onClose}
      size={560}
      destroyOnHidden
    >
      {doc && (
        <Space orientation="vertical" size={16} style={{ width: '100%' }}>
          <Space wrap size={[8, 8]}>
            {visibilityLabel ? <Tag>{visibilityLabel}</Tag> : null}
            <SensitivityTag value={doc.sensitivity} showUnmarked />
            {doc.folder ? <Tag>{doc.folder}</Tag> : null}
            {(Array.isArray(doc.tags) ? doc.tags : []).map((tag) => (
              <Tag key={tag}>{tag}</Tag>
            ))}
          </Space>

          <Text type="secondary">
            {t('knowledgeBase.detail.meta', {
              version: doc.version,
              updatedAt: doc.updatedAt,
            })}
          </Text>

          <Paragraph>
            <pre
              style={{
                whiteSpace: 'pre-wrap',
                wordBreak: 'break-word',
                fontFamily: 'inherit',
                margin: 0,
              }}
            >
              {doc.content}
            </pre>
          </Paragraph>

          <Space wrap>
            {canWrite && (
              <Button icon={<EditOutlined />} onClick={() => onEdit(doc)}>
                {t('knowledgeBase.detail.edit')}
              </Button>
            )}
            {canWrite && (
              <Button
                danger
                icon={<InboxOutlined />}
                onClick={() => onArchive(doc)}
              >
                {t('knowledgeBase.detail.archive')}
              </Button>
            )}
            <Button
              icon={<HistoryOutlined />}
              onClick={() => onShowHistory(doc)}
            >
              {t('knowledgeBase.detail.history')}
            </Button>
          </Space>

          <Title level={5}>{t('knowledgeBase.detail.contentHeading')}</Title>
        </Space>
      )}
    </Drawer>
  );
}

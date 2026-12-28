/**
 * R40-S4 KB Docs：历史版本抽屉。
 *
 * 版本下拉切换查看快照；恢复仅 owner / ACL / ADMIN 可见。恢复生成新快照，
 * 既有历史不被篡改。
 */
import { useCallback, useEffect, useState } from 'react';
import {
  Button,
  Drawer,
  Empty,
  Select,
  Space,
  Tag,
  Typography,
  message,
} from 'antd';
import { useTranslation } from 'react-i18next';
import { kbDocsApi } from '../api';
import type { KbDoc, KbDocVersion } from '../types';
import { showApiError } from '../../../utils/error';

interface DocHistoryDrawerProps {
  doc: KbDoc | null;
  canWrite: boolean;
  onClose: () => void;
  onRestored: () => void;
}

const { Text, Paragraph } = Typography;

export default function DocHistoryDrawer({
  doc,
  canWrite,
  onClose,
  onRestored,
}: DocHistoryDrawerProps) {
  const { t } = useTranslation();
  const [versions, setVersions] = useState<KbDocVersion[]>([]);
  const [selected, setSelected] = useState<KbDocVersion | null>(null);
  const [loading, setLoading] = useState(false);
  const [restoring, setRestoring] = useState(false);

  const load = useCallback(
    async (docId: string) => {
      setLoading(true);
      try {
        const list = await kbDocsApi.listVersions(docId);
        setVersions(list);
        setSelected(list[0] ?? null);
      } catch (err) {
        showApiError(err, t('knowledgeBase.history.loadFailed'));
      } finally {
        setLoading(false);
      }
    },
    [t],
  );

  useEffect(() => {
    if (doc) void load(doc.id);
  }, [doc, load]);

  const handleRestore = async () => {
    if (!doc || !selected) return;
    setRestoring(true);
    try {
      await kbDocsApi.restore(doc.id, selected.version);
      message.success(
        t('knowledgeBase.history.restoreOk', { version: selected.version }),
      );
      onRestored();
      onClose();
    } catch (err) {
      showApiError(err, t('knowledgeBase.history.restoreFailed'));
    } finally {
      setRestoring(false);
    }
  };

  return (
    <Drawer
      open={!!doc}
      title={t('knowledgeBase.history.title', { title: doc?.title ?? '' })}
      onClose={onClose}
      size={560}
      destroyOnHidden
    >
      {doc && (
        <Space orientation="vertical" size={16} style={{ width: '100%' }}>
          <Select
            style={{ width: '100%' }}
            loading={loading}
            value={selected?.version}
            onChange={(version: number) =>
              setSelected(versions.find((v) => v.version === version) ?? null)
            }
            options={versions.map((v) => ({
              value: v.version,
              label: `v${v.version} · ${v.createdAt}`,
            }))}
          />

          {selected ? (
            <>
              <Space wrap size={[8, 8]}>
                <Text strong>v{selected.version}</Text>
                {selected.folder ? <Tag>{selected.folder}</Tag> : null}
                {selected.tags.map((tag) => (
                  <Tag key={tag}>{tag}</Tag>
                ))}
              </Space>
              <Paragraph>{selected.title}</Paragraph>
              <Paragraph>
                <pre
                  style={{
                    whiteSpace: 'pre-wrap',
                    wordBreak: 'break-word',
                    fontFamily: 'inherit',
                    margin: 0,
                  }}
                >
                  {selected.content}
                </pre>
              </Paragraph>
              {canWrite && (
                <Button onClick={handleRestore} loading={restoring} danger>
                  {t('knowledgeBase.history.restoreBtn', {
                    version: selected.version,
                  })}
                </Button>
              )}
            </>
          ) : (
            <Empty description={t('knowledgeBase.history.empty')} />
          )}
        </Space>
      )}
    </Drawer>
  );
}

import { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Input, Modal, Space, Typography } from 'antd';
import { useTranslation } from 'react-i18next';

import { fetchPublicKbShare } from '../../api/kbShares';
import { formatDateTime } from '../../utils/timeFormat';
import { extractShareToken, httpStatusOf } from './labels';
import type { KbSharePublicSnapshot } from './types';

interface Props {
  open: boolean;
  initialToken: string | null;
  onClose: () => void;
}

export default function KbSharePreviewModal({ open, initialToken, onClose }: Props) {
  const { t } = useTranslation();
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [snapshot, setSnapshot] = useState<KbSharePublicSnapshot | null>(null);
  const [errorText, setErrorText] = useState<string | null>(null);

  const runPreview = useCallback(
    async (raw: string) => {
      const token = extractShareToken(raw);
      if (!token) {
        setErrorText(t('kbShares.preview.empty'));
        setSnapshot(null);
        return;
      }
      setLoading(true);
      setErrorText(null);
      try {
        const data = await fetchPublicKbShare(token);
        setSnapshot(data);
      } catch (error: unknown) {
        setSnapshot(null);
        const status = httpStatusOf(error);
        if (status === 410) setErrorText(t('kbShares.preview.unavailable'));
        else if (status === 404) setErrorText(t('kbShares.preview.notFound'));
        else setErrorText(t('kbShares.actionFailed'));
      } finally {
        setLoading(false);
      }
    },
    [t],
  );

  useEffect(() => {
    if (!open) return;
    setInput(initialToken ?? '');
    setSnapshot(null);
    setErrorText(null);
    if (initialToken) void runPreview(initialToken);
  }, [open, initialToken, runPreview]);

  return (
    <Modal
      title={t('kbShares.preview.title')}
      open={open}
      onCancel={onClose}
      footer={null}
      width={720}
    >
      <Space orientation="vertical" style={{ width: '100%' }} size={12}>
        <Typography.Text type="secondary">{t('kbShares.preview.hint')}</Typography.Text>
        <Space.Compact style={{ width: '100%' }}>
          <Input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder={t('kbShares.preview.placeholder')}
            data-testid="kb-share-preview-input"
          />
          <Button type="primary" loading={loading} onClick={() => void runPreview(input)}>
            {t('kbShares.preview.submit')}
          </Button>
        </Space.Compact>
        {errorText && (
          <Alert
            type="error"
            showIcon
            title={errorText}
            data-testid="kb-share-preview-error"
          />
        )}
        {snapshot && (
          <div data-testid="kb-share-preview-snapshot">
            <Typography.Title level={4}>{snapshot.title}</Typography.Title>
            <Typography.Text type="secondary">
              {t('kbShares.preview.expiresAt')}: {formatDateTime(snapshot.expiresAt)}
            </Typography.Text>
            <Typography.Paragraph
              style={{ whiteSpace: 'pre-wrap', marginTop: 12 }}
              ellipsis={{ rows: 12, expandable: true }}
            >
              {snapshot.content}
            </Typography.Paragraph>
          </div>
        )}
      </Space>
    </Modal>
  );
}

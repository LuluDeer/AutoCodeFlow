/**
 * W43-C 知识库导出按钮：下拉选 md / json，blob 下载，用完 revoke objectURL。
 *
 * 状态自持：busy 锁挡同一拍重复点击；失败内联可见（getErrMsg 取本地化原因）；
 * 成功不弹额外通知——浏览器直接保存文件，避免重复打扰。
 */
import { useCallback, useRef, useState } from 'react';
import { Button, Dropdown, Space, Typography } from 'antd';
import { DownloadOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';

import { getErrMsg } from '../../../utils/error';
import { exportKbDocs } from '../api';
import type { KbDocExportFormat } from '../types';

export interface ExportDocsButtonProps {
  /** 可选项目收窄；不传 = 当前调用者可见的全部文档。 */
  projectId?: string;
}

export default function ExportDocsButton({
  projectId,
}: ExportDocsButtonProps) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const lockRef = useRef(false);

  const download = useCallback(
    async (format: KbDocExportFormat) => {
      if (lockRef.current) return;
      lockRef.current = true;
      setBusy(true);
      setError(null);
      try {
        const { blob, filename } = await exportKbDocs({ format, projectId });
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = filename;
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
        URL.revokeObjectURL(url);
      } catch (err: unknown) {
        setError(getErrMsg(err, t('knowledgeBase.export.failed')));
      } finally {
        lockRef.current = false;
        setBusy(false);
      }
    },
    [projectId, t],
  );

  const items: { key: KbDocExportFormat; label: string }[] = [
    { key: 'md', label: t('knowledgeBase.export.md') },
    { key: 'json', label: t('knowledgeBase.export.json') },
  ];

  return (
    <Space orientation="vertical" size={6} data-testid="kb-export">
      <Dropdown
        trigger={['click']}
        placement="bottomRight"
        menu={{
          items,
          onClick: ({ key }) => void download(key as KbDocExportFormat),
        }}
      >
        <Button
          icon={<DownloadOutlined />}
          loading={busy}
          disabled={busy}
          data-testid="kb-export-button"
        >
          {t('knowledgeBase.export.button')}
        </Button>
      </Dropdown>
      {error !== null ? (
        <Typography.Text
          type="danger"
          role="alert"
          data-testid="kb-export-error"
        >
          {error}
        </Typography.Text>
      ) : null}
    </Space>
  );
}

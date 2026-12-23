import { useCallback, useRef, useState } from 'react';
import { Alert, Button, Space, Typography } from 'antd';
import { DownloadOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';

import { exportCostEvents } from '../../api/employee-cost-events';
import { getErrMsg } from '../../utils/error';
import type { operations } from '../../types/generated/api-types';

/** 导出用已生效筛选（与 list / summary 同一套，不含 page / pageSize）。 */
export type CostExportFilter = NonNullable<
  operations['EmployeeCostEventController_summary']['parameters']['query']
>;

export interface CostExportButtonProps {
  /** 页面当前**已生效**的 filter（不是草稿态）。 */
  filter: CostExportFilter;
}

/**
 * R32 · 成本报表「导出 CSV」按钮。
 *
 * 点击后用页面的已生效 filter 请求 `/employee-cost-events/export`（blob），
 * 经 objectURL 触发浏览器下载，用完即 revoke。状态自持，不改页面数据流：
 *   · busy —— 按钮 loading + disabled，另有同步 ref 锁挡住同一拍重复点击；
 *   · 失败 —— 内联可见错误（`cost-export-error`，getErrMsg 取本地化原因）；
 *   · truncated —— 响应头 `X-Result-Truncated: 1` 时显示内联 warning（带 limit）；
 *   · 头缺失 / 反代吞头 —— 按未截断处理（`cost-export-ok`），不谎报。
 */
export default function CostExportButton({ filter }: CostExportButtonProps) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<'ok' | 'truncated' | 'truncatedUnknown' | null>(null);
  const [noticeLimit, setNoticeLimit] = useState<number | null>(null);
  const lockRef = useRef(false);

  const handleExport = useCallback(async () => {
    if (lockRef.current) return;
    lockRef.current = true;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const result = await exportCostEvents(filter);
      const url = URL.createObjectURL(result.blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = result.filename || 'employee-cost-events.csv';
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
      if (result.truncated) {
        setNoticeLimit(result.limit);
        setNotice(result.limit === null ? 'truncatedUnknown' : 'truncated');
      } else {
        setNotice('ok');
      }
    } catch (err: unknown) {
      setError(getErrMsg(err, t('costReport.export.failed')));
    } finally {
      lockRef.current = false;
      setBusy(false);
    }
  }, [filter, t]);

  return (
    <div className="cost-export-bar" data-testid="cost-export" style={{ marginTop: 12 }}>
      <Space orientation="vertical" size={6} style={{ width: '100%' }}>
        <div>
          <Button
            icon={<DownloadOutlined />}
            data-testid="cost-export-button"
            loading={busy}
            disabled={busy}
            onClick={() => void handleExport()}
          >
            {t('costReport.export.button')}
          </Button>
        </div>
        {error !== null ? (
          <Typography.Text type="danger" role="alert" data-testid="cost-export-error">
            {error}
          </Typography.Text>
        ) : null}
        {notice === 'truncated' ? (
          <Alert
            type="warning"
            showIcon
            data-testid="cost-export-truncated"
            title={t('costReport.export.truncated', { limit: noticeLimit ?? '' })}
          />
        ) : notice === 'truncatedUnknown' ? (
          <Alert
            type="warning"
            showIcon
            data-testid="cost-export-truncated"
            title={t('costReport.export.truncatedUnknown')}
          />
        ) : notice === 'ok' ? (
          <Typography.Text type="success" data-testid="cost-export-ok" aria-live="polite">
            {t('costReport.export.ok')}
          </Typography.Text>
        ) : null}
      </Space>
    </div>
  );
}

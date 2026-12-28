/**
 * R40-S7：「我的已装」面板——安装列表 + 分页。
 */
import { Alert } from 'antd';
import { useTranslation } from 'react-i18next';
import type { InstallationItem } from './types';
import { InstalledList } from './InstalledList';
import { SkillHubPagination } from './SkillHubPagination';

interface InstalledPanelProps {
  rows: InstallationItem[];
  page: number;
  pageSize: number;
  total: number;
  error: boolean;
  upgradingId?: string;
  uninstallingId?: string;
  onUpgrade: (row: InstallationItem) => void;
  onUninstall: (row: InstallationItem) => void;
  onPageChange: (page: number, pageSize: number) => void;
}

export function InstalledPanel({
  rows,
  page,
  pageSize,
  total,
  error,
  upgradingId,
  uninstallingId,
  onUpgrade,
  onUninstall,
  onPageChange,
}: InstalledPanelProps) {
  const { t } = useTranslation();

  return (
    <>
      {error ? (
        <Alert
          type="error"
          showIcon
          title={t('skillHub.loadFailed')}
          style={{ marginBottom: 16 }}
        />
      ) : null}
      <InstalledList
        rows={rows}
        upgradingId={upgradingId}
        uninstallingId={uninstallingId}
        onUpgrade={onUpgrade}
        onUninstall={onUninstall}
      />
      {rows.length > 0 ? (
        <SkillHubPagination
          current={page}
          pageSize={pageSize}
          total={total}
          onChange={onPageChange}
        />
      ) : null}
    </>
  );
}

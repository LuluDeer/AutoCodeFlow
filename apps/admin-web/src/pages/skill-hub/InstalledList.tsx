/**
 * R40-S7：「我的已装」列表。
 *
 * 展示当前版本、注册表最新版本与服务端判定的 `updateAvailable` 提示；升级复用
 * 同一个安装端点（后端就地升级同一行）；卸载走软删端点，带二次确认。
 */
import { Button, Space, Table, Tag, Typography } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { useTranslation } from 'react-i18next';
import type { InstallationItem } from './types';
import { dangerPopconfirm } from '../../utils/dangerPopconfirm';

const { Text } = Typography;

interface InstalledListProps {
  rows: InstallationItem[];
  upgradingId?: string;
  uninstallingId?: string;
  onUpgrade: (row: InstallationItem) => void;
  onUninstall: (row: InstallationItem) => void;
}

export function InstalledList({
  rows,
  upgradingId,
  uninstallingId,
  onUpgrade,
  onUninstall,
}: InstalledListProps) {
  const { t } = useTranslation();

  const columns: ColumnsType<InstallationItem> = [
    {
      title: t('skillHub.col.key'),
      dataIndex: 'capabilityKey',
      key: 'capabilityKey',
      width: 200,
      render: (value: string) => <span className="sys-mono">{value}</span>,
    },
    {
      title: t('skillHub.col.label'),
      dataIndex: 'capabilityLabel',
      key: 'capabilityLabel',
      width: 180,
    },
    {
      title: t('skillHub.col.version'),
      dataIndex: 'version',
      key: 'version',
      width: 160,
      render: (value: string, row) => (
        <Space size={4}>
          <Text className="sys-mono">{value}</Text>
          {row.updateAvailable ? (
            <Tag
              color="orange"
              data-testid={`skill-hub-update-${row.capabilityKey}`}
            >
              {t('skillHub.card.upgrade')}
            </Tag>
          ) : null}
        </Space>
      ),
    },
    {
      title: t('skillHub.col.latestVersion'),
      dataIndex: 'latestVersion',
      key: 'latestVersion',
      width: 120,
      render: (value: string) => <span className="sys-mono">{value}</span>,
    },
    {
      title: t('skillHub.col.actions'),
      key: 'actions',
      width: 180,
      render: (_: unknown, row) => (
        <Space size={4}>
          {row.updateAvailable ? (
            <Button
              type="link"
              size="small"
              loading={upgradingId === row.id}
              onClick={() => onUpgrade(row)}
              data-testid={`skill-hub-upgrade-${row.capabilityKey}`}
            >
              {t('skillHub.card.upgrade')}
            </Button>
          ) : null}
          <Button
            type="link"
            size="small"
            danger
            loading={uninstallingId === row.id}
            data-testid={`skill-hub-uninstall-${row.capabilityKey}`}
            onClick={(event) => {
              void dangerPopconfirm({
                title: t('skillHub.installed.uninstallConfirm'),
                event,
              }).then((confirmed) => {
                if (confirmed) onUninstall(row);
              });
            }}
          >
            {t('skillHub.installed.uninstall')}
          </Button>
        </Space>
      ),
    },
  ];

  return (
    <Table<InstallationItem>
      data-testid="skill-hub-installed-table"
      rowKey="id"
      loading={false}
      dataSource={rows}
      pagination={false}
      columns={columns}
      locale={{ emptyText: t('skillHub.installed.empty') }}
    />
  );
}

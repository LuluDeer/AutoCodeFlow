import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Button,
  Card,
  Collapse,
  Input,
  Select,
  Space,
  Tag,
  Typography,
} from 'antd';
import { ReloadOutlined } from '@ant-design/icons';
import { changeLedgerApi, type LedgerEntry } from './api';
import DiffFieldsTable from './DiffFieldsTable';
import RollbackModal from './RollbackModal';
import { showApiError } from '../../utils/error';
import { useAuthStore, isAdminUser } from '../../store/auth';

const ACTION_COLOR: Record<LedgerEntry['action'], string> = {
  create: 'green',
  update: 'blue',
  rollback: 'orange',
};

interface ChangeLedgerPanelProps {
  assetType?: string;
  assetId?: string;
}

/**
 * W4-9：变更账本时间线面板。
 *
 * 独立挂载路由 `/change-ledger`，或嵌入 KB 详情页带 `assetType` / `assetId` props
 * 锁定单资产时间线。回滚按钮仅对管理员展示（后端 `@Roles(ADMIN)`），且只对未回滚
 * 且非回滚事件的条目展示；系统配置类条目仅管理员可见（后端 service 收口）。
 */
export default function ChangeLedgerPanel({
  assetType,
  assetId,
}: ChangeLedgerPanelProps = {}) {
  const { t } = useTranslation();
  const me = useAuthStore((state) => state.user);
  const admin = isAdminUser(me);

  const [entries, setEntries] = useState<LedgerEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [assetTypeFilter, setAssetTypeFilter] = useState(assetType ?? '');
  const [assetIdFilter, setAssetIdFilter] = useState(assetId ?? '');
  const [actionFilter, setActionFilter] = useState('');
  const [rollbackTarget, setRollbackTarget] = useState<LedgerEntry | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      if (assetId) {
        const rows = await changeLedgerApi.timeline(
          assetType ?? 'kb_article',
          assetId,
        );
        setEntries(rows);
        return;
      }
      const res = await changeLedgerApi.list({
        assetType: assetTypeFilter || undefined,
        assetId: assetIdFilter || undefined,
        action: actionFilter || undefined,
        page: 1,
        pageSize: 100,
      });
      setEntries(res.items);
    } catch (err) {
      showApiError(err);
    } finally {
      setLoading(false);
    }
  }, [assetType, assetId, assetTypeFilter, assetIdFilter, actionFilter]);

  useEffect(() => {
    void load();
  }, [load]);

  const actionLabel: Record<LedgerEntry['action'], string> = {
    create: t('changeLedger.action.create'),
    update: t('changeLedger.action.update'),
    rollback: t('changeLedger.action.rollback'),
  };

  const assetTypeLabel = (type: LedgerEntry['assetType']) =>
    type === 'system_config'
      ? t('changeLedger.assetType.system_config')
      : t('changeLedger.assetType.kb_article');

  const assetTypeOptions = [
    { value: '', label: t('changeLedger.filter.all') },
    { value: 'kb_article', label: t('changeLedger.assetType.kb_article') },
    ...(admin
      ? [{ value: 'system_config', label: t('changeLedger.assetType.system_config') }]
      : []),
  ];

  const actionOptions = [
    { value: '', label: t('changeLedger.filter.all') },
    { value: 'create', label: t('changeLedger.action.create') },
    { value: 'update', label: t('changeLedger.action.update') },
    { value: 'rollback', label: t('changeLedger.action.rollback') },
  ];

  const canRollback = (entry: LedgerEntry) =>
    admin && !entry.rolledBackAt && entry.action !== 'rollback';

  return (
    <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
      <Card>
        <Space orientation="vertical" size={4}>
          <Typography.Title level={4} style={{ margin: 0 }}>
            {t('changeLedger.title')}
          </Typography.Title>
          <Typography.Text type="secondary">
            {t('changeLedger.subtitle')}
          </Typography.Text>
        </Space>
      </Card>

      <Card>
        <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
          <Space wrap>
            <Select
              value={assetTypeFilter}
              onChange={setAssetTypeFilter}
              options={assetTypeOptions}
              style={{ minWidth: 160 }}
              disabled={!!assetType}
            />
            <Input
              value={assetIdFilter}
              onChange={(e) => setAssetIdFilter(e.target.value)}
              placeholder={t('changeLedger.filter.assetId')}
              style={{ minWidth: 220 }}
              allowClear
              disabled={!!assetId}
            />
            <Select
              value={actionFilter}
              onChange={setActionFilter}
              options={actionOptions}
              style={{ minWidth: 140 }}
            />
            <Button
              icon={<ReloadOutlined />}
              loading={loading}
              onClick={() => void load()}
            >
              {t('changeLedger.filter.refresh')}
            </Button>
          </Space>
        </Space>
      </Card>

      {entries.map((entry) => (
        <Card key={entry.id} size="small">
          <Space orientation="vertical" size="small" style={{ width: '100%' }}>
            <Space wrap align="center">
              <Tag color={ACTION_COLOR[entry.action]}>{actionLabel[entry.action]}</Tag>
              <Typography.Text strong>{entry.assetId}</Typography.Text>
              <Tag>{assetTypeLabel(entry.assetType)}</Tag>
              <Typography.Text type="secondary">
                {t('changeLedger.field.actor', { id: entry.actorId ?? '—' })}
              </Typography.Text>
              <Typography.Text type="secondary">
                {entry.createdAt}
              </Typography.Text>
              {entry.rolledBackAt && (
                <Tag color="red">{t('changeLedger.badge.rolledBack')}</Tag>
              )}
              {entry.action === 'rollback' && (
                <Tag color="orange">{t('changeLedger.badge.rollbackEntry')}</Tag>
              )}
              {canRollback(entry) && (
                <Button
                  size="small"
                  danger
                  onClick={() => setRollbackTarget(entry)}
                >
                  {t('changeLedger.button.rollback')}
                </Button>
              )}
            </Space>
            {entry.reason && (
              <Typography.Text type="secondary">
                {t('changeLedger.field.reason', { reason: entry.reason })}
              </Typography.Text>
            )}
            <Collapse
              size="small"
              items={[
                {
                  key: 'diff',
                  label: t('changeLedger.field.diff'),
                  children: <DiffFieldsTable diffFields={entry.diffFields} />,
                },
              ]}
            />
          </Space>
        </Card>
      ))}

      {entries.length === 0 && !loading && (
        <Card>
          <Typography.Text type="secondary">
            {t('changeLedger.empty.list')}
          </Typography.Text>
        </Card>
      )}

      <RollbackModal
        open={rollbackTarget !== null}
        entry={rollbackTarget}
        onClose={() => setRollbackTarget(null)}
        onSubmitted={() => void load()}
      />
    </Space>
  );
}

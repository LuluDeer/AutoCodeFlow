// ALLOW: Wave 44–58 功能与测试集中本文件（SkillHubPage@L178 函数体 304 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * R40-S7：员工自助技能大厅（Skill Hub）。
 *
 * 三个分段：发现技能 / 我的收藏 / 我的已装（带待升级角标）。
 *
 * 数据编排（减少大 join，前端并行合并）：
 * - 目录：`GET /capabilities`（服务端可见性收窄 + 过滤 + 分页）；
 * - 收藏星标：`GET /me/favorite-capabilities` 首屏全量（≤100）合并；
 * - 安装状态：`GET /me/installations` 首屏全量（≤100）合并；
 * - 评分摘要：`GET /me/skill-hub/review-summary` 按当前页 key 批量合并。
 *
 * 读面不做可见性推断：不可见能力由服务端裁决（列表 / 详情同一口径）。
 * 各 Tab 面板 JSX 已抽到同目录 `*Panel.tsx`，本组件只保留编排与写面。
 */
import { useMemo, useState } from 'react';
import { Alert, Button, Popconfirm, Space, Table, Tabs, Tag, Typography } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { HistoryOutlined, ReloadOutlined } from '@ant-design/icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { skillHubApi, SKILL_HUB_PAGE_SIZE } from './api';
import { CapabilityRevisionHistoryDrawer } from './CapabilityRevisionHistoryDrawer';
import { DetailDrawer } from './DetailDrawer';
import { DiscoverPanel } from './DiscoverPanel';
import { FavoritesPanel } from './FavoritesPanel';
import { SkillHubPagination } from './SkillHubPagination';
import SkillRecommendPanel from '../skill-recommend/SkillRecommendPanel';
import type { InstallationItem, ReviewSummary, SkillHubCapability } from './types';
import { message } from '../../utils/toast';
import { showApiError } from '../../utils/error';
import './skill-hub.css';

const { Text } = Typography;

type TabKey = 'discover' | 'favorites' | 'installed' | 'recommend';

const KIND_VALUES = ['skill', 'mcp', 'agent', 'provider', 'template'] as const;

interface InstalledSectionProps {
  rows: InstallationItem[];
  page: number;
  pageSize: number;
  total: number;
  error: boolean;
  isEn: boolean;
  upgradingId?: string;
  uninstallingId?: string;
  onUpgrade: (row: InstallationItem) => void;
  onOpenHistory: (row: InstallationItem) => void;
  onUninstall: (row: InstallationItem) => void;
  onPageChange: (page: number, pageSize: number) => void;
}

function InstalledCapabilitiesSection({
  rows,
  page,
  pageSize,
  total,
  error,
  isEn,
  upgradingId,
  uninstallingId,
  onUpgrade,
  onOpenHistory,
  onUninstall,
  onPageChange,
}: InstalledSectionProps) {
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
            <Tag color="orange" data-testid={`skill-hub-update-${row.capabilityKey}`}>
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
      width: 240,
      render: (_: unknown, row) => (
        <Space size={4} wrap>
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
            icon={<HistoryOutlined />}
            onClick={() => onOpenHistory(row)}
            data-testid={`skill-hub-history-${row.capabilityKey}`}
          >
            {isEn ? 'History' : '版本历史'}
          </Button>
          <Popconfirm
            title={t('skillHub.installed.uninstallConfirm')}
            onConfirm={() => onUninstall(row)}
          >
            <Button
              type="link"
              size="small"
              danger
              loading={uninstallingId === row.id}
              data-testid={`skill-hub-uninstall-${row.capabilityKey}`}
            >
              {t('skillHub.installed.uninstall')}
            </Button>
          </Popconfirm>
        </Space>
      ),
    },
  ];

  return (
    <>
      {error ? (
        <Alert type="error" showIcon title={t('skillHub.loadFailed')} style={{ marginBottom: 16 }} />
      ) : null}
      <Table<InstallationItem>
        data-testid="skill-hub-installed-table"
        rowKey="id"
        loading={false}
        dataSource={rows}
        pagination={false}
        columns={columns}
        locale={{ emptyText: t('skillHub.installed.empty') }}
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

export function SkillHubPage() {
  const { t, i18n } = useTranslation();
  const isEn = (i18n.resolvedLanguage ?? i18n.language ?? 'zh').toLowerCase().startsWith('en');
  const queryClient = useQueryClient();

  const [tab, setTab] = useState<TabKey>('discover');
  const [q, setQ] = useState('');
  const [kind, setKind] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(SKILL_HUB_PAGE_SIZE);
  const [favPage, setFavPage] = useState(1);
  const [favPageSize, setFavPageSize] = useState(SKILL_HUB_PAGE_SIZE);
  const [instPage, setInstPage] = useState(1);
  const [instPageSize, setInstPageSize] = useState(SKILL_HUB_PAGE_SIZE);
  const [detailKey, setDetailKey] = useState<string | null>(null);
  const [historyTarget, setHistoryTarget] = useState<InstallationItem | null>(null);
  const [favOverride, setFavOverride] = useState<Record<string, boolean>>({});
  const [installingKey, setInstallingKey] = useState<string | undefined>();
  const [upgradingId, setUpgradingId] = useState<string | undefined>();
  const [uninstallingId, setUninstallingId] = useState<string | undefined>();

  // ---------------------------------------------------------------------------
  // 读面
  // ---------------------------------------------------------------------------

  const catalog = useQuery({
    queryKey: ['skillHub', 'catalog', { q, kind, page, pageSize }],
    enabled: tab === 'discover',
    queryFn: ({ signal }) => skillHubApi.catalog({ q, kind, page, pageSize }, signal),
  });

  const favoritesMapQuery = useQuery({
    queryKey: ['skillHub', 'fav-map'],
    queryFn: ({ signal }) => skillHubApi.favorites(1, 100, signal),
  });

  const installMapQuery = useQuery({
    queryKey: ['skillHub', 'install-map'],
    queryFn: ({ signal }) => skillHubApi.installationsMine(1, 100, signal),
  });

  const favorites = useQuery({
    queryKey: ['skillHub', 'favorites', favPage, favPageSize],
    enabled: tab === 'favorites',
    queryFn: ({ signal }) => skillHubApi.favorites(favPage, favPageSize, signal),
  });

  const installed = useQuery({
    queryKey: ['skillHub', 'installed', instPage, instPageSize],
    enabled: tab === 'installed',
    queryFn: ({ signal }) => skillHubApi.installationsMine(instPage, instPageSize, signal),
  });

  const catalogKeys = useMemo(() => (catalog.data?.items ?? []).map((cap) => cap.key), [catalog.data]);

  const summaryQuery = useQuery({
    queryKey: ['skillHub', 'summary', catalogKeys.join(',')],
    enabled: catalogKeys.length > 0,
    queryFn: ({ signal }) => skillHubApi.reviewSummary(catalogKeys, signal),
  });

  const favMap = useMemo(() => {
    const map: Record<string, boolean> = {};
    for (const fav of favoritesMapQuery.data?.items ?? []) map[fav.key] = true;
    for (const [key, value] of Object.entries(favOverride)) map[key] = value;
    return map;
  }, [favoritesMapQuery.data, favOverride]);

  const installMap = useMemo(() => {
    const map: Record<string, InstallationItem> = {};
    for (const row of installMapQuery.data?.items ?? []) map[row.capabilityKey] = row;
    return map;
  }, [installMapQuery.data]);

  const summaryMap = useMemo(() => {
    const map: Record<string, ReviewSummary> = {};
    for (const summary of summaryQuery.data?.items ?? []) map[summary.key] = summary;
    return map;
  }, [summaryQuery.data]);

  const upgradePendingCount = useMemo(
    () => Object.values(installMap).filter((row) => row.updateAvailable).length,
    [installMap],
  );

  // ---------------------------------------------------------------------------
  // 写面
  // ---------------------------------------------------------------------------

  const toggleFavorite = useMutation({
    mutationFn: (cap: SkillHubCapability) =>
      favMap[cap.key] ? skillHubApi.unfavorite(cap.key) : skillHubApi.favorite(cap.key),
    onMutate: (cap) => {
      setFavOverride((prev) => ({ ...prev, [cap.key]: !favMap[cap.key] }));
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: ['skillHub', 'favorites'],
      });
    },
    onError: (err, cap) => {
      setFavOverride((prev) => ({ ...prev, [cap.key]: favMap[cap.key] }));
      showApiError(err, t('skillHub.favorites.toggleFailed'));
    },
  });

  const installMutation = useMutation({
    mutationFn: ({ key, row }: { key: string; row?: InstallationItem }) =>
      skillHubApi.install(
        key,
        row
          ? {
              scopeType: row.scopeType,
              scopeId: row.scopeId,
              version: row.latestVersion,
            }
          : { scopeType: 'user' },
      ),
    onMutate: ({ key }) => setInstallingKey(key),
    onSuccess: (_res, { row }) => {
      message.success(row ? t('skillHub.install.upgraded') : t('skillHub.install.success'));
      void queryClient.invalidateQueries({
        queryKey: ['skillHub', 'installed'],
      });
      void queryClient.invalidateQueries({
        queryKey: ['skillHub', 'install-map'],
      });
    },
    onError: (err) => showApiError(err, t('skillHub.install.failed')),
    onSettled: () => setInstallingKey(undefined),
  });

  const uninstallMutation = useMutation({
    mutationFn: (row: InstallationItem) => skillHubApi.uninstall(row.id),
    onMutate: (row) => setUninstallingId(row.id),
    onSuccess: () => {
      message.success(t('skillHub.install.uninstalled'));
      void queryClient.invalidateQueries({
        queryKey: ['skillHub', 'installed'],
      });
      void queryClient.invalidateQueries({
        queryKey: ['skillHub', 'install-map'],
      });
    },
    onError: (err) => showApiError(err, t('skillHub.install.uninstallFailed')),
    onSettled: () => setUninstallingId(undefined),
  });

  const handleInstallByKey = (key: string, row?: InstallationItem) => installMutation.mutate({ key, row });

  const refreshActive = () => {
    if (tab === 'discover') void catalog.refetch();
    else if (tab === 'favorites') void favorites.refetch();
    else void installed.refetch();
  };

  const kindOptions = KIND_VALUES.map((value) => ({
    value,
    label: t(`skillHub.kind.${value}`),
  }));

  const discoverRows = catalog.data?.items ?? [];
  const favRows = favorites.data?.items ?? [];
  const installedRows = installed.data?.items ?? [];

  const tabItems = [
    {
      key: 'discover',
      label: t('skillHub.tab.discover'),
      children: (
        <DiscoverPanel
          rows={discoverRows}
          page={catalog.data?.page ?? page}
          pageSize={catalog.data?.pageSize ?? pageSize}
          total={catalog.data?.total ?? discoverRows.length}
          error={!!catalog.error}
          kind={kind}
          kindOptions={kindOptions}
          onKindChange={(value) => {
            setKind(value);
            setPage(1);
          }}
          onReset={() => {
            setQ('');
            setKind('');
            setPage(1);
          }}
          favMap={favMap}
          summaryMap={summaryMap}
          installMap={installMap}
          installingKey={installingKey}
          onToggleFavorite={(item) => toggleFavorite.mutate(item)}
          onInstall={(item) => handleInstallByKey(item.key, installMap[item.key])}
          onOpen={(item) => setDetailKey(item.key)}
          onPageChange={(nextPage, nextSize) => {
            setPage(nextPage);
            setPageSize(nextSize);
          }}
        />
      ),
    },
    {
      key: 'favorites',
      label: t('skillHub.tab.favorites'),
      badge: favorites.data?.total ?? favRows.length,
      children: (
        <FavoritesPanel
          rows={favRows}
          page={favPage}
          pageSize={favPageSize}
          total={favorites.data?.total ?? favRows.length}
          error={!!favorites.error}
          installMap={installMap}
          installingKey={installingKey}
          onInstall={(fav) => handleInstallByKey(fav.key, installMap[fav.key])}
          onOpen={(key) => setDetailKey(key)}
          onPageChange={(nextPage, nextSize) => {
            setFavPage(nextPage);
            setFavPageSize(nextSize);
          }}
        />
      ),
    },
    {
      key: 'installed',
      label: t('skillHub.tab.installed'),
      badge: upgradePendingCount,
      children: (
        <InstalledCapabilitiesSection
          rows={installedRows}
          page={installed.data?.page ?? instPage}
          pageSize={installed.data?.pageSize ?? instPageSize}
          total={installed.data?.total ?? installedRows.length}
          error={!!installed.error}
          isEn={isEn}
          upgradingId={upgradingId}
          uninstallingId={uninstallingId}
          onUpgrade={(row) => {
            setUpgradingId(row.id);
            installMutation.mutate({ key: row.capabilityKey, row }, { onSettled: () => setUpgradingId(undefined) });
          }}
          onOpenHistory={(row) => setHistoryTarget(row)}
          onUninstall={(row) => uninstallMutation.mutate(row)}
          onPageChange={(nextPage, nextSize) => {
            setInstPage(nextPage);
            setInstPageSize(nextSize);
          }}
        />
      ),
    },
    {
      key: 'recommend',
      label: t('skillRecommend.recommendationTitle'),
      children: <SkillRecommendPanel />,
    },
  ];

  return (
    <section className="cx-card" data-testid="skill-hub-page">
      <div className="cx-card-head">
        <div>
          <h2 className="cx-card-title">{t('skillHub.title')}</h2>
          <p className="cx-card-sub">{t('skillHub.subtitle')}</p>
        </div>
        <div className="cx-card-tools">
          <Button icon={<ReloadOutlined aria-hidden />} onClick={refreshActive} data-testid="skill-hub-refresh">
            {t('skillHub.refresh')}
          </Button>
        </div>
      </div>
      <div className="cx-card-body">
        <Tabs activeKey={tab} onChange={(key) => setTab(key as TabKey)} items={tabItems} />
      </div>

      <DetailDrawer
        capKey={detailKey}
        favored={detailKey ? !!favMap[detailKey] : false}
        installRow={detailKey ? installMap[detailKey] : undefined}
        onClose={() => setDetailKey(null)}
        onToggleFavorite={(cap) => toggleFavorite.mutate(cap)}
        onInstall={(cap) => handleInstallByKey(cap.key, installMap[cap.key])}
        onReviewChanged={() =>
          void queryClient.invalidateQueries({
            queryKey: ['skillHub', 'summary'],
          })
        }
      />

      <CapabilityRevisionHistoryDrawer
        installation={historyTarget}
        open={historyTarget !== null}
        onClose={() => setHistoryTarget(null)}
        onRolledBack={() => {
          void queryClient.invalidateQueries({
            queryKey: ['skillHub', 'installed'],
          });
          void queryClient.invalidateQueries({
            queryKey: ['skillHub', 'install-map'],
          });
        }}
      />
    </section>
  );
}

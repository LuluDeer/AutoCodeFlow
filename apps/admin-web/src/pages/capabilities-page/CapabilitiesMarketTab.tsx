/**
 * R38 / P0-1：**市场（浏览）** 页签——与「治理（ADMIN）」分开的读面。
 *
 * ## 为什么是独立组件而不是给既有表格加开关
 *
 * 治理表格的列集合（作用域/发布者/背书方/钉死版本/背书声明 + 编辑·移交·启停·删除）
 * 是**管理动作**的视图；浏览面要回答的是另一件事：「我这会儿能用哪些能力」。
 * 复用同一张表再靠 `admin` 布尔藏列，会随治理列增减不断漂移（藏漏一列就是越权
 * 入口），也会让浏览面默认背上 `manifest` 等治理信息。故浏览面只取声明层面的
 * 字段：标识 / 类型 / 名称 / 版本 / 可见范围 / 内容指纹 / 详情。
 *
 * ## 与服务端的契约
 *
 * 列表走 `GET /capabilities?kind&visibility&sourceType&q&page&pageSize`（服务端分页 +
 * 服务端可见性收窄）；详情走 `GET /capabilities/:key`（同一可见性约束，不可见 = 404）。
 * 前端**不做**可见性推断：藏匿在前端不是可见性，列表与详情都必须由服务端裁决。
 */
import { useEffect, useMemo, useState } from 'react';
import { Alert, Button, Drawer, Input, Select, Space, Table, Tag, Typography } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { ReloadOutlined, SafetyCertificateOutlined } from '@ant-design/icons';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useQueryClient } from '@tanstack/react-query';
import {
  CAPABILITY_PAGE_SIZE,
  MY_INSTALLATIONS_KEY,
  capabilitiesApi,
  installationsApi,
  type Capability,
  type CapabilityKind,
  type CapabilityVisibility,
  type CapabilityListQuery,
} from '../../api/capabilities';
import type { MarketInstallState } from '../../types/capability-installation';
import { message } from '../../utils/toast';
import { copyText } from '../../utils/clipboard';
import { kindOptions, optionLabel, visibilityOptions } from './options';
import CapabilitiesInstallsSection, { InstallScopeModal } from './CapabilitiesInstallsSection';

const { Text } = Typography;

/** 指纹在列表里只露前 12 位（够人眼比对，又不把一屏塞满 64 位 hex）。 */
const FINGERPRINT_PREFIX = 12;

/** 浏览面的过滤状态（空串 = 不过滤；与服务端 DTO 的"可选"语义同构）。 */
interface MarketFilters {
  q: string;
  kind: CapabilityKind | '';
  visibility: CapabilityVisibility | '';
}

const EMPTY_FILTERS: MarketFilters = { q: '', kind: '', visibility: '' };

/** 指纹短形态 + 复制全文；`null` 明确显示为占位符而不是空串（"没有"与"没读到"不同）。 */
function FingerprintCell({ hash, testId }: { hash: string | null | undefined; testId?: string }) {
  const { t } = useTranslation();
  if (!hash) return <span data-testid={testId}>—</span>;
  return (
    <Space size={4}>
      <Text className="sys-mono" copyable={false} data-testid={testId}>
        {hash.slice(0, FINGERPRINT_PREFIX)}
      </Text>
      <Button
        type="link"
        size="small"
        onClick={async () => {
          const ok = await copyText(hash);
          if (ok) message.success(t('capabilities.market.fingerprint.copied'));
          else message.error(t('common.copyFailed'));
        }}
      >
        {t('capabilities.market.fingerprint.copy')}
      </Button>
    </Space>
  );
}

/** 详情抽屉：按 key 读服务端详情（受同一可见性约束），并展示指纹全文。 */
function CapabilityDetailDrawer({
  capKey,
  onClose,
  onInspectSurface,
}: {
  capKey: string | null;
  onClose: () => void;
  onInspectSurface?: (cap: Capability) => void;
}) {
  const { t } = useTranslation();
  const { data, isLoading, error } = useQuery({
    queryKey: ['capabilities', 'detail', capKey],
    enabled: capKey !== null,
    queryFn: () => capabilitiesApi.detail(capKey as string),
  });
  return (
    <Drawer
      open={capKey !== null}
      onClose={onClose}
      size={520}
      title={t('capabilities.market.detail.title')}
      extra={
        data && onInspectSurface ? (
          <Button
            size="small"
            icon={<SafetyCertificateOutlined aria-hidden />}
            data-testid="market-detail-surface-consent-btn"
            onClick={() => onInspectSurface(data)}
          >
            {t('capabilities.surfaceConsent.btn')}
          </Button>
        ) : null
      }
      data-testid="capability-market-detail"
    >
      {error ? (
        <Alert type="error" showIcon title={t('capabilities.market.detail.notFound')} />
      ) : null}
      {data ? (
        <div className="sys-form-stack">
          <div className="sys-form-row">
            <span className="sys-field-label">{t('capabilities.col.key')}</span>
            <Text className="sys-mono" data-testid="market-detail-key">
              {data.key}
            </Text>
          </div>
          <div className="sys-form-row">
            <span className="sys-field-label">{t('capabilities.col.label')}</span>
            <Text data-testid="market-detail-label">{data.label}</Text>
          </div>
          <div className="sys-form-row">
            <span className="sys-field-label">{t('capabilities.col.kind')}</span>
            <Tag color="blue">{optionLabel(kindOptions(t), data.kind)}</Tag>
          </div>
          <div className="sys-form-row">
            <span className="sys-field-label">{t('capabilities.col.visibility')}</span>
            <Tag>{optionLabel(visibilityOptions(t), data.visibility)}</Tag>
          </div>
          <div className="sys-form-row">
            <span className="sys-field-label">{t('capabilities.market.detail.fingerprint')}</span>
            <Space orientation="vertical" size={2}>
              <Text className="sys-mono" data-testid="market-detail-fingerprint">
                {data.contentHash ?? '—'}
              </Text>
              <Text type="secondary">{t('capabilities.market.detail.fingerprintHint')}</Text>
              {data.contentHash ? (
                <Button
                  size="small"
                  onClick={async () => {
                    const ok = await copyText(data.contentHash as string);
                    if (ok) message.success(t('capabilities.market.fingerprint.copied'));
                    else message.error(t('common.copyFailed'));
                  }}
                >
                  {t('capabilities.market.fingerprint.copy')}
                </Button>
              ) : null}
            </Space>
          </div>
          <div className="sys-form-row">
            <span className="sys-field-label">{t('capabilities.field.manifest')}</span>
            <pre className="sys-code" data-testid="market-detail-manifest">
              {JSON.stringify(data.manifest ?? {}, null, 2)}
            </pre>
          </div>
        </div>
      ) : null}
      {isLoading && !data ? <Text>{t('capabilities.market.detail.loading')}</Text> : null}
    </Drawer>
  );
}

/**
 * 市场（浏览）页签本体：服务端分页 + 过滤 + 详情。
 *
 * 与治理表格的关键差别：**没有 ADMIN 操作列**（编辑/移交/启停/删除），也不渲染
 * 治理字段；列表数据同样来自服务端按可见性收窄后的结果。
 */
export interface CapabilitiesMarketTabProps {
  onSelectCapability?: (cap: Capability) => void;
  onInspectSurface?: (cap: Capability) => void;
}

export default function CapabilitiesMarketTab({
  onSelectCapability,
  onInspectSurface,
}: CapabilitiesMarketTabProps = {}) {
  const { t } = useTranslation();
  const [filters, setFilters] = useState<MarketFilters>(EMPTY_FILTERS);
  const [qDraft, setQDraft] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(CAPABILITY_PAGE_SIZE);
  const [detailKey, setDetailKey] = useState<string | null>(null);

  const query: CapabilityListQuery = {
    q: filters.q,
    kind: filters.kind,
    visibility: filters.visibility,
    page,
    pageSize,
  };
  const { data, isLoading, isFetching, error, refetch } = useQuery({
    queryKey: ['capabilities', 'market', query],
    queryFn: ({ signal }) => capabilitiesApi.page(query, signal),
  });

  /**
   * 我这台"机器"装了哪些（个人作用域）。三态判定只看这一份：项目/员工的安装是
   * "给谁装了"，混进来会让人以为全局都装好了。
   */
  const { data: mine } = useQuery({
    queryKey: [...MY_INSTALLATIONS_KEY, 'market'],
    queryFn: ({ signal }) =>
      installationsApi.mine({ page: 1, pageSize: CAPABILITY_PAGE_SIZE * 5 }, signal),
  });
  const installed = useMemo(
    () => new Map((mine?.items ?? []).map((row) => [row.capabilityKey, row])),
    [mine],
  );
  const [installTarget, setInstallTarget] = useState<Capability | null>(null);
  const queryClient = useQueryClient();

  const rows = data?.items ?? [];
  const firstRow = rows[0] ?? null;

  useEffect(() => {
    if (firstRow && onSelectCapability) {
      onSelectCapability(firstRow);
    }
  }, [firstRow, onSelectCapability]);

  /** 三态：未装 / 已装 / 有更新（`updateAvailable` 由服务端判定）。 */
  function installStateOf(capKey: string): MarketInstallState {
    const row = installed.get(capKey);
    if (!row) return 'notInstalled';
    return row.updateAvailable ? 'updateAvailable' : 'installed';
  }

  /** 三态标签：字面量键而非 t(模板串)，i18n 守卫按源码文本抽取键名。 */
  function installStateLabel(state: MarketInstallState): string {
    if (state === 'notInstalled') return t('capabilities.install.state.notInstalled');
    if (state === 'updateAvailable') return t('capabilities.install.state.updateAvailable');
    return t('capabilities.install.state.installed');
  }

  /** 过滤变化一律回到第 1 页：留在第 3 页看新条件会得到"空结果"的假象。 */
  function applyFilters(next: Partial<MarketFilters>) {
    setFilters((prev) => ({ ...prev, ...next }));
    setPage(1);
  }

  const columns: ColumnsType<Capability> = [
    {
      title: t('capabilities.col.key'),
      dataIndex: 'key',
      key: 'key',
      width: 180,
      render: (value: string) => <span className="sys-mono">{value}</span>,
    },
    {
      title: t('capabilities.col.kind'),
      dataIndex: 'kind',
      key: 'kind',
      width: 130,
      render: (value: string) => <Tag color="blue">{optionLabel(kindOptions(t), value)}</Tag>,
    },
    { title: t('capabilities.col.label'), dataIndex: 'label', key: 'label', width: 180 },
    { title: t('capabilities.col.version'), dataIndex: 'version', key: 'version', width: 100 },
    {
      title: t('capabilities.col.visibility'),
      dataIndex: 'visibility',
      key: 'visibility',
      width: 120,
      render: (value: string) => <Tag>{optionLabel(visibilityOptions(t), value)}</Tag>,
    },
    {
      title: t('capabilities.market.col.fingerprint'),
      dataIndex: 'contentHash',
      key: 'contentHash',
      width: 260,
      render: (value: string | null, row: Capability) => (
        <FingerprintCell hash={value} testId={`cap-fingerprint-${row.key}`} />
      ),
    },
    {
      title: t('capabilities.install.state'),
      key: 'installState',
      width: 210,
      render: (_: unknown, row: Capability) => {
        const state = installStateOf(row.key);
        const color =
          state === 'notInstalled' ? undefined : state === 'updateAvailable' ? 'orange' : 'green';
        return (
          <Space size={4}>
            <Tag color={color} data-testid={`market-install-state-${row.key}`}>
              {installStateLabel(state)}
            </Tag>
            <Button
              type="link"
              size="small"
              data-testid={`market-install-${row.key}`}
              onClick={() => {
                onSelectCapability?.(row);
                setInstallTarget(row);
              }}
            >
              {state === 'notInstalled'
                ? t('capabilities.install.action')
                : t('capabilities.install.actionUpgrade')}
            </Button>
          </Space>
        );
      },
    },
    {
      title: t('capabilities.col.actions'),
      key: 'detail',
      width: 110,
      render: (_: unknown, row: Capability) => (
        <Button
          type="link"
          size="small"
          data-testid={`cap-detail-${row.key}`}
          onClick={() => {
            onSelectCapability?.(row);
            setDetailKey(row.key);
          }}
        >
          {t('capabilities.market.detail.open')}
        </Button>
      ),
    },
  ];

  return (
    <>
      <section className="cx-card" data-testid="capabilities-market">
        <div className="cx-card-head">
          <div>
            <h2 className="cx-card-title">{t('capabilities.market.title')}</h2>
            <p className="cx-card-sub">{t('capabilities.market.desc')}</p>
          </div>
          <div className="cx-card-tools">
            <Button icon={<ReloadOutlined aria-hidden />} loading={isFetching} onClick={() => void refetch()}>
              {t('capabilities.refresh')}
            </Button>
          </div>
        </div>
        <div className="cx-card-body cx-card-body--table">
          {error ? (
            <Alert
              type="error"
              showIcon
              title={t('capabilities.loadFailed')}
              style={{ marginBottom: 16 }}
            />
          ) : null}
          <div className="sys-form-row" style={{ marginBottom: 12, flexWrap: 'wrap' }}>
            <Input.Search
              data-testid="market-search"
              allowClear
              value={qDraft}
              placeholder={t('capabilities.market.filter.q')}
              onChange={(e) => setQDraft(e.target.value)}
              onSearch={(value) => applyFilters({ q: value })}
              onClear={() => applyFilters({ q: '' })}
              style={{ width: 260, maxWidth: '100%' }}
            />
            <Select
              data-testid="market-kind"
              allowClear
              value={filters.kind || undefined}
              placeholder={t('capabilities.market.filter.kind')}
              options={kindOptions(t)}
              onChange={(value) => applyFilters({ kind: (value as CapabilityKind) ?? '' })}
              style={{ width: 160 }}
            />
            <Select
              data-testid="market-visibility"
              allowClear
              value={filters.visibility || undefined}
              placeholder={t('capabilities.market.filter.visibility')}
              options={visibilityOptions(t)}
              onChange={(value) =>
                applyFilters({ visibility: (value as CapabilityVisibility) ?? '' })
              }
              style={{ width: 160 }}
            />
            <Button
              data-testid="market-reset"
              onClick={() => {
                setQDraft('');
                setFilters(EMPTY_FILTERS);
                setPage(1);
              }}
            >
              {t('capabilities.market.filter.reset')}
            </Button>
          </div>
          <Table<Capability>
            data-testid="capabilities-market-table"
            rootClassName="cx-table-scroll"
            rowKey="id"
            loading={isLoading}
            dataSource={rows}
            scroll={{ x: 1290 }}
            // R9 同口径：读失败由上方 Alert 唯一承担，表体不再补一句"没有能力"的假事实。
            locale={{ emptyText: error ? null : t('capabilities.market.empty') }}
            pagination={{
              current: data?.page ?? page,
              pageSize: data?.pageSize ?? pageSize,
              total: data?.total ?? rows.length,
              showSizeChanger: true,
              pageSizeOptions: ['10', '20', '50', '100'],
              showTotal: (total) => t('capabilities.market.total', { total }),
              onChange: (nextPage, nextSize) => {
                setPage(nextPage);
                setPageSize(nextSize);
              },
            }}
            columns={columns}
          />
        </div>
      </section>
      <CapabilitiesInstallsSection />
      <CapabilityDetailDrawer
        capKey={detailKey}
        onClose={() => setDetailKey(null)}
        onInspectSurface={onInspectSurface}
      />
      <InstallScopeModal
        capKey={installTarget?.key ?? null}
        capLabel={installTarget?.label}
        open={installTarget !== null}
        onClose={() => setInstallTarget(null)}
        onDone={() => {
          void queryClient.invalidateQueries({ queryKey: MY_INSTALLATIONS_KEY });
        }}
      />
    </>
  );
}

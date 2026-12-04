/**
 * 执行器包 · 移动端卡片列表（≤768px 结构级降级）。
 *
 * 桌面表格固定操作列 160px，390px 视口下横向只剩「包名 / 版本 / 操作」三列，
 * 状态、上传时间等值班关键字段被横向藏起。本组件把每行重排为一张小卡：
 *   包名（+ 原始文件名副标题）→ 版本 / 类型 / 状态 → 时间与可选次要字段 → 操作。
 *
 * 行为与桌面 Table 逐字一致（同一组父组件 handler）：
 *   · 推送仅 active 包可用；
 *   · uploading 包禁启停（后端对非 active/deprecated 翻转会 400）；
 *   · 下载 / 启停按钮按行级 pending 显示 loading；
 *   · 四个纯图标按钮沿用桌面同一组 aria-label（读屏可辨）。
 *
 * 本页没有角色差异：上传、删除等操作对当前页面使用者全部开放，因此不设
 * admin 门控（与桌面操作列一致）。
 *
 * 态区分与桌面 `locale.emptyText` 同口径：
 *   · 首屏加载 → 卡片骨架（不能用「暂无包」冒充「还没读到」）；
 *   · 读失败（loadError 非空）→ 不渲染空态，由页面上方 StateError 唯一承担；
 *   · 真·空库 → `execPkg.empty`；筛选无匹配 → `execPkg.empty.noMatch`。
 */
import {
  Button,
  Card,
  Checkbox,
  Empty,
  Pagination,
  Space,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import {
  CheckCircleOutlined,
  CloudDownloadOutlined,
  DeleteOutlined,
  LeftOutlined,
  RightOutlined,
  SendOutlined,
  StopOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import type { ExecutorPackage } from '../../api/executor-packages';
import PageSkeleton from '../../components/PageSkeleton';
import { formatDateTime } from '../../utils/timeFormat';
import { runtimeLabel } from '../../utils/runtime-label';

const { Text } = Typography;

export interface ExecutorPackagesMobileListProps {
  packages: ExecutorPackage[];
  loading: boolean;
  /** 页内错误消息；非空时只表示「读失败」，绝不当成空库。 */
  loadError: string | null;
  /**
   * 本页无角色差异：上传/删除对页面使用者全开放，故不参与渲染门控。
   * 保留可选字段以兼容统一的移动列表契约（其它页面按角色传入）。
   */
  admin?: boolean;
  downloadingId: string | null;
  togglingId: string | null;
  onDownload: (pkg: ExecutorPackage) => void;
  onPush: (pkg: ExecutorPackage) => void;
  onToggleStatus: (pkg: ExecutorPackage) => void;
  onDelete: (id: string) => void;
  page: number;
  pageSize: number;
  total: number;
  onPageChange: (page: number) => void;
  /** 桌面 rowSelection 的移动端对等入口；不传则卡片不显示勾选框。 */
  selectedIds?: string[];
  onSelectionChange?: (ids: string[]) => void;
  /** keyset 模式：与桌面自绘「上一页 / 下一页」同语义，不渲染数字页码。 */
  stablePaging?: boolean;
  canPrev?: boolean;
  canNext?: boolean;
  onPrev?: () => void;
  onNext?: () => void;
  hasFilters?: boolean;
  onClearFilters?: () => void;
}

/** 状态 Tag 与桌面表格同一份枚举映射（活跃 / 已弃用 / 上传中 / 已删除）。 */
function statusTag(
  status: string,
  t: (key: string) => string,
): { color: string; label: string } {
  const map: Record<string, { color: string; label: string }> = {
    active: { color: 'green', label: t('execPkg.status.active') },
    deprecated: { color: 'orange', label: t('execPkg.status.deprecated') },
    uploading: { color: 'blue', label: t('execPkg.status.uploading') },
    deleted: { color: 'red', label: t('execPkg.status.deleted') },
  };
  return map[status] ?? { color: 'default', label: status };
}

/** 与桌面表格同口径的字节格式化（空值显示「—」）。 */
function fmtBytes(b?: number): string {
  if (!b) return '—';
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
  return `${(b / 1024 / 1024).toFixed(1)} MB`;
}

/**
 * 上传者可读化：与桌面 `shortUploader` 同规则——agent 自动产包的
 * `agent:sop:<uuid>` 截到 uuid 前 8 位，完整值放 title。
 */
function shortUploader(v: string): string {
  const m = /^agent:sop:([0-9a-f-]{8})/i.exec(v);
  return m ? `agent:sop:${m[1]}` : v;
}

export default function ExecutorPackagesMobileList({
  packages,
  loading,
  loadError,
  downloadingId,
  togglingId,
  onDownload,
  onPush,
  onToggleStatus,
  onDelete,
  page,
  pageSize,
  total,
  onPageChange,
  selectedIds = [],
  onSelectionChange,
  stablePaging = false,
  canPrev = false,
  canNext = false,
  onPrev,
  onNext,
  hasFilters = false,
  onClearFilters,
}: ExecutorPackagesMobileListProps) {
  const { t } = useTranslation();

  if (loading && packages.length === 0) {
    return (
      <div data-testid="exec-pkg-mobile-list" style={{ padding: '12px 14px' }}>
        <PageSkeleton variant="cards" />
      </div>
    );
  }

  return (
    <div
      data-testid="exec-pkg-mobile-list"
      style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: '12px 14px' }}
    >
      {onSelectionChange && packages.length > 0 ? (
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
          <Checkbox
            indeterminate={selectedIds.length > 0 && selectedIds.length < packages.length}
            checked={packages.length > 0 && selectedIds.length === packages.length}
            aria-label={t('execPkg.selectAll')}
            data-testid="exec-pkg-mobile-select-all"
            onChange={(e) => onSelectionChange(e.target.checked ? packages.map((pkg) => pkg.id) : [])}
          >
            {t('execPkg.selectAll')}
          </Checkbox>
          <span className="cx-toolbar-note">{t('execPkg.selected', { count: selectedIds.length })}</span>
        </div>
      ) : null}

      {packages.length === 0 ? (
        loadError ? null : (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={hasFilters ? t('execPkg.empty.noMatch') : t('execPkg.empty')}
          >
            {hasFilters && onClearFilters ? (
              <Button type="link" size="small" onClick={onClearFilters}>
                {t('execPkg.clearFilters')}
              </Button>
            ) : null}
          </Empty>
        )
      ) : (
        packages.map((pkg) => {
          const status = statusTag(pkg.status, t);
          const deprecating = pkg.status === 'active';
          return (
            <Card key={pkg.id} size="small" data-testid={`exec-pkg-mobile-card-${pkg.id}`}>
              {/* 行 1：包名 / 原始文件名 + 状态 */}
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'flex-start',
                  gap: 8,
                }}
              >
                <div style={{ display: 'flex', gap: 8, flex: 1, minWidth: 0, alignItems: 'flex-start' }}>
                  {onSelectionChange ? (
                    <Checkbox
                      checked={selectedIds.includes(pkg.id)}
                      aria-label={pkg.name}
                      data-testid={`exec-pkg-mobile-select-${pkg.id}`}
                      onChange={(e) => {
                        const next = e.target.checked
                          ? [...selectedIds, pkg.id]
                          : selectedIds.filter((id) => id !== pkg.id);
                        onSelectionChange(next);
                      }}
                    />
                  ) : null}
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <Text strong ellipsis={{ tooltip: pkg.name }} style={{ display: 'block' }}>
                      {pkg.name}
                    </Text>
                    {pkg.originalFilename ? (
                      <Text
                        type="secondary"
                        ellipsis={{ tooltip: pkg.originalFilename }}
                        style={{ display: 'block', fontSize: 12 }}
                      >
                        {pkg.originalFilename}
                      </Text>
                    ) : null}
                  </div>
                </div>
                <Tag color={status.color} style={{ marginInlineEnd: 0 }}>{status.label}</Tag>
              </div>

              {/* 行 2：版本 / 类型 */}
              <div style={{ marginTop: 6, display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                <Tag color="blue" style={{ marginInlineEnd: 0 }}>{pkg.version}</Tag>
                <Tag style={{ marginInlineEnd: 0 }}>
                  {pkg.type === 'universal' ? t('packages.type.universal') : runtimeLabel(pkg.type, t)}
                </Tag>
              </div>

              {/* 行 3：上传时间 + 可选平台 / 大小 / 上传者 */}
              <div
                style={{
                  marginTop: 6,
                  display: 'grid',
                  gridTemplateColumns: 'minmax(64px, auto) 1fr',
                  gap: '4px 10px',
                  fontSize: 12,
                }}
              >
                <span style={{ color: 'var(--chart-axis-text)' }}>{t('execPkg.col.createdAt')}</span>
                <span>{formatDateTime(pkg.createdAt)}</span>
                {pkg.platform ? (
                  <>
                    <span style={{ color: 'var(--chart-axis-text)' }}>{t('execPkg.col.platform')}</span>
                    <span>
                      {pkg.platform === 'universal' ? t('packages.type.universal') : pkg.platform}
                    </span>
                  </>
                ) : null}
                {pkg.fileSize ? (
                  <>
                    <span style={{ color: 'var(--chart-axis-text)' }}>{t('execPkg.col.size')}</span>
                    <span>{fmtBytes(pkg.fileSize)}</span>
                  </>
                ) : null}
                {pkg.uploadedBy ? (
                  <>
                    <span style={{ color: 'var(--chart-axis-text)' }}>{t('execPkg.col.uploadedBy')}</span>
                    <span title={pkg.uploadedBy} style={{ overflowWrap: 'anywhere' }}>
                      {shortUploader(pkg.uploadedBy)}
                    </span>
                  </>
                ) : null}
              </div>

              {/* 行 4：操作（与桌面操作列同一组文案 / 禁用条件 / pending） */}
              <div style={{ marginTop: 8 }}>
                <Space size={4} wrap>
                  <Tooltip title={t('execPkg.action.download')}>
                    <Button
                      size="small"
                      icon={<CloudDownloadOutlined />}
                      aria-label={t('execPkg.action.download')}
                      loading={downloadingId === pkg.id}
                      onClick={() => onDownload(pkg)}
                    />
                  </Tooltip>
                  <Tooltip title={t('execPkg.action.push')}>
                    <Button
                      size="small"
                      icon={<SendOutlined />}
                      type="primary"
                      aria-label={t('execPkg.action.push')}
                      disabled={pkg.status !== 'active'}
                      onClick={() => onPush(pkg)}
                    />
                  </Tooltip>
                  <Tooltip
                    title={
                      pkg.status === 'uploading'
                        ? t('execPkg.action.uploadingLockedTip')
                        : deprecating ? t('execPkg.action.deprecate') : t('execPkg.action.activate')
                    }
                  >
                    <Button
                      size="small"
                      icon={deprecating ? <StopOutlined /> : <CheckCircleOutlined />}
                      aria-label={deprecating ? t('execPkg.action.deprecate') : t('execPkg.action.activate')}
                      disabled={pkg.status === 'uploading'}
                      loading={togglingId === pkg.id}
                      onClick={() => onToggleStatus(pkg)}
                    />
                  </Tooltip>
                  <Tooltip title={t('execPkg.delete')}>
                    <Button
                      size="small"
                      danger
                      icon={<DeleteOutlined />}
                      aria-label={t('execPkg.delete')}
                      onClick={() => onDelete(pkg.id)}
                    />
                  </Tooltip>
                </Space>
              </div>
            </Card>
          );
        })
      )}

      {total > 0 ? (
        <div className="cx-panel-foot" style={{ padding: '4px 0 0' }}>
          <span className="cx-panel-foot-info">{t('execPkg.countRows', { count: total })}</span>
          {stablePaging ? (
            <Space size={12}>
              <Button size="small" icon={<LeftOutlined />} disabled={!canPrev} onClick={onPrev}>
                {t('execPkg.pager.prev')}
              </Button>
              <Button size="small" disabled={!canNext} onClick={onNext}>
                {t('execPkg.pager.next')}
                <RightOutlined />
              </Button>
            </Space>
          ) : (
            <Pagination
              size="small"
              current={page}
              pageSize={pageSize}
              total={total}
              showSizeChanger={false}
              onChange={onPageChange}
            />
          )}
        </div>
      ) : null}
    </div>
  );
}

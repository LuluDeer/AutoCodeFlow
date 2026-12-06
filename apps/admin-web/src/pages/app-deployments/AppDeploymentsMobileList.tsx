/**
 * 应用部署 · 移动端卡片列表（≤768px 结构级降级）。
 *
 * 桌面部署表固定 scroll.x=795，390px 下首屏只能看到执行器/状态/操作三列的一小截，
 * 其余字段全靠横向滚动。本组件把每行重排为一张小卡：
 *   顶部：执行器（含可读名 / 地址 / 版本 / 失败详情）
 *   右上：状态（部署状态 + 审批状态 + 灰度状态）
 *   底部：行内操作（审批 / 升级 / 停止 / 重新部署 / 删除）
 *
 * **行为零分叉**：三个单元格都直接调用桌面 columns 里的同一个 `render`，动作闭包、
 * admin 守卫、actingId 禁用、Popconfirm 后果文案全部沿用父组件那一份实现，本组件
 * 不复制任何审批/停止/删除逻辑。
 *
 * 态区分与页面既有分支同口径：
 *   · 首屏加载 → 卡片骨架（不把「还没读到」说成「没有部署」）；
 *   · 真·空列表 → `appDeploy.empty` 空态（页面已有空态分支时通常不会走到这里，
 *     保留作为组件独立使用时的兜底）；
 *   · 不发起任何请求。
 */
import { Card, Empty, Pagination } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { AppDeployment } from '../../api/applications';
import PageSkeleton from '../../components/PageSkeleton';

export interface AppDeploymentsMobileListProps {
  rows: AppDeployment[];
  /** 桌面表格的同一份列定义——单元格 render（含全部行内动作）从这里复用。 */
  columns: ColumnsType<AppDeployment>;
  loading: boolean;
  page: number;
  pageSize: number;
  total: number;
  onPageChange: (page: number) => void;
}

export default function AppDeploymentsMobileList({
  rows,
  columns,
  loading,
  page,
  pageSize,
  total,
  onPageChange,
}: AppDeploymentsMobileListProps) {
  const { t } = useTranslation();

  /**
   * 按 antd Table 的 render(value, record, index) 约定取单元格：
   * 带 dataIndex 的列（状态列）传行值，执行器/操作列没有 dataIndex 传 undefined。
   * 不直接写死 `render(undefined, ...)`——状态列靠第一个参数取 status，传空会把
   * 状态 Tag 渲染成空文案。
   */
  const renderCell = (key: string, row: AppDeployment, index: number) => {
    const column = columns.find((c) => c.key === key);
    if (!column?.render) return null;
    const dataIndex = 'dataIndex' in column ? column.dataIndex : undefined;
    const value = typeof dataIndex === 'string'
      ? (row as unknown as Record<string, unknown>)[dataIndex]
      : undefined;
    // rc-table 的 render 返回类型允许 RenderedCell（合并单元格指令）；本页列 render
    // 都是普通 ReactNode，这里按 Table 消费面的实际语义收窄给 JSX。
    return column.render(value, row, index) as ReactNode;
  };

  if (loading && rows.length === 0) {
    return (
      <div data-testid="app-deploy-mobile-list" style={{ padding: '12px 14px' }}>
        <PageSkeleton variant="cards" />
      </div>
    );
  }

  return (
    <div
      data-testid="app-deploy-mobile-list"
      style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: '12px 14px' }}
    >
      {rows.length === 0 ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('appDeploy.empty')} />
      ) : (
        rows.map((row, index) => (
          <Card key={row.id} size="small" data-testid={`app-deploy-mobile-card-${row.id}`}>
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'flex-start',
                gap: 8,
              }}
            >
              <div style={{ flex: 1, minWidth: 0 }}>
                {renderCell('executor', row, index)}
              </div>
              <div style={{ flexShrink: 0, textAlign: 'right' }}>
                {renderCell('status', row, index)}
              </div>
            </div>
            <div style={{ marginTop: 8 }}>
              {renderCell('actions', row, index)}
            </div>
          </Card>
        ))
      )}

      {total > 0 ? (
        <div style={{ display: 'flex', justifyContent: 'flex-end', paddingTop: 4 }}>
          <Pagination
            size="small"
            current={page}
            pageSize={pageSize}
            total={total}
            showSizeChanger={false}
            onChange={onPageChange}
            showTotal={(n) => t('appDeploy.count', { count: n })}
          />
        </div>
      ) : null}
    </div>
  );
}

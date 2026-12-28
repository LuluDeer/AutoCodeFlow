/**
 * 产物库（执行产物索引）主体展示区：平滑切换表格视图与可视化画廊卡片视图。
 *
 * - 表格模式保留原有桌面 Table 与移动端 compact cards（零回归）；
 * - 画廊模式接入 ArtifactGalleryGrid，统一桥接服务端筛选、onLoadPreview 富预览、
 *   downloadExecutionArtifact 下载与来源执行跳转；
 * - 视图切换包裹在 .artifacts-view-stage / .artifacts-view-pane 中，提供平滑入场过渡
 *   且遵守 prefers-reduced-motion（零 transition: all）。
 */
import { useCallback, useMemo, type ReactNode } from 'react';
import { Spin, Table, type TableProps } from 'antd';
import type { ArtifactRow } from '../../api/artifacts';
import ArtifactGalleryGrid, {
  type ArtifactGalleryItem,
} from '../../components/artifacts/ArtifactGalleryGrid';
import PageSkeleton from '../../components/PageSkeleton';
import { executionDeepLink } from '../../utils/artifactLibrary';
import {
  downloadExecutionArtifact,
  loadExecutionArtifactPreview,
  mapArtifactRowToGalleryItem,
} from './artifactGalleryAdapter';
import type { ArtifactsDisplayMode } from './displayMode';

export interface ArtifactsExecutionViewProps {
  displayMode: ArtifactsDisplayMode;
  list: ArtifactRow[];
  isLoading: boolean;
  isFetching: boolean;
  isError: boolean;
  isMobile: boolean;
  isCompactTable: boolean;
  taskMap: Record<string, string>;
  appMap: Record<string, string>;
  columns: TableProps<ArtifactRow>['columns'];
  filterResetKey: string;
  renderEmpty: () => ReactNode;
  renderMobileCard: (row: ArtifactRow) => ReactNode;
  onNavigate: (path: string) => void;
}

export default function ArtifactsExecutionView({
  displayMode,
  list,
  isLoading,
  isFetching,
  isError,
  isMobile,
  isCompactTable,
  taskMap,
  appMap,
  columns,
  filterResetKey,
  renderEmpty,
  renderMobileCard,
  onNavigate,
}: ArtifactsExecutionViewProps) {
  const galleryItems = useMemo(
    () => list.map((row) => mapArtifactRowToGalleryItem(row, taskMap, appMap)),
    [list, taskMap, appMap],
  );

  const handleSourceClick = useCallback(
    (item: ArtifactGalleryItem) => {
      if (item.taskId && item.executionId) {
        onNavigate(
          executionDeepLink({
            taskId: item.taskId,
            executionId: item.executionId,
          }),
        );
      }
    },
    [onNavigate],
  );

  if (isLoading) {
    return (
      <div style={{ padding: 16 }}>
        <PageSkeleton variant={displayMode === 'gallery' ? 'cards' : 'table'} rows={6} />
      </div>
    );
  }

  if (isError) return null;

  if (list.length === 0) {
    return <div style={{ padding: 24 }}>{renderEmpty()}</div>;
  }

  return (
    <div
      className="artifacts-view-stage"
      data-testid="artifacts-view-stage"
      data-display-mode={displayMode}
    >
      {displayMode === 'gallery' ? (
        <div
          key="gallery"
          className="artifacts-view-pane artifacts-view-pane--gallery"
          data-testid="artifacts-gallery-pane"
        >
          <ArtifactGalleryGrid
            items={galleryItems}
            loading={isFetching}
            defaultSourceType="execution"
            taskNameMap={taskMap}
            appNameMap={appMap}
            defaultViewMode="grid"
            hideViewToggle
            hideSearch
            filterResetKey={filterResetKey}
            onLoadPreview={loadExecutionArtifactPreview}
            onDownload={downloadExecutionArtifact}
            onSourceClick={handleSourceClick}
          />
        </div>
      ) : (
        <div
          key="table"
          className="artifacts-view-pane"
          data-testid="artifacts-table-pane"
        >
          {isMobile ? (
            // P2：移动端与桌面共用同一套 total/showTotal/分页回调，旧结果保留 + 更新中旋转。
            <Spin spinning={isFetching}>
              <div className="lpx-card-stack" style={{ padding: 12 }}>
                {list.map((row) => renderMobileCard(row))}
              </div>
            </Spin>
          ) : (
            <Table
              rowKey="id"
              columns={columns}
              dataSource={list}
              loading={isFetching}
              // 版式（列表页 V5）：表格自身**不渲染**页码器——页码器统一住在
              // 底栏 `cx-panel-foot`，与左侧真实总数同一条底带。antd 的内建页码器
              // 自带一条 border-top，与 panel-foot 叠成「两条底带」。
              pagination={false}
              scroll={{ x: isCompactTable ? 660 : 1130 }}
            />
          )}
        </div>
      )}
    </div>
  );
}

/**
 * 审计列表 · 错误/空态与分页三态（从 audit/index.tsx 外提）。
 *
 * R5：主查询失败时空态与分页必须由同一个 error 门控关掉——错误态返回
 * `null`（antd 显式 null 才能屏掉默认「暂无数据」），分页 `active:false`。
 */
import { Empty } from 'antd';
import PageSkeleton from '../../components/PageSkeleton';

export const auditPagerState = (
  error: unknown,
  stablePaging: boolean,
  cursorIndex: number,
  nextCursor: string | null,
  isMobile: boolean,
  page: number,
  pageSize: number,
  total: number,
) => error ? { active: false, prevDisabled: true, nextDisabled: true } : stablePaging ? { active: true, prevDisabled: cursorIndex === 0, nextDisabled: nextCursor === null } : { active: isMobile, prevDisabled: page <= 1, nextDisabled: page * pageSize >= total };

/** R5：错误态返回 null（antd 显式 null 才能屏掉默认「暂无数据」），移动端与桌面共用。 */
export const auditEmptyNode = (error: unknown, isLoading: boolean, emptyText: string) => error ? null : isLoading ? <PageSkeleton variant="table" rows={3} /> : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={emptyText} />;

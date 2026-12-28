import { useEffect, useRef } from 'react';
import { MAX_PAGE_NUMBER } from '../../utils/pageSize';

/**
 * TaskListPage 的分页状态回收（服务端 OFFSET 分页）。
 *
 * 1) 越界页自愈：`?page=999`、分享链接过期、删除/筛选后 total 缩小，都会让
 *    `page` 指向一个超出 `ceil(total / pageSize)` 的页。antd 的 Pagination 只在
 *    渲染层钳制显示（还是显示第 1 页），表格主体却按 `page=999` 拉回空列表——
 *    用户看到「暂无任务」与「共 N 条」并存。这里在数据落地后用真实 total 把
 *    page 收敛到末页（最多再发一发请求，有限步收敛）。
 * 2) 换页滚动复位：页码器在列表底部，用户必须先滚到底才能点；换页后浏览器
 *    保持 scrollY，第一行被顶在视口上方。page / pageSize / 游标页变化时把
 *    列表面板滚回顶部（初始挂载不动，避免深链进场被抢滚动）。
 *
 * 两条都只在浏览器布局引擎下才有意义（JSDOM 无滚动/无真实高度），故用真浏览器
 * spec 守护；纯逻辑不依赖路由，可被任意列表页复用。
 */
export interface TaskListPageRecoveryArgs {
  page: number;
  pageSize: number;
  total: number;
  loading: boolean;
  error: unknown;
  /** keyset（游标）模式没有页码坐标系，不做越界钳制。 */
  stablePaging: boolean;
  /** 游标栈下标：keyset 模式换页时 page 不变，但滚动仍需复位。 */
  cursorIndex: number;
  setPage: (page: number) => void;
}

export function useTaskListPageRecovery({
  page,
  pageSize,
  total,
  loading,
  error,
  stablePaging,
  cursorIndex,
  setPage,
}: TaskListPageRecoveryArgs): void {
  // 末页按 total 推导，但必须与后端 `PageQueryDto.page` 的 @Max(10000) 同口径：
  // total > 200,000 时 ceil(total/pageSize) 会越过 10000，钳位反而把越界页写进
  // state 并让下一次请求吃 400。先算末页再封顶，与 exec-page-clamp 一致。
  const maxPage = Math.min(Math.max(1, Math.ceil(total / pageSize)), MAX_PAGE_NUMBER);
  useEffect(() => {
    if (!stablePaging && !loading && !error && total > 0 && page > maxPage) setPage(maxPage);
  }, [stablePaging, loading, error, total, page, maxPage, setPage]);

  const navKey = `${page}:${pageSize}:${cursorIndex}`;
  const prevNavKeyRef = useRef(navKey);
  /** 换页后待复位的滚动标记：等新一页数据落地再滚，避免被数据刷新时的滚动回弹抢回。 */
  const pendingScrollRef = useRef(false);
  useEffect(() => {
    if (prevNavKeyRef.current === navKey) return;
    prevNavKeyRef.current = navKey;
    pendingScrollRef.current = true;
  }, [navKey]);

  // 页码器在列表底部，点击时浏览器会先把页码按钮滚进视口；若在 navKey 变化
  // 当拍就 scrollIntoView，随后新页数据落地（skeleton → 数据行）时 scrollY
  // 会被拉回底部（实测 592），首行再次被顶出视口。等 loading 结束并在下一帧
  // 复位，让滚动复位成为最后一次滚动；instant 绕开全局平滑滚动动画。
  useEffect(() => {
    if (!pendingScrollRef.current || loading || error) return;
    pendingScrollRef.current = false;
    const frame = requestAnimationFrame(() => {
      document.querySelector<HTMLElement>('[data-testid="tasklist-panel"]')?.scrollIntoView?.({
        block: 'start',
        behavior: 'instant',
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [navKey, loading, error]);
}

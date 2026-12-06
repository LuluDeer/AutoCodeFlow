/**
 * R6/task-28a：执行记录分页的「页码语义」唯一事实源（纯函数，无 React 依赖）。
 *
 * ## 为什么单独成文件
 *
 * `TaskDetailPage.tsx` 在体量棘轮顶格（`scripts/source-size-baseline.json`：
 * nonCommentLines=1039 / functionLines=1012，只许降不许升）⇒ 钳位判断无处可放。
 * 照同目录 `version-view-models.tsx` 的先例外提为纯声明模块：页面只 import
 * 常量与纯函数，行为判断集中在这里。
 *
 * ## 语义（与后端 `PageResult` 对齐）
 *
 * · `total` 是**任务级**执行记录总数，与请求的是第几页无关；
 * · `page` 是 1 起的页码，合法区间 = `[1, ceil(total / pageSize)]`；
 * · `total = 0` 时仍有第 1 页（空态），末页不是第 0 页；
 * · `total` 未知（首屏未返回 / 换页请求在途）时**不钳**：未知 ≠ 越界，
 *   此时按用户请求的页码取数，拿到 total 后再由页面在渲染期纠正。
 *
 * 深链 `?page=5` 的入口在页面初始化时调用 `parseExecPage`（只认正整数，
 * 非法/缺省回落 1）——与列表页 `parseUrlState` 的数字口径一致。
 *
 * 页码上限与后端 `PageQueryDto.page` 的 `@Max(10000)` 对齐：解析、钳位、
 * 由 total 推出的末页三处都封顶 10000，total > 200,000 时也不会产生
 * `ceil(total / 20) > 10000` 的越界页码（否则请求必吃 400）。归一化复用
 * `utils/pageSize` 的 `parsePage`，与 TaskListPage/ExecutionsPage 同口径。
 */

import { MAX_PAGE_NUMBER, parsePage } from '../../utils/pageSize';

/** 执行记录每页条数：页面查询、分页器与钳位共用同一常量（禁止各写 20）。 */
export const EXEC_PAGE_SIZE = 20;

/** 末页页码（total ≤ 0 也至少 1 页；后端上限 10000 封顶）。 */
function execMaxPage(total: number): number {
  if (!Number.isFinite(total) || total <= 0) return 1;
  return Math.min(Math.max(1, Math.ceil(total / EXEC_PAGE_SIZE)), MAX_PAGE_NUMBER);
}

/** 把页码钳到 `[1, min(ceil(total / pageSize), 10000)]`（纯函数；越界时严格变小）。 */
export function clampExecPage(page: number, total: number): number {
  return Math.min(parsePage(page), execMaxPage(total));
}

/** 从 URL search 串解析深链页码：`?page=5` ⇒ 5；越界 ⇒ 10000；非法/缺省 ⇒ 1。 */
export function parseExecPage(search: string): number {
  return parsePage(new URLSearchParams(search).get('page'));
}

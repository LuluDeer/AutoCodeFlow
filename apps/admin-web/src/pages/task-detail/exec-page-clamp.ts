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
 */

/** 执行记录每页条数：页面查询、分页器与钳位共用同一常量（禁止各写 20）。 */
export const EXEC_PAGE_SIZE = 20;

/** 把任意输入归一成合法页码（非有限值 / 小于 1 ⇒ 1；小数向下取整）。 */
function normalizeExecPage(page: number): number {
  return Number.isFinite(page) && page >= 1 ? Math.floor(page) : 1;
}

/** 末页页码（total ≤ 0 也至少 1 页：空任务停在第 1 页，不出现第 0 页）。 */
function execMaxPage(total: number): number {
  if (!Number.isFinite(total) || total <= 0) return 1;
  return Math.max(1, Math.ceil(total / EXEC_PAGE_SIZE));
}

/** 把页码钳到 `[1, ceil(total / pageSize)]`（纯函数；越界时严格变小）。 */
export function clampExecPage(page: number, total: number): number {
  return Math.min(normalizeExecPage(page), execMaxPage(total));
}

/** 从 URL search 串解析深链页码：`?page=5` ⇒ 5；非法/缺省 ⇒ 1。 */
export function parseExecPage(search: string): number {
  const raw = new URLSearchParams(search).get('page');
  return raw === null || raw.trim() === '' ? 1 : normalizeExecPage(Number(raw));
}

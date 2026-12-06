/**
 * 列表页分页参数（pageSize / page）解析的唯一事实源。
 *
 * 后端契约（`apps/admin-api/src/common/dto/pagination.dto.ts` 的 `PageQueryDto`）：
 * `pageSize` 必须是整数，`@Min(1)`、`@Max(100)`，默认 20。前端所有 pageSize
 * 来源——URL 深链首帧、URL→state 二次同步、请求边界、分页器 `onChange`、
 * 本地保存视图回填——都必须经过这里，避免各页再各写一套 1..100 校验后漂移
 * （R25/R26：`?pageSize=999` 曾被原样发给后端，触发 400 并把英文校验文案
 * 铺到页面错误态；部分页面则出现 UI 显示 999 条/页、请求却按 20 条/页的漂移）。
 *
 * ## 为什么非法深链回落默认 20，而不是 clamp 到 1 / 100
 *
 * · `?pageSize=999` 并不代表「用户选择 100 条/页」。钳到 100 会把这串坏链接
 *   伪装成合法意图：地址栏仍写着 999，页面却按 100 条/页渲染，且 100 条远大于
 *   产品默认页大小，会放大首屏请求与渲染开销；
 * · `?pageSize=0` / 负数钳到 1 同理——请求虽然能被后端接受，但分享链接的语义
 *   已被悄悄改写，反而让坏链接更难被发现；
 * · 统一回落产品默认值（与后端缺省一致），保证「URL 里的值 == UI 显示 ==
 *   真实请求参数」三者始终同口径，这就是 R25/R26 要防的漂移。
 */

/** 产品默认每页条数，与后端 `PageQueryDto.pageSize` 的缺省值一致。 */
export const DEFAULT_PAGE_SIZE = 20;

/** 后端 `PageQueryDto` 的 `@Max(100)`：超过即非法请求（400）。 */
export const MAX_PAGE_SIZE = 100;

/** 合法 pageSize：整数且落在 `[1, MAX_PAGE_SIZE]`。 */
function isValidPageSize(value: number): boolean {
  return Number.isInteger(value) && value > 0 && value <= MAX_PAGE_SIZE;
}

/**
 * 把任意来源的 pageSize 归一成后端可接受的整数。
 *
 * · 合法（`Number(raw)` 后为 1..100 的整数）→ 原样返回；
 * · 其余（`undefined` / `null` / `''` / `'abc'` / 0 / 负数 / 小数 /
 *   `Infinity` / `NaN` / 超过 100）→ `fallback`；
 * · `fallback` 自身也必须是 1..100 的整数，否则回落到 `DEFAULT_PAGE_SIZE`，
 *   防止调用方传入坏默认值后继续污染请求。
 */
export function parsePageSize(
  raw: unknown,
  fallback: number = DEFAULT_PAGE_SIZE,
): number {
  const safeFallback = isValidPageSize(fallback)
    ? fallback
    : DEFAULT_PAGE_SIZE;
  const parsed = Number(raw);
  return isValidPageSize(parsed) ? parsed : safeFallback;
}

/** 后端 `PageQueryDto` 的 `@Max(10000)`：页码超过即非法请求（400）。 */
export const MAX_PAGE_NUMBER = 10000;

/** 页码解析选项；`max` 自身非法时回落 `MAX_PAGE_NUMBER`。 */
export interface ParsePageOptions {
  max?: number;
}

/**
 * 页码（page）解析的唯一事实源——与 `parsePageSize` 同一份「URL/视图/请求」
 * 口径，收敛各页曾各写一套 `Number.isInteger(p) && p > 0` 的无上限漂移。
 *
 * 后端 `PageQueryDto.page` 是 `@IsInt()`、`@Min(1)`、`@Max(10000)`：深链
 * `?page=99999` 原样进请求必吃 400。与 pageSize 的差别在越界语义——
 * page 是**有序位置**，越界有明确对应（末页），故钳到 `max` 而不是回落 1；
 * 非法输入（非整数 / 缺省 / 0 / 负数 / 小数 / Infinity / NaN）才回落 1。
 *
 * · 合法整数（≥1）→ 原样返回，超过 `max` → 钳到 `max`；
 * · 其余（`undefined` / `null` / `''` / `'abc'` / 0 / 负数 / 小数 /
 *   `Infinity` / `NaN`）→ 1；
 * · `max` 非法（<1 / 非整数 / NaN）→ 用 `MAX_PAGE_NUMBER`，避免把坏上界
 *   继续传进请求。
 */
export function parsePage(
  raw: unknown,
  { max = MAX_PAGE_NUMBER }: ParsePageOptions = {},
): number {
  const safeMax = Number.isInteger(max) && max >= 1 ? max : MAX_PAGE_NUMBER;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1) return 1;
  return Math.min(parsed, safeMax);
}

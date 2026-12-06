/**
 * PAGINATION-BOUNDS：服务层分页参数的**唯一**钳制契约。
 *
 * ## 为什么需要它（而不是靠 DTO）
 *
 * `PageQueryDto` 上的 `@Min(1) / @Max(10000) / @IsInt` 只守 **HTTP 入口**：
 * 内部调用方——其它 service、脚本、agent 工具（`tool-binder` 把模型给的自由
 * JSON 直调 service，不经 `ValidationPipe`）——不受 class-validator 约束。
 * 未钳制的后果不是「分页偏一点」：
 *   · `page=0/-5` ⇒ `skip=(page-1)*pageSize` 为负 ⇒ PG 拒绝 `OFFSET -N`（500）；
 *   · `pageSize` 负数 ⇒ `LIMIT -N` 同样被 PG 拒绝；
 *   · `NaN` 会穿透简单的 `Math.max/Math.min`（`Math.max(1, NaN)=NaN`）直达
 *     skip/take；
 *   · `page=1e9` ⇒ 深 OFFSET + 全量 COUNT，可钉满连接池。
 *
 * ## 口径（与 event-subscription.service.ts 的 `safePage` / `safeLimit` 一致）
 *
 * · `page` ∈ [1, 10000]（对齐 `PageQueryDto` 的 @Max(10000)）；
 * · `pageSize` ∈ [1, 100]（对齐 `PageQueryDto` 的 @Max(100)）；
 * · 非有限数 / 非 number（NaN、±Infinity、字符串、undefined）一律**视同未传**，
 *   回落调用方给的 fallback（默认 1 / 20），**不抛 400**——沿用本仓
 *   「非法深链安全回落」契约；
 * · 小数按 `Math.trunc` 截断（1.9 → 1），避免 offset 出现小数。
 *
 * 语义边界：本 util 只钳制**值**，不改变分页语义；调用方仍负责把钳制后的
 * page/pageSize 回显到响应信封（`paginate(..., page, pageSize)`）。
 */

function pick(
  raw: unknown,
  fallback: number,
  min: number,
  max: number,
  defaultFallback: number,
): number {
  // fallback 自身也必须是有限数：否则 `Math.max(1, NaN)=NaN` 会重新引入 NaN。
  const base = Number.isFinite(fallback) ? fallback : defaultFallback;
  const n =
    typeof raw === "number" && Number.isFinite(raw) ? Math.trunc(raw) : base;
  return Math.min(max, Math.max(min, n));
}

/** page ∈ [1,10000]；非有限数视同未传（回落 `fallback`，默认 1）。 */
export function clampPage(raw: unknown, fallback = 1): number {
  return pick(raw, fallback, 1, 10000, 1);
}

/** pageSize ∈ [1,100]；非有限数视同未传（回落 `fallback`，默认 20）。 */
export function clampPageSize(raw: unknown, fallback = 20): number {
  return pick(raw, fallback, 1, 100, 20);
}

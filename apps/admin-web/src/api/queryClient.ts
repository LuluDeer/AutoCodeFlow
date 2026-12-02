import { QueryClient } from '@tanstack/react-query';

/**
 * ARCH-26: TanStack Query 全局默认（渐进引入——新页面/改造页消费 src/api/queries.ts
 * 薄层 hooks 自动继承；既有 ahooks useRequest 页面保持原样，全站推广留后续轮）。
 * - staleTime 30s：对齐原 Dashboard 各卡 30s 轮询节奏，切页回来 30s 内不再重复拉取；
 * - refetchOnWindowFocus 关闭：管理台多 Tab 并开场景下，聚焦瞬间全 key 重取
 *   会造成请求风暴，轮询/失效策略已覆盖数据新鲜度；
 * - refetchOnReconnect 保留默认 true：断网恢复后自动拉取最新数据。
 *
 * F-32（DEEP_REVIEW 0ef3bbe）：**重试职责归一**——重试只保留一层，落在传输层
 * （api/client.ts 的响应拦截器：仅安全方法、1 次、1s 退避）。此前 Query 层
 * retry=2 与之叠加，一次失败最多打 6 发请求（3 次 Query 尝试 × 2 次 axios 尝试），
 * 且每次尝试失败都弹一次 toast（"双报错"放大成 3 条）。
 * 选择保留 axios 层而非 Query 层，理由：
 *  1) axios 层覆盖**全部**调用方（含尚未迁 Query 的 ahooks useRequest 页面），
 *     去掉它会让旧页面彻底失去重试；Query 层只覆盖已迁移页面；
 *  2) axios 层的错误 toast 是唯一的全局错误出口，若由 Query 层重试，每次重试
 *     都会再弹一条 toast（拦截器对每次失败都提示），需要额外去重改造才能收敛；
 *  3) 单层后请求放大收敛为最多 2 发、toast 恒 1 条。
 * 因此 Query 层显式 retry:false —— 重试能力仍在（传输层），不会双重叠加。
 */

/**
 * R8（web-runtime-round2，P3）：轮询查询的 `meta.polling` 标记。
 *
 * 为什么需要它：R8 要求「轮询请求跳过传输层重试，一次性请求保留重试」。
 * 判定面因此分成两层，且两层必须**同源**标记，不能各判各的：
 *  - 传输层（client.ts）：看本次请求有没有登记「免传输层重试」的 signal；
 *  - Query 层（本文件）：看 query.meta.polling —— 轮询查询显式 `retry: false`，
 *    将来若有人把全局 retry 改回数值（历史上真发生过），轮询也不会被 Query 层
 *    复活成 2 发。
 *
 * **为什么 meta 判定放在 `pollingQueryOptions()` 而不是 `defaultOptions.queries.retry`**：
 * 本仓 @tanstack/query-core 5.107 的 `ShouldRetryFunction` 签名是
 * `(failureCount, error) => boolean`——**拿不到 query/meta**（v4 曾是
 * `(failureCount, error, query)`）。所以「在默认 retry 判定里读 meta.polling」在
 * 这个版本上做不到；能表达同一契约的唯一位置是每条查询自己的 options。
 * `pollingQueryOptions()` 就是那个唯一入口：所有轮询 hook 都 spread 它，
 * 改一处即改全部，不会出现「一半 hook 记得写、一半忘了」。
 */
export const POLLING_QUERY_META: Record<string, unknown> = { polling: true };

/** R8：轮询查询统一 options（Query 层不重试 + 打 polling 标记）。 */
export function pollingQueryOptions(): { retry: false; meta: Record<string, unknown> } {
  return { retry: false, meta: POLLING_QUERY_META };
}

/**
 * R8：跨层「本次 fetch 免传输层重试」登记表。
 *
 * 为什么键是 AbortSignal 而不是 URL/config 字段：
 *  - api 层（api/metrics.ts 等）只把 `signal` 透传给 axios，`queries.ts` 没有
 *    config 注入口——想在轮询 hook 上挂 `config.skipRetry` 就得改 10+ 个 api
 *    模块签名，超出本轮修法的最小面；
 *  - 同一个 URL 的并发放射里既有轮询也有一次性动作（Dashboard「刷新」按钮触发的
 *    refetch 与下一拍轮询同 key 同 URL），按 URL 标记会把一次性请求的重试一起
 *    砍掉；按「这一次 fetch」才能区分。TanStack 每次 fetch 传一个新的 AbortSignal，
 *    api 层原样透传（axios 浅拷贝 config 时 signal 是同一对象引用），
 *    响应拦截器的 `err.config.signal` 因此能精确对上；
 *  - WeakSet 不会泄漏：signal 被 GC 时条目自动消失，无需清理逻辑。
 *
 * 为什么登记表住在本文件而不是 client.ts：若住在 client.ts、由 queries.ts 反向
 * import，任何 `vi.mock('../api/client', () => ({ client: {...} }))`（本仓 34 个
 * 测试这样写）都会因为 mock 工厂没列这个新导出而在访问时抛
 * 「No export defined on mock」。本文件只依赖 @tanstack/react-query，是
 * Query 层（queries.ts 写入）与传输层（client.ts 读取）之间无环的共同落点。
 */
const noTransportRetrySignals = new WeakSet<object>();

/** R8：把本次 fetch 的 signal 登记为「失败直接抛，不重放」。 */
export function markNoTransportRetry(signal: unknown): void {
  if (typeof signal === 'object' && signal !== null) noTransportRetrySignals.add(signal);
}

/** R8：传输层查询用——本次请求是否已登记免重试。 */
export function isNoTransportRetrySignal(signal: unknown): boolean {
  return typeof signal === 'object' && signal !== null && noTransportRetrySignals.has(signal);
}

export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 30_000,
        retry: false,
        refetchOnWindowFocus: false,
      },
    },
  });
}

/** 应用级单例（main.tsx 挂到 QueryClientProvider） */
export const queryClient = createQueryClient();

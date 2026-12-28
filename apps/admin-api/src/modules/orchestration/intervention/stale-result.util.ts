/**
 * R75 / W38 · 恢复一个节点时清掉「上一次没跑成」留下的两个命名空间。
 *
 * `result` 是共享 jsonb（节点产出也写它）。预算不可用与推进器收敛各往里面写了
 * `result.dispatch.budget` / `result.promoter` 作为「为什么卡住」的判据；但
 * resume / retry / reassign 把节点放回 `queued` / `created` 时**不清**它们，于是：
 *   · 任何照 `result` 读原因的读者，都会把「已恢复、甚至已成功」的节点重新标成卡住；
 *   · 下一轮 dispatch 再写 `deferCount` 时旧计数还在（退避起点错位）。
 *
 * 前端（R74 / W37）加了一道状态自洽闸门兜底——只有 `blocked` / `escalated` 才显示原因。
 * 那是兜底不是根治：根在这里。本片段就是那个根治。
 *
 * 只删这两个命名空间：`dispatch` 下别的键与 `promoter` 之外的键一概保留；
 * `#-` 路径删除在路径不存在时是 no-op；`result` 不是对象（NULL / 标量 / 数组）时原样不动。
 */
export const CLEAR_STALE_RESULT_SQL = `"result" = CASE
  WHEN jsonb_typeof("result") = 'object'
    THEN ("result" - 'promoter') #- '{dispatch,budget}'
  ELSE "result"
END`;

/**
 * 把片段拼进既有 SET 子句（`SET "state" = 'queued', "sla_at" = NULL, "finished_at" = NULL`）。
 *
 * 用字符串函数而不是到处手写一行：七个写点里任何一个漏了，都是同一类「旧原因复活」，
 * 而漏的那个不会有任何报错。把「哪些 SET 需要清」变成可 grep 的一处调用。
 */
export function withStaleResultCleared(setClause: string): string {
  return `${setClause},\n         ${CLEAR_STALE_RESULT_SQL}`;
}

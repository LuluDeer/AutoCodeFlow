/**
 * R15 · task-58 —— 扇出路径的 **prev lastTriggerTime 批读**（从 `task.service.ts`
 * 搬出，唯一目的是让「扩宽 id 集」这件事有一个可被单测直接钉住的落点）。
 *
 * ## 它是什么
 *
 * `triggerDependentTasks` 在 claim 之前必须知道每个下游的**原** `lastTriggerTime`
 * （trigger 失败时 `rollbackDependencyClaim` 的 CAS 要按原值回写）。NETOPT-4② 把
 * 旧实现的「循环内逐下游 findOne」压成循环外**一条** `find`。
 *
 * ## R15 · task-58：为什么 id 集要包含「依赖」
 *
 * 跨实例多跑的可观测性需要「下游的**依赖**」在 claim 窗口内是否被别人 claim 过。
 * R14 判定「补它需要一条新 SELECT」。复核发现**不需要**：本条语句本来就发，
 * 把 id 集从「下游自己」扩成「下游 ∪ 它们的依赖」（`collectFanoutWatchIds`）
 * 仍是**同一条**语句 ⇒ 语句数不涨（R7 的 W 无关性不变），代价只是多回 D 行。
 *
 * ## 为什么要有分批兜底（不要读成「过度设计」）
 *
 * `In(ids)` 会展开成 **N 个绑定参数**，PG 扩展协议上限 65535（R9-FIX 实测
 * 65535 OK / 65536 FAIL）。旧实现只有 W 个 id，扩宽后变成 W + D：300 下游 ×
 * 300 依赖 = 9 万，会**从「多回几行」变成「整条语句直接失败」** —— 那是把 P2
 * 观测做成了 P1 回归。所以：单个 id 分片 ≤ `MAX_PREV_READ_IDS_PER_STATEMENT`
 * （20000，与 gate 的分批阈值同量级、留足 3 倍余量），超阈值才分批 + 一条 warn
 * （**可见降级，不是静默**）。绝大多数扇出（W≤几百）恒为 1 条语句。
 */
import { In, Repository } from "typeorm";
import { Task } from "./entities/task.entity";
import { collectFanoutWatchIds } from "./dependency-fanout-observability.util";

/**
 * 单条 prev 批读的 id 上限。
 *
 * 取 20000：`In(...)` 展开后参数数 = id 数，PG 上限 65535，留 3 倍余量；
 * 与 `MAX_DEP_IDS_PER_STATEMENT`（gate 的分批阈值）同量级，避免同一拍里
 * 「闸说可以、prev 读炸了」这种口径分裂。
 */
export const MAX_PREV_READ_IDS_PER_STATEMENT = 20_000;

/** 窄签名：真实装配是 `Repository<Task>`，单测替身只需 `find`。 */
export type PrevReadTaskRepo = Pick<Repository<Task>, "find">;

export interface PrevReadLogger {
  warn(message: string): void;
}

/**
 * 批量读 `tasks(id, lastTriggerTime)`，返回 `id → 行` 的 Map。
 *
 * @param tasks         本拍的下游任务（含 `dependencies`）
 * @param logger        分批时的可见化出口（**必填**——降级不许静默）
 * @returns `Map<id, { id, lastTriggerTime }>`，含下游与它们的依赖
 */
export async function loadPrevLastTriggerTimes(
  repo: PrevReadTaskRepo,
  tasks: readonly Pick<Task, "id" | "dependencies">[],
  logger: PrevReadLogger,
): Promise<Map<string, { id: string; lastTriggerTime: Date | null }>> {
  const out = new Map<string, { id: string; lastTriggerTime: Date | null }>();
  if (tasks.length === 0) return out;
  const ids = collectFanoutWatchIds(tasks);
  const chunks: string[][] = [];
  for (let i = 0; i < ids.length; i += MAX_PREV_READ_IDS_PER_STATEMENT) {
    chunks.push(ids.slice(i, i + MAX_PREV_READ_IDS_PER_STATEMENT));
  }
  if (chunks.length > 1) {
    logger.warn(
      `R15 prev lastTriggerTime read: ${ids.length} ids across ${tasks.length} downstream task(s) exceed ${MAX_PREV_READ_IDS_PER_STATEMENT} per statement — issuing ${chunks.length} batched reads (semantics unchanged, per-chunk results merged)`,
    );
  }
  for (const chunk of chunks) {
    const rows = await repo.find({
      where: { id: In(chunk) },
      select: { id: true, lastTriggerTime: true },
    });
    for (const row of rows) out.set(row.id, row);
  }
  return out;
}

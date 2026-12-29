import { DataSource, EntityManager, In, Repository } from "typeorm";
import { BlockStrategy, Task } from "./entities/task.entity";
import {
  ExecutionStatus,
  TaskExecution,
} from "./entities/task-execution.entity";
import { transitionToTerminal } from "./execution-terminal";
import { Executor } from "../executor/entities/executor.entity";

/**
 * N-14（chaos 场景④真发现）：blockStrategy 闸门的单一事实源。
 *
 * 此前闸门只在本文件的调用方之一 SchedulerService.enqueue()（cron/fixed_rate/
 * misfire）内联——手动/API/依赖触发经 TaskService.trigger() 直入 BullMQ，
 * 完全绕过 block 策略（cover_early 任务手动二次触发两执行并发，2026-10-01
 * chaos 实测）。本模块把闸门抽为共享 util，两条路径同规则。
 *
 * ## 比较维度：「任务 + 参数」（朴素「仅按任务」方案已被否决）
 *
 * 直接按 taskId 拦截会误伤「同任务不同参数」的合法并发（发货程序按订单
 * 传参：A 订单在发，B 订单的触发会被覆盖/丢弃——B 的货就没了）。调度路径
 * 从未踩坑只因 cron/fixed_rate 恒用 task.params 同参，不是设计考虑过参数。
 * 因此闸门只对 **params 规范化等价** 的在跑/排队执行生效：
 * - 同参（重复工作）→ 按策略 discard/cover_early；
 * - 异参（不同工作）→ 放行并发。
 *
 * ## 与互斥组（MUTEX-01）的正交关系
 *
 * 互斥组管执行层「同设备×同组串行」（WAITING 排队 + 10s sweep 唤醒），
 * 本闸门管触发层「重复工作判定」，两层都须通过、互不感知。统计范围保持
 * In([RUNNING, WAITING])：WAITING（互斥/部署约束排队）计入「前一轮还没
 * 跑完」；PENDING 刻意不计入（BullMQ backlog 是常态，计入会改变既有语义）。
 *
 * ## 选型边界（文档化）
 *
 * - cover_early：强杀同参在跑执行（无断点续接）后新触发从头重做——受害者
 *   恒为同参执行，工作量不丢（与 maxRetry 重试同构；非幂等副作用是任务
 *   作者借 maxRetry/retryableErrors 慎重处理的既有面）；
 * - serial：触发层不拦（本函数直接放行），串行语义由互斥组执行层承担，
 *   不可中断/不可重来的任务应选它；
 * - discard：同参在跑即放弃本轮（手动/API 面 409，调度面静默跳过）。
 */

/**
 * params 规范化：递归排序对象键的稳定 JSON 序列化，供「同参」判定。
 * - 对象键序不敏感（{a,b} 与 {b,a} 等价）；数组保序（有序列表是语义的一部分）；
 * - 值为 undefined 的对象键等价于不存在（与 JSON 序列化行为一致）；
 * - 顶层/叶级 undefined 归一为 null。
 */
export function canonicalizeParams(
  params: Record<string, unknown> | null | undefined,
): string {
  return JSON.stringify(canonicalizeValue(params ?? null));
}

function canonicalizeValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalizeValue);
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const v = (value as Record<string, unknown>)[key];
      if (v !== undefined) out[key] = canonicalizeValue(v);
    }
    return out;
  }
  return value ?? null;
}

export interface BlockStrategyGateHooks {
  /** 闸门动作的可观测出口（调度面/手动面的日志口径各自拼接） */
  warn(message: string): void;
  /** 被覆盖 RUNNING 执行的执行器槽位回退（未提供则不释放） */
  releaseSlot?(address: string | null): Promise<void>;
  /** 被覆盖且已派发执行的进程终止下发（A4：先终态后 kill，见下）。
   *
   * P2-3（2026-10-26 第三轮审计）：第三个参数透传被覆盖行的 executorId
   * （行身份，迁移 0055 前的存量行为 null）——pull 同址多行时 kill 必须按行
   * 寻路进正确的命令队列，仅按 address 会进别行队列而静默 miss。 */
  notifyKill?(
    executionId: string,
    address: string,
    executorId?: string | null,
  ): Promise<void>;
  /** discard 命中的 metrics 出口（调度面 recordTriggerSkippedBlockStrategy） */
  onDiscardSkip?(): void;
}

export type BlockStrategyGateOutcome = "proceed" | "skip";

/**
 * 对一次触发施加 blockStrategy 闸门。
 *
 * @param task 触发目标（需 id/name/blockStrategy；调用方保证已取到新态）
 * @param incomingParams 本次触发的生效参数（行将写入的 params：手动面为
 *   dto.params ?? task.params，调度面恒 task.params）
 * @param execRepo 执行行仓储
 * @returns "skip"=丢弃本轮触发（调用方终止：调度面 return null / 手动面 409）；
 *   "proceed"=放行（含 cover 已完成取消动作后的放行）
 */
export async function applyBlockStrategyGate(
  task: Pick<Task, "id" | "name" | "blockStrategy">,
  incomingParams: Record<string, unknown> | null | undefined,
  execRepo: Repository<TaskExecution>,
  hooks: BlockStrategyGateHooks,
): Promise<BlockStrategyGateOutcome> {
  if (task.blockStrategy === BlockStrategy.SERIAL) return "proceed";

  const actives = await execRepo.find({
    where: {
      taskId: task.id,
      status: In([ExecutionStatus.RUNNING, ExecutionStatus.WAITING]),
    },
  });
  const incoming = canonicalizeParams(incomingParams);
  const sameParams = actives.filter(
    (row) => canonicalizeParams(row.params) === incoming,
  );
  if (sameParams.length === 0) return "proceed";

  if (task.blockStrategy === BlockStrategy.DISCARD) {
    hooks.warn(
      `Task "${task.name}" is ${sameParams[0].status.toUpperCase()} with ${sameParams.length} same-params active execution(s) (blockStrategy=DISCARD), skip trigger`,
    );
    hooks.onDiscardSkip?.();
    return "skip";
  }

  // COVER_EARLY：取消全部同参在跑/排队执行（新触发取而代之）。逐条处理——
  // 多条同参并发只能在竞态或历史存量下出现，全部清掉比旧实现的「只覆盖最新
  // 一条」（findOne DESC）更彻底且语义一致。
  for (const candidate of sameParams) {
    hooks.warn(
      `Task "${task.name}" is ${candidate.status.toUpperCase()} (blockStrategy=COVER_EARLY), cancelling running execution ${candidate.id}`,
    );
    // R4-P1: the previous blind save() could overwrite a SUCCESS that
    // a concurrent callback had already committed (and double-release
    // the executor slot, oversubscribing capacity).
    // A1: 走统一入口——开放态门槛、RETURNING winner 判定、以及「驱动
    // 命中但未返回行」的快照兜底，三件事都在 transitionToTerminal 里。
    const { rows: coveredRows } = await transitionToTerminal(execRepo, {
      ids: [candidate.id],
      patch: {
        status: ExecutionStatus.CANCELLED,
        errorMessage: "Task was covered by new trigger",
        endTime: new Date(),
      },
      addressSnapshot: {
        [candidate.id]: candidate.executorAddress ?? null,
      },
    });
    if (coveredRows.length === 0) {
      hooks.warn(
        `COVER_EARLY: execution ${candidate.id} already reached a terminal state (concurrent callback/kill), not covered`,
      );
      continue;
    }
    for (const row of coveredRows) {
      // 槽位冲销保持按终态门返回的地址，不依赖 kill 判定。
      if (row.executorAddress) {
        await hooks.releaseSlot?.(row.executorAddress);
        // A4（第三轮审计·高）：此前只翻转 DB 终态、不杀进程——RUNNING 的
        // 被覆盖执行原进程会继续跑完再回调，回调被终态门拒收，白烧整机算力
        // 且与「被覆盖即终止」的 runbook.cancelled 文案相悖。此处补 best-effort
        // kill 下发（push 执行器直连 /kill-execution，pull 执行器走命令队列）。
        // 顺序刻意后置：先落 CANCELLED 终态再通知执行器——若进程先死并回调
        // KILLED，本处的覆盖跃迁会因终态门命中 0 行而误判「未覆盖」。
        // 下发失败仅 warn，绝不阻塞 CANCELLED 终态与新触发的执行。
        // 初读 WAITING 可能已被唤醒并派发。占坑只写地址，也可能保留历史 ID；
        // 只有 winner 带有新 ID，才把完整归属视为本轮派发证据。
        const wasRunning = candidate.status === ExecutionStatus.RUNNING;
        const newlyAssigned =
          Boolean(row.executorId) && row.executorId !== candidate.executorId;
        if (
          wasRunning &&
          row.executorId &&
          row.executorId === candidate.executorId &&
          row.executorAddress !== candidate.executorAddress
        ) {
          // 地址已变、ID 未变可能是新占坑与旧归属的混合；两条路都不应猜测。
          hooks.warn(
            `COVER_EARLY: kill skipped for covered execution ${row.id} because executor address changed but executor ID did not`,
          );
        } else if (wasRunning || newlyAssigned) {
          // raw 明确的 null 保持按地址寻路；只有无 raw 的同地址快照才沿用旧 ID。
          const executorId =
            row.executorId === undefined &&
            row.executorAddress === candidate.executorAddress
              ? (candidate.executorId ?? null)
              : (row.executorId ?? null);
          try {
            await hooks.notifyKill?.(row.id, row.executorAddress, executorId);
            hooks.warn(
              `COVER_EARLY: kill notified to executor ${row.executorAddress} for covered execution ${row.id}`,
            );
          } catch (err: unknown) {
            hooks.warn(
              `COVER_EARLY: kill notification failed for covered execution ${row.id} ` +
                `(executor ${row.executorAddress}): ${
                  err instanceof Error ? err.message : String(err)
                } — CANCELLED terminal state is unaffected`,
            );
          }
        }
      }
      hooks.warn(`COVER_EARLY: execution ${row.id} cancelled by new trigger`);
    }
  }
  return "proceed";
}

/**
 * 执行器槽位回退（被覆盖 RUNNING 执行在 executors.runningTaskCount 上的
 * 计数冲销）。调度器与手动触发路径共用——GREATEST 下限保护防负数。
 *
 * ## ADR-017 阶段 3：`address` 不再是唯一键（本函数的正确性前提变了）
 *
 * 阶段 3 把 `uq_executors_address` 收窄为 **partial（仅 push 行）**，pull 模式
 * 允许**同地址多行并存**（不同内网同网段同 IP，ADR-017 §5）。此前
 * `WHERE address = :addr` 恒命中至多一行；现在它可能命中多行，一次冲销会把
 * **别人的** `runningTaskCount` 也减 1 —— 盲减无 occurrence 标记，被误减的行
 * 靠心跳上报才能自愈，期间计数虚低会让 `selectLeastLoaded` 超发。
 *
 * 修复姿态：**地址命中多行时不冲销任何一行**。实现是**一条原子语句**——
 * `UPDATE executors SET runningTaskCount = GREATEST(runningTaskCount - 1, 0)
 *  WHERE id = (SELECT id FROM executors WHERE address = :addr)`。
 *
 * 为什么用子查询而不是「先 SELECT 再 UPDATE」两步：地址唯一性判定与冲销必须
 * 在同一条语句里求值，才既无 TOCTOU 窗口（两步之间执行器可能刚好注册/换址，
 * 判定结果就过期了），也不给热路径新增一次往返与一个可抛错的调用点——
 * 本函数在回调主链上（每次回调都走），多一个能抛错的 DB 往返就等于多一个
 * 「冲销失败会不会把回调带崩」的风险面。
 *
 * 子查询返回多行时 PG 会报 `more than one row returned by a subquery`——
 * 这正是我们**希望**的失败：多行并存 = 地址无法指代身份，宁可让这一条 UPDATE
 * 失败（被调用方的 try/catch 吞掉、计数留待心跳自愈），也不能盲减别人的计数。
 * 子查询返回 0 行 → `id = NULL` 不命中任何行，受影响 0 行，静默 no-op
 * （与「执行器已被删除」的既有语义一致）。
 *
 * 理由——
 * - 冲销是「释放自己占的那个坑」，只有当地址能唯一指代该执行器时语义才成立；
 * - 多行并存恰恰说明地址无法指代身份（可用行身份见 ADR-017 §2/§3 的
 *   `executors.id` / `deviceFingerprint`）；
 * - 少减一次的后果（计数虚高、该执行器被保守少派）远轻于多减一次
 *   （**别人的**计数虚低、被超发打爆）。失败方向选保守侧。
 *
 * 单行命中（含全部 push 部署与单机 pull 部署——即引入本改动前的全部现实形态）
 * 行为与引入前**逐字节一致**（同一行、同样减 1、同样 GREATEST 下限）。
 *
 * 调用方若已持有 `executorId`，应改用 {@link releaseExecutorSlotById}——
 * 那是阶段 3 下的**无歧义**路径，不经子查询。
 */
export async function releaseExecutorSlotByAddress(
  dataSource: DataSource | EntityManager,
  address?: string | null,
): Promise<void> {
  if (!address) return;
  // 单条原子语句：地址唯一性判定（子查询）与冲销（UPDATE）在同一语句内求值。
  // 子查询多行 → PG 报错（刻意：不盲减别人的计数）；0 行 → no-op。
  await dataSource
    .createQueryBuilder()
    .update("executors")
    .set({ runningTaskCount: () => 'GREATEST("runningTaskCount" - 1, 0)' })
    .where(`"id" = (SELECT "id" FROM "executors" WHERE "address" = :addr)`, {
      addr: address,
    })
    .execute();
}

/**
 * 同上，但按 `executors.id` 冲销——ADR-017 阶段 3 下的**无歧义**路径。
 * 调用方持有执行器 id 时应优先用它。
 */
/**
 * R124（ADR-038 步骤 3）：释放**广播占坑**——与 `releaseExecutorSlotByAddress` 分开，
 * 因为它减的是**另一列**。
 *
 * 为什么必须分开（ADR-038 §1.2）：广播扇出对每个接单执行器 +1（`executor.service`），
 * 但只有一行执行记录（`executorAddress` 只能落一个地址）⇒ 广播占坑对「行数」不可见。
 * 若它也记在 `runningTaskCount` 上，ADR-037 的心跳下限（按非终态行数取大）会把它抹掉；
 * 而广播的既有设计又依赖心跳覆写来纠正少计 ⇒ 两条规则互相抵消。⇒ 搬进独立列。
 *
 * 调用点：`execution-callback.collaborator.ts` 的**两处**按 `cb.executorAddress` 的释放
 * （重复回调分支 + winner 分支）—— N 个被接受执行器各回调一次，恰好 −N。
 */
export async function releaseBroadcastSlotByAddress(
  dataSource: DataSource,
  address: string | null | undefined,
): Promise<void> {
  if (!address) return;
  await dataSource
    .createQueryBuilder()
    .update(Executor)
    .set({
      broadcastReservedCount: () =>
        'GREATEST(COALESCE("broadcastReservedCount", 0) - 1, 0)',
    })
    .where("address = :address", { address })
    .execute();
}

export async function releaseExecutorSlotById(
  dataSource: DataSource | EntityManager,
  executorId?: string | null,
): Promise<void> {
  if (!executorId) return;
  await dataSource
    .createQueryBuilder()
    .update("executors")
    .set({ runningTaskCount: () => 'GREATEST("runningTaskCount" - 1, 0)' })
    .where("id = :id", { id: executorId })
    .execute();
}

/**
 * R283-C：**活跃 worker 租约**判据（agent-jobs 队列侧）。
 *
 * ## 为什么需要它
 *
 * R282-B 真栈实测：admin-api 重启后，BullMQ 在 ~30.8s 把 stalled job 回收重跑；
 * 但 `AgentRuntimeService.run()` 见 `session.status === "running"` 直接让位
 * （双跑防护），会话要等 `STALE_RUNNING_TIMEOUT_MS = 30min` 的清扫才转 failed。
 * 期间 `POST /agent/sessions/:id/resume` 一律 409 `AGENT_SESSION_ALREADY_RUNNING`。
 *
 * 要让收敛**有界**，必须先能回答一个队列侧的事实问题：
 * **这个会话现在是否还有一个可能被 worker 消费的 job？**
 *   · 有（active / waiting / delayed）⇒ 执行权仍归队列，外部不得接管；
 *   · 没有 ⇒ 持有者已经死亡/让位，会话可被 CAS 接管或收敛。
 *
 * ## 为什么单独一个 service（不挂在 `AgentSessionService` 上）
 *
 * `agent-session.service.ts` 在 `check:size-caps` 的基线**顶格**（1297/1297），
 * 且它刻意**不依赖队列**（纯数据层；见 agent.module.ts 的 provider 注释）。
 * 本文件只做一件只读的事：问 BullMQ，不写任何状态。
 *
 * ## 判据覆盖两种 job 形态（缺一即漏判）
 *
 * ① **初始 job**：`POST /agent/sessions` 入队时 `jobId = session.id`
 *    （见 agent.controller.ts create），所以 `queue.getJob(sessionId)` 能直接命中；
 * ② **resume / auto-resume job**：`manualResumeJobOptions` 刻意**不指定 jobId**
 *    （旧 retained job 不能挡新工作），job 的 id 是 BullMQ 生成的；
 *    只能扫 `data.sessionId`。agent 队列并发固定 2，在途 job 量级很小，
 *    扫 `active|waiting|delayed` 前 1000 条（与 `sweepStaleRunning` 的
 *    `take: 1000` 同口径）；**扫到上限即视为截断并按 fail-safe 处理**。
 *
 * ## fail-safe 方向：读不到 ⇒ 当成「有 live job」
 *
 * 误判「有」只让收敛晚一拍（下一轮 cron / 下次点击），误判「没有」会在真
 * worker 仍在跑时放行第二次 `resume` ⇒ 双 LLM 调用 + 工具副作用双份。
 * 方向必须偏向保守。
 */
import { Injectable, Logger } from "@nestjs/common";
import { InjectQueue } from "@nestjs/bullmq";
import type { Queue } from "bullmq";

import { AGENT_QUEUE_NAME, type AgentJobData } from "./agent.processor";

/**
 * 可能被 worker 消费的 job 状态闭集。
 *
 * `waiting-children` / `prioritized` 当前 agent 队列不使用（没有 FlowProducer、
 * 没有 priority 选项），刻意不纳入：判据只需要覆盖本队列真实存在的形态。
 */
export const LIVE_AGENT_JOB_STATES: ("active" | "waiting" | "delayed")[] = [
  "active",
  "waiting",
  "delayed",
];

/** 扫描上限：与 sweepStaleRunning 的 take:1000 同口径（扫描类操作必须有界）。 */
export const LIVE_JOB_SCAN_LIMIT = 1000;

@Injectable()
export class AgentJobLeaseService {
  private readonly logger = new Logger(AgentJobLeaseService.name);

  constructor(
    @InjectQueue(AGENT_QUEUE_NAME)
    private readonly queue: Queue<AgentJobData>,
  ) {}

  /**
   * 该会话是否还有**活跃 worker 租约**（active / waiting / delayed job）。
   *
   * 读失败一律返回 `true`（fail-safe：宁可少接管，不可双跑）。
   */
  async hasLiveJob(sessionId: string): Promise<boolean> {
    try {
      // ① 初始 job：jobId = session.id（create 时写死）。先做这次 O(1) 读，
      //    绝大多数 running 会话能在这里直接命中，省掉全量扫描。
      const initial = await this.queue.getJob(sessionId);
      if (initial) {
        const state = await initial.getState();
        if ((LIVE_AGENT_JOB_STATES as readonly string[]).includes(state)) {
          return true;
        }
        // completed / failed 的旧 job 不能代表「没有其它活 job」——resume 与
        // auto-resume job 的 id 不是 sessionId，必须继续扫 data.sessionId。
      }

      // ② resume / auto-resume job：只能按 data.sessionId 扫。
      const jobs = await this.queue.getJobs(
        LIVE_AGENT_JOB_STATES,
        0,
        LIVE_JOB_SCAN_LIMIT,
        false,
      );
      // ⚠️ `getJobs(0, LIMIT, asc=false)` 只给每类最新的有限窗口；达到上限
      // 说明扫描被截断，目标会话的 resume job 可能更老、落在窗口之外。
      // 按文件头 fail-safe 方向：**读不全 ⇒ 当成有 live job**，
      // 误判「有」只晚一拍，误判「没有」会双跑/误杀在跑会话。
      if (jobs.length >= LIVE_JOB_SCAN_LIMIT) return true;
      return jobs.some((job) => job?.data?.sessionId === sessionId);
    } catch (err: unknown) {
      this.logger.warn(
        `Agent job lease probe failed for session=${sessionId} — ` +
          `assuming live (fail-safe): ${
            err instanceof Error ? err.message : String(err)
          }`,
      );
      return true;
    }
  }
}

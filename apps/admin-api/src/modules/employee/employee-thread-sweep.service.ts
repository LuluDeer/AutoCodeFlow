import { Injectable, Logger, Optional } from "@nestjs/common";
import { Cron } from "@nestjs/schedule";

import { LeaderGateService } from "../../common/leader-gate/leader-gate.service";
import { guardedCron } from "../../common/utils/cron-guard.util";
import { recordRuntime } from "../metrics/runtime-metrics-entry";
import { EmployeeThreadService } from "./employee-thread.service";

/**
 * R287-C · Phase 1 3b-3：**线程关闭 sweep**（`agent_thread` 与 `agent_sessions` 收敛）。
 *
 * ## 为什么需要（不改 agent runtime 的最小方案）
 *
 * `EmployeeRunService.execute` 在建会话后立刻落一行 `agent_thread`（status=active）
 * 作为会话锚点，S（会话级授予）从这一行读。但**会话何时结束由 agent runtime 决定**，
 * 而 `AgentSessionService.finish()` 只写会话行——它不认识 `agent_thread`（agent 域
 * 单向依赖，不能反向 import employee 域，否则 DI 成环）。于是「会话已终态、线程
 * 仍 active」是必然存在的中间态：求值侧会继续认为该会话有 S，而实际上会话已经
 * 结束。
 *
 * 三条可选路径：
 *   ① 让 `AgentSessionService.finish()` 直接写 thread —— 需要 agent → employee 的
 *      反向依赖（或一个跨域端口），改动面最大且侵入会话收敛主链；
 *   ② 在 `EmployeeRunService` 里等会话结束 —— 那里是**入队前**，拿不到终态；
 *   ③ **leader cron 周期扫描**（本文件）：把「thread active 且关联 session 已终态」
 *      的行条件写 closed。不碰 runtime、不引入跨域依赖、多副本由 leader 门禁收敛。
 * 选 ③（任务书要求的最小方案）。
 *
 * ## 为什么是 10 分钟
 *
 * 求值侧对「已关闭线程」的处理是 S=[]（fail-closed）；最坏情况下一个已结束的
 * `employee_run` 会话的线程在下一个扫描周期前仍被当作 active，但**它已经不会再
 * 发起任何求值**（会话终态后不会再有工具调用）。10 分钟相对会话生命周期
 * （分钟级到小时级）足够，也不给 PG 增加额外压力。
 *
 * ## 纪律（与 node-heartbeat-sweep / employee-trigger 同款）
 *
 * ① **仅 Leader 执行**：`LeaderGateService.isLeader`（ARCH-31 §5），非 leader 直接
 *    返回且**不产生任何 DB 查询**（门禁在前）；
 * ② **cron 体必须经 `guardedCron` 包裹**：`@nestjs/schedule` 不 await 回调，逃出的
 *    rejection 会走 `unhandledRejection` → `gracefulFatalShutdown`（整实例退出）；
 * ③ **单条条件 UPDATE**（判据在同一条语句里求值，见 `closeStaleThreads`）。
 */
@Injectable()
export class EmployeeThreadSweepService {
  private readonly logger = new Logger(EmployeeThreadSweepService.name);

  constructor(
    private readonly threadService: EmployeeThreadService,
    // ARCH-31 §5：多实例 cron 维护仅 Leader 执行（@Optional：stand-alone 装配 /
    // 既有单测里 gate 缺席 → null → 门禁不生效，先例同 NodeHeartbeatSweepService）。
    @Optional()
    private readonly leaderGate: LeaderGateService | null = null,
  ) {}

  /** 每 10 分钟一次：门禁在前，异常闸在后。 */
  @Cron("*/10 * * * *")
  async handleCloseStaleThreads(): Promise<void> {
    if (this.leaderGate && !this.leaderGate.isLeader) {
      // R288: leader gate 在前——非 leader 跳过时也记一次 outcome，且不查库。
      recordRuntime("autoflow_employee_thread_sweep_total", {
        outcome: "leader_skipped",
      });
      this.logger.debug("employee thread sweep skipped: not the cron leader");
      return;
    }
    // R288: guardedCron 吞掉异常（不吞掉原有 warn），但计数如实记本 tick 结局。
    const result = await guardedCron(
      "employee.closeStaleThreads",
      this.logger,
      () => this.closeStaleThreads(),
    );
    const outcome =
      result === undefined ? "error" : result > 0 ? "closed" : "no_candidate";
    recordRuntime("autoflow_employee_thread_sweep_total", { outcome });
  }

  /**
   * 扫描并关闭「关联会话已终态」的 active 线程。
   *
   * @param now 可注入时钟（e2e 断言用）。
   * @returns 实际关闭的行数。
   */
  async closeStaleThreads(now: Date = new Date()): Promise<number> {
    const affected = await this.threadService.closeStaleThreads(now);
    if (affected > 0) {
      this.logger.warn(
        `Employee thread sweep: ${affected} agent_thread(s) active → closed ` +
          `(linked agent_session reached a terminal status)`,
      );
    } else {
      this.logger.debug("Employee thread sweep: no stale active thread");
    }
    return affected;
  }
}

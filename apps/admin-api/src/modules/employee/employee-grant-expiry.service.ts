import { Injectable, Logger, Optional } from "@nestjs/common";
import { Cron } from "@nestjs/schedule";

import { LeaderGateService } from "../../common/leader-gate/leader-gate.service";
import { guardedCron } from "../../common/utils/cron-guard.util";
import { EmployeeGrantService } from "./employee-grant.service";

/**
 * R344 · 员工授权生命周期 v1：**到期清扫 cron**。
 *
 * ## 为什么需要
 *
 * `employee_grant.expiry_at` 自 v1 就允许写入，但没有任何人把到期行从 `active`
 * 迁走：用户侧读面在内存里 fail-closed（403），管理端仍显示「生效中」，且过期行
 * 一直占着部分唯一索引 `uq_employee_grant_active`，同一用户无法重新授权。写路径
 * （create / batchCreate / batchRevoke）已做事务内懒失效；本 cron 是兜底——把
 * 「已到期但没人再写」的存量行按 5 分钟节拍收敛到 `expired`。
 *
 * ## 纪律（与 employee-thread-sweep 同款）
 *
 * ① **仅 Leader 执行**：`LeaderGateService.isLeader`（ARCH-31 §5），非 leader 直接
 *    返回且**不产生任何 DB 查询**（门禁在前）；
 * ② **cron 体必须经 `guardedCron` 包裹**：`@nestjs/schedule` 不 await 回调，逃出的
 *    rejection 会走 `unhandledRejection` → 整实例优雅退出；
 * ③ 不新增运行指标（契约 A-3 明确避免 metric 文档面扩散）；
 * ④ 审计由 `EmployeeGrantService.expireOverdue` 在 UPDATE 后逐行 best-effort 写
 *    `employee.grant.expire`（trigger='sweep'），本服务不重复写。
 */
@Injectable()
export class EmployeeGrantExpiryService {
  private readonly logger = new Logger(EmployeeGrantExpiryService.name);

  constructor(
    private readonly grantService: EmployeeGrantService,
    // ARCH-31 §5：多实例 cron 维护仅 Leader 执行（@Optional：stand-alone 装配 /
    // 既有单测里 gate 缺席 → null → 门禁不生效，先例同 EmployeeThreadSweepService）。
    @Optional()
    private readonly leaderGate: LeaderGateService | null = null,
  ) {}

  /** 每 5 分钟一次：门禁在前，异常闸在后。 */
  @Cron("*/5 * * * *")
  async handleExpireOverdueGrants(): Promise<void> {
    if (this.leaderGate && !this.leaderGate.isLeader) {
      this.logger.debug(
        "employee grant expiry sweep skipped: not the cron leader",
      );
      return;
    }
    await guardedCron("employee.expireOverdueGrants", this.logger, () =>
      this.expireOverdueGrants(),
    );
  }

  /**
   * 扫描并失效所有已到期 active 授权。
   *
   * @param now 可注入时钟（e2e/单测断言用）。
   * @returns 实际失效的行数。
   */
  async expireOverdueGrants(now: Date = new Date()): Promise<number> {
    const expired = await this.grantService.expireOverdue(now);
    if (expired.length > 0) {
      this.logger.warn(
        `Employee grant sweep: ${expired.length} active grant(s) → expired`,
      );
    } else {
      this.logger.debug("Employee grant sweep: no overdue active grant");
    }
    return expired.length;
  }
}

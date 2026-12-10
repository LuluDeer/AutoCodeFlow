import { Injectable, Logger, OnModuleInit } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";

import { setRuntimeGauge } from "../metrics/runtime-metrics-entry";
import { resolveTaskLogReadMode } from "./task-log-read-scope.util";

/**
 * E-02（D-34）：`TASK_LOG_READ_SCOPE=compat` 的 SUNSET 到期**启动检查**。
 *
 * ## 为什么需要它（「compat 永久化」是这次拍板明确要防的事）
 *
 * `TASK_LOG_READ_SCOPE` 默认 `compat`（D-33：行为变更需灰度）。灰度开关如果
 * 没有任何到期机制，最常见的结局是「三年后还在 compat」——第 279 轮真栈验收
 * 发现的越权读面就一直开着。D-34 因此要求：
 *   ① compat 档必须有跨主体读取埋点（见 runtime-metrics 的
 *      `autoflow_task_log_cross_subject_read_total`）；
 *   ② 必须有 `TASK_LOG_READ_SCOPE_SUNSET` 截止配置，到期后**明确告警**。
 *
 * ## 为什么「只告警、不阻断启动」
 *
 * SUNSET 是治理提醒，不是功能开关。若到期即拒绝启动，一次配置疏忽就会让整台
 * 控制面不可用（比读面宽松严重得多），且回滚只能靠改环境变量重启——把「提醒
 * 切 owner」变成「生产事故」。故：`logger.error` 一条明确文案（含切换动作）+
 * gauge `autoflow_task_log_read_scope_sunset_expired=1`（可在看板/告警里查），
 * 进程照常启动。每个进程只打一次（`onModuleInit` 仅执行一次，非轮询）。
 *
 * ## 为什么 0 值也要显式 `setRuntimeGauge`
 *
 * 渲染侧对 gauge 的缺省是 0，但显式写入让「启动时确实检查过」这件事在代码与
 * 指标面上都成立；单测也据此断言「未到期 ⇒ 0」而不是「没写过」。
 */
@Injectable()
export class TaskLogReadScopeService implements OnModuleInit {
  private readonly logger = new Logger(TaskLogReadScopeService.name);

  constructor(private readonly configService: ConfigService) {}

  onModuleInit(): void {
    const mode = resolveTaskLogReadMode(this.read<unknown>("taskScope.read"));
    const sunset = this.read<string>("taskScope.readSunset");
    const sunsetAt = typeof sunset === "string" ? Date.parse(sunset) : NaN;
    const hasSunset = Number.isFinite(sunsetAt);
    const expired = mode === "compat" && hasSunset && Date.now() > sunsetAt;

    setRuntimeGauge(
      "autoflow_task_log_read_scope_sunset_expired",
      expired ? 1 : 0,
    );

    if (expired) {
      this.logger.error(
        `[task-log-read-scope] TASK_LOG_READ_SCOPE=compat 已过期（SUNSET=${sunset}，当前 ${new Date().toISOString()}）——` +
          "旧开放读面仍在生效：非 ADMIN 且非任务属主/项目 editor 的读取会被放行（仅计数 + warn）。" +
          "需切换 TASK_LOG_READ_SCOPE=owner 并通知依赖跨主体读日志的调用方。本告警只提示一次，不阻断启动。",
      );
      return;
    }
    if (mode === "compat" && hasSunset) {
      this.logger.log(
        `[task-log-read-scope] TASK_LOG_READ_SCOPE=compat（默认档），SUNSET=${sunset} 未到期——到期后请切换 owner`,
      );
    }
  }

  /** 配置读取失败按「未配置」处理（启动检查绝不因读配置而崩）。 */
  private read<T>(key: string): T | undefined {
    try {
      return this.configService?.get<T>(key);
    } catch {
      return undefined;
    }
  }
}

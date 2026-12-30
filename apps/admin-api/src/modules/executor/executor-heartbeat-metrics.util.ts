import type { ExecutorHeartbeatBody } from "./executor-heartbeat-body.types";

/** 心跳指标白名单（F-2：只转发允许的字段，防执行器覆盖服务端自有列）。 */
export function pickHeartbeatMetrics(body: ExecutorHeartbeatBody) {
  return {
    cpuUsage: body.cpuUsage,
    memUsage: body.memUsage,
    diskUsage: body.diskUsage,
    networkLatency: body.networkLatency,
    runningTaskCount: body.runningTaskCount,
    totalTaskCount: body.totalTaskCount,
    failedTaskCount: body.failedTaskCount,
    restartedAt: body.restartedAt,
    startupId: body.startupId,
    // CONSISTENCY-02: 转发活性上报，字段级校验与裁剪在 service 侧完成。
    runningExecutionIds: body.runningExecutionIds,
    // E-01-RPT: 转发 pull 预留槽位数（F-2 显式白名单，漏转发 = 上报被静默
    // 丢弃，UI 会一直显示「1/10 + 不一致」）。范围校验在 service 侧。
    reservedSlots: body.reservedSlots,
    deadLetterCount: body.deadLetterCount,
    // E9: 转发容量热更新值，正整数 1..10000 校验在 service 侧完成。
    maxConcurrentTasks: body.maxConcurrentTasks,
    // python_task_multiversion（WS2）：转发解释器清单（F-2 显式白名单，
    // 漏转发 = 上报被静默丢弃）。
    interpreters: body.interpreters,
    // ARCH-36（ADR-017 阶段 2）：转发设备指纹（心跳是主要重复观测点——
    // 两台机器并存时各自 30s 一次的心跳都会走到 service 的观测器）。
    deviceFingerprint: body.deviceFingerprint,
    // R3-A（§4.3）：转发设备级应用版本事实与已安装包清单（F-7 显式白名单，
    // 漏转发 = 上报被静默丢弃，中台事实源从此缺数据）。落库语义/结构校验
    // 在 service 侧（applyReportedAppVersions / deployed-apps.util.ts）。
    deployedApps: body.deployedApps,
    installedPackages: body.installedPackages,
    // 方案 b（协议 v8）：转发 /token 409 冲突自报（F-7 显式白名单，漏转发
    // = 执行器侧的自报永远到不了 service 的活性判据，死锁修复失效）。
    // 布尔语义（=== true 才采信）在 service 侧判定。
    registrationConflict: body.registrationConflict,
    // S4-C4（协议 v9）：转发任务沙箱姿态（F-2 显式白名单，漏转发 = 执行器
    // 上报的姿态永远到不了 service 的采纳段，本项的意义（控制面可见）就
    // 整个落空）。三态与非法值判决在 service 侧：合法（含 ''）→ 覆盖，
    // 非法 → warn + 按未上报处理（DB 旧值不动）。
    taskSandbox: body.taskSandbox,
    logRetentionDays: body.logRetentionDays,
    oldestLogAt: body.oldestLogAt,
  };
}

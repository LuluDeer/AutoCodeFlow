/**
 * 执行器写面白名单列（自 executor.service.ts 抽出）。
 */
export const HEARTBEAT_OWNED_COLUMNS = [
  "address",
  "status",
  "offlineReason",
  "consecutiveHeartbeatMisses",
  "lastHeartbeat",
  "executorStartedAt",
  "executorStartupId",
  "runningTaskCount",
  "reservedSlots",
  "runningExecutionIds",
  "cpuUsage",
  "memUsage",
  "diskUsage",
  "networkLatency",
  "totalTaskCount",
  "failedTaskCount",
  "maxConcurrentTasks",
  "deadLetterCount",
  "interpreters",
  "deviceFingerprint",
  // R3-A（§4.3/P10）：已安装执行器包清单（三态采纳同 interpreters；deployedApps
  // 落的是独立表 executor_app_versions，不走 executors 列白名单——见
  // applyReportedAppVersions）。
  "installedPackages",
  // S4-C4（协议 v9）：任务沙箱姿态（"bwrap" / "" / null 三态，纯观测列）。
  // 采纳点在下方 taskSandbox 三态采纳段（非数值指标，不进 metricsWhitelist）；
  // 登记在这里才能进最终 patch —— 漏登记 = 上报落不了库，本项直接失效。
  "taskSandbox",
  "logRetentionDays",
  "oldestLogAt",
] as const;

/** 心跳白名单列名(见 HEARTBEAT_OWNED_COLUMNS 的逐列依据)。 */
export type HeartbeatOwnedColumn = (typeof HEARTBEAT_OWNED_COLUMNS)[number];

export const REGISTER_OWNED_COLUMNS = [
  "address",
  "status",
  "offlineReason",
  "lastHeartbeat",
  "type",
  "appName",
  "executorVersion",
  "capabilities",
  "maxConcurrentTasks",
  "groupName",
  "tags",
  "description",
  "dispatchMode",
  "protocolVersion",
  "deviceFingerprint",
  "interpreters",
  "runningTaskCount",
  "broadcastReservedCount",
  "executorStartedAt",
  "executorStartupId",
  // R3-A（§4.3/P10）：已安装执行器包清单（注册面同心跳三态采纳）。
  "installedPackages",
] as const;

/** register 白名单列名(见 REGISTER_OWNED_COLUMNS 的逐列依据)。 */
export type RegisterOwnedColumn = (typeof REGISTER_OWNED_COLUMNS)[number];

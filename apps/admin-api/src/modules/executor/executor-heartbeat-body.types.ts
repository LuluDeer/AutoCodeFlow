import type { ExecutorInterpreter } from "./interpreter-match.util";
import type {
  DeployedAppReport,
  InstalledPackageReport,
} from "./deployed-apps.util";

/** 心跳上报体内联类型（自 executor.controller.ts 抽出）。 */
export interface ExecutorHeartbeatBody {
  address: string;
  cpuUsage?: number;
  memUsage?: number;
  diskUsage?: number;
  networkLatency?: number;
  runningTaskCount?: number;
  totalTaskCount?: number;
  failedTaskCount?: number;
  restartedAt?: string | null;
  startupId?: string | null;
  // CONSISTENCY-02: executor-node 活性上报（可选，旧版执行器缺省即不传）。
  runningExecutionIds?: string[];
  // E-01-RPT（生产实证：RPA5「当前运行任务 1/10、活性上报 0 条」）：
  // pull 长轮询「已预留但尚未认领」的槽位数（可选，旧版执行器缺省即不传）。
  // 只用于展示/告警换算（实际运行 = runningTaskCount − reservedSlots），
  // **不参与派发闸门**。
  reservedSlots?: number;
  deadLetterCount?: number;
  // E9: 执行器热更新容量后随心跳上报（可选；范围校验在 service 侧，
  // 非法/缺失不改 DB 值）。
  maxConcurrentTasks?: number;
  // EXE-VER-1: 执行器版本随心跳上报（可选；不落库，仅用于
  // EXECUTOR_MIN_VERSION 门禁开启时在响应中回显合规态）。
  version?: string;
  // python_task_multiversion（WS2 · CONTRACT §2.3）：解释器缓存池清单
  // （可选；缺省即保留 DB 旧值，结构校验在 service 侧）。
  interpreters?: ExecutorInterpreter[];
  // ARCH-36（ADR-017 阶段 2）：稳定设备指纹（可选；缺省/非法即保留 DB
  // 旧值，规范化在 service 侧）。
  deviceFingerprint?: string | null;
  // R3-A（部署模型评审 §4.3）：设备级应用版本事实（可选；缺省 → 中台
  // 完全不动 executor_app_versions 既有行——旧执行器零影响）。
  deployedApps?: DeployedAppReport[];
  // R3-A（§4.3/P10）：已安装执行器包清单（可选；三态语义同 interpreters）。
  installedPackages?: InstalledPackageReport[];
  // 方案 b（协议 v8，接管自愈死锁修复）：/token 409 慢性冲突自报（可选；
  // 缺席 = 未上报，node 恒发含 false）。中台消费判据在 service 侧：
  // true 且心跳指纹与行已存真实指纹错位 → 活性四列不登记。
  registrationConflict?: boolean;
  // S4-C4（协议 v9，沙箱姿态在控制面可见）：任务沙箱姿态（可选；
  // 缺席 = 旧执行器未上报，两侧执行器都**恒发**该键）。取值域只有
  // '' 与 'bwrap'；非法值在 service 侧 warn + 按未上报处理（fail-safe）。
  // 三态：缺席 = 未上报 ≠ '' = 已上报且直跑 ≠ 'bwrap' = 已上报且沙箱。
  taskSandbox?: string;
  logRetentionDays?: number | null;
  oldestLogAt?: string | null;
}

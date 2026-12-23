/**
 * R291 / ADR-047「R290：agent.policy DB 开关的架构裁决」— 同步策略快照。
 *
 * ## 为什么需要它
 * `AgentBoundaryService.check()` 与 `ToolExecutorService.currentPolicyFingerprint()`
 * 都是同步函数，此前只能走 `ConfigService.get()`（env-only），DB `system_configs`
 * 里的 `agent.policy.*` 因此**从不生效**。本服务把异步 DB 读收敛成一份**进程内
 * 不可变快照**，boundary 通过 setter 挂上后，同步读面直接取快照 —— check 与
 * 指纹天然同源（两者都只调 boundary 的 resolve*）。
 *
 * ## 首帧 fail-closed
 * 构造期快照 = 默认策略（dangerous deny / allowDangerous=false / 源闸 true）。
 * 预热（`onModuleInit` 里 fire-and-forget 的 `refresh()`）完成前，**绝无空快照
 * 放行窗口**。DB 预热失败/缺行逐键回落 env/default，与既有 readBool 口径一致。
 *
 * ## 失效汇合点
 * 只订阅 `SystemConfigService.registerInvalidationListener()`：本地写（upsert /
 * batchUpsert / remove / rollback）与远端 evict/flush 都在 `invalidateCache()`
 * 末尾同步触发该回调。`ConfigCacheSyncService.bindHandlers` 语义保持原样。
 * 另加 30s 定时自刷（unref、leader 无关、每实例自刷），给广播丢消息兜 TTL 上界。
 */
import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { SystemConfigService } from "../../config/config.service";
import {
  DEFAULT_APPROVAL_POLICY,
  type ApprovalPolicy,
} from "./agent-boundary.service";

/** 四个受治理的 DB 开关键（与 boundary 的 readBool 路径逐字一致）。 */
export const AGENT_POLICY_KEYS = {
  writeRequiresApproval: "agent.policy.writeRequiresApproval",
  dangerousRequiresApproval: "agent.policy.dangerousRequiresApproval",
  allowDangerous: "agent.policy.allowDangerous",
  executableSourceGate: "agent.policy.executableSourceGate",
} as const;

/** 广播丢失时的有界兜底刷新周期（毫秒）。每实例自刷，不依赖 leader。 */
export const AGENT_POLICY_SNAPSHOT_REFRESH_MS = 30_000;

/** 不可变策略快照。`source="db"` 表示四个开关全部来自 DB；任一缺行/异常即 "env"。 */
export interface AgentPolicySnapshot {
  readonly policy: ApprovalPolicy;
  readonly executableSourceGate: boolean;
  readonly source: "db" | "env";
  readonly refreshedAt: Date;
}

/** boundary 可挂的读面：优先挂服务实例（读时解引用 ⇒ 原子替换立即可见）。 */
export interface AgentPolicySnapshotView {
  getPolicy(): ApprovalPolicy;
  getExecutableSourceGate(): boolean;
  getSnapshot(): AgentPolicySnapshot;
}

/** 既接受活的服务实例，也接受静态快照对象（便于纯单测装配）。 */
export type AgentPolicySnapshotSource =
  AgentPolicySnapshotView | AgentPolicySnapshot;

/**
 * DB value → boolean 的严格口径（同 `parseCronEnabled`）：只认
 * 'true'/'false'（大小写/空白容错），boolean 直通；其余返回 null ⇒ 回落 fallback。
 * 不把 'yes'/'1'/空串误判成「明确配置」，避免脏值把策略悄悄改向 fail-open。
 */
export function parsePolicyBool(raw: unknown): boolean | null {
  if (typeof raw === "boolean") return raw;
  if (typeof raw === "string") {
    const s = raw.trim().toLowerCase();
    if (s === "true") return true;
    if (s === "false") return false;
  }
  return null;
}

function freezeSnapshot(
  policy: ApprovalPolicy,
  executableSourceGate: boolean,
  source: "db" | "env",
): AgentPolicySnapshot {
  return Object.freeze({
    policy: Object.freeze({ ...policy }),
    executableSourceGate,
    source,
    refreshedAt: new Date(),
  });
}

@Injectable()
export class AgentPolicySnapshotService
  implements OnModuleInit, OnModuleDestroy, AgentPolicySnapshotView
{
  private readonly logger = new Logger(AgentPolicySnapshotService.name);

  /** 构造即 fail-closed；后续每次替换都是一次整体赋值（原子）。 */
  private snapshot: AgentPolicySnapshot = freezeSnapshot(
    { ...DEFAULT_APPROVAL_POLICY },
    true,
    "env",
  );

  private timer: ReturnType<typeof setInterval> | null = null;
  private unsubscribe: (() => void) | null = null;
  private refreshing: Promise<void> | null = null;
  /** 在途刷新期间是否又收到刷新请求（失效/定时/手动）；消费一次清零。 */
  private refreshPending = false;

  constructor(
    private readonly config: ConfigService,
    // 缺席（既有单测装配 / config 模块未导入）⇒ 纯 env/default 口径。
    @Optional()
    private readonly systemConfig: SystemConfigService | null = null,
  ) {}

  getPolicy(): ApprovalPolicy {
    return this.snapshot.policy;
  }

  getExecutableSourceGate(): boolean {
    return this.snapshot.executableSourceGate;
  }

  getSnapshot(): AgentPolicySnapshot {
    return this.snapshot;
  }

  onModuleInit(): void {
    // 先订阅再预热：预热窗口内发生的写也会在在途分支排队，收尾后补刷一次，不丢事件。
    if (this.systemConfig) {
      this.unsubscribe = this.systemConfig.registerInvalidationListener(() => {
        void this.refresh();
      });
    }
    this.timer = setInterval(() => {
      void this.refresh();
    }, AGENT_POLICY_SNAPSHOT_REFRESH_MS);
    this.timer.unref?.();
    // 刻意不 await：预热是异步的，首帧保持上面的默认 fail-closed 快照。
    void this.refresh();
  }

  onModuleDestroy(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.unsubscribe?.();
    this.unsubscribe = null;
    // 销毁后不再补刷已排队的失效；在途 load 仍按其原语义完成。
    this.refreshPending = false;
  }

  /**
   * 唯一刷新入口（预热 / 订阅 / 定时 / 测试共用）。并发调用合并成一次，
   * 避免连续广播把同一个 SELECT×4 放大。失败保留上一份好快照（最后已知安全值）。
   * 在途期间到达的刷新请求不能丢：置 pending 位，本轮收尾后只补刷一次（有界合并），
   * 且原 promise 等待补刷完成，await 调用方仍看到最终快照。
   */
  refresh(): Promise<void> {
    if (this.refreshing) {
      this.refreshPending = true;
      return this.refreshing;
    }
    const run: Promise<void> = this.load()
      .then((next) => {
        this.snapshot = next;
      })
      .catch((err: unknown) => {
        this.logger.warn(
          `agent policy snapshot refresh failed (keeping last known snapshot): ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      })
      .finally(() => {
        if (this.refreshing !== run) return;
        this.refreshing = null;
        if (this.refreshPending) {
          this.refreshPending = false;
          return this.refresh();
        }
      });
    this.refreshing = run;
    return run;
  }

  private async load(): Promise<AgentPolicySnapshot> {
    const keys = AGENT_POLICY_KEYS;
    const envPolicy: ApprovalPolicy = {
      writeRequiresApproval: this.readEnvBool(
        keys.writeRequiresApproval,
        DEFAULT_APPROVAL_POLICY.writeRequiresApproval,
      ),
      dangerousRequiresApproval: this.readEnvBool(
        keys.dangerousRequiresApproval,
        DEFAULT_APPROVAL_POLICY.dangerousRequiresApproval,
      ),
      allowDangerous: this.readEnvBool(
        keys.allowDangerous,
        DEFAULT_APPROVAL_POLICY.allowDangerous,
      ),
    };
    const envGate = this.readEnvBool(keys.executableSourceGate, true);
    if (!this.systemConfig) {
      return freezeSnapshot(envPolicy, envGate, "env");
    }

    const dbKeys = [
      keys.writeRequiresApproval,
      keys.dangerousRequiresApproval,
      keys.allowDangerous,
      keys.executableSourceGate,
    ];
    // 缺行 / DB 异常 ⇒ 该键回落 env/default（逐键，不牵连已配好的键）。
    const settled = await Promise.allSettled(
      dbKeys.map((key) => this.systemConfig!.findOne(key)),
    );

    const policy: ApprovalPolicy = { ...envPolicy };
    const names = [
      "writeRequiresApproval",
      "dangerousRequiresApproval",
      "allowDangerous",
    ] as const;
    let fromDb = 0;
    names.forEach((name, index) => {
      const result = settled[index];
      if (result.status !== "fulfilled") return;
      const parsed = parsePolicyBool(result.value?.value);
      if (parsed === null) return;
      policy[name] = parsed;
      fromDb += 1;
    });

    let executableSourceGate = envGate;
    const gateResult = settled[3];
    if (gateResult.status === "fulfilled") {
      const parsed = parsePolicyBool(gateResult.value?.value);
      if (parsed !== null) {
        executableSourceGate = parsed;
        fromDb += 1;
      }
    }

    return freezeSnapshot(
      policy,
      executableSourceGate,
      fromDb === dbKeys.length ? "db" : "env",
    );
  }

  /** 与 boundary.readBool 逐字同源：true/1 为真，false/0 为假，其余回落。 */
  private readEnvBool(key: string, fallback: boolean): boolean {
    const raw = this.config?.get<unknown>(key);
    if (raw === undefined || raw === null || raw === "") return fallback;
    if (typeof raw === "boolean") return raw;
    const s = String(raw).trim().toLowerCase();
    if (s === "true" || s === "1") return true;
    if (s === "false" || s === "0") return false;
    return fallback;
  }
}

/**
 * Wave 33 / C09 —— 能力调用闸：把「进程内能力判据」接到 agent 工具执行前。
 *
 * 缺口（R69-C09）：`InProcessCapabilityService`（inprocess-gate.service.ts:212）全仓
 * 零生产调用者，只有纯函数 `classifyCapabilityPermission` 被员工求值复用。于是模型
 * 工具面里的一次真实调用，既不过能力权限闸，也不进预算与背压。
 *
 * 本文件只做**接线件**，不新造判据、不复制策略求值：
 *  - 权限判据：`classifyCapabilityPermission`（inprocess-gate.ts:180，与 service 同一份）；
 *  - 分层配置合并：`CapabilityService.resolveFor`（与 inprocess-gate.service.ts:348-381
 *    的 managed 层投影同口径）+ `projectInProcessCapability`（同文件 :161）；
 *  - 结论映射由本文件唯一决定，且是**放行优先**的（见下）。
 *
 * 默认语义（逐条）：
 *  1. 未装配能力源（`capabilities` 缺席）⇒ allow，reason「能力闸未接线」；
 *  2. `toolName` 为空 / 非字符串 ⇒ allow（没有可映射的对象，不能因此拦调用）；
 *  3. 解析出的能力 key 为空（工具未映射）⇒ allow；
 *  4. 能力 key 未在注册表登记 ⇒ allow（没配置就没有约束）；
 *  5. 能力行 `enabled === false` ⇒ allow（停用的能力不参与治理判定）；
 *  6. 能力行未声明**合法** scope 策略（mode ∈ managed/supervised/self_service 且
 *     guidance ∈ L1/L2/L3）⇒ allow。这是最关键的一条：`classifyCapabilityPermission`
 *     对 scope 畸形是 fail-closed（deny），但「没配 scope」不是「显式拒绝」，直接采信
 *     会把既有能跑的工具全拦掉；
 *  7. 判据 allow ⇒ allow；判据 ask ⇒ allow（`denyOnAsk` 置 true 时才拦）；
 *  8. 判据 deny 且 scope 合法 ⇒ **deny**，allowed=false，reason 可读。
 * 异常：默认**向上抛**（能力源故障是部署级问题，不该在这里被静默吞掉）；需要断链
 * 自愈的调用方传 `failOpenOnError: true`，则按 allow 放行并 warn。
 *
 * 不做的事（与 `InProcessCapabilityService.invoke()` 的边界）：
 *  - 不 inc 相对预算、不占 slots/streams、不执行下游 `invoke`、不写
 *    `capability.degraded` 审计：闸在「执行前」，已用单位与降级都还不存在；
 *  - 预算与背压仍只在 `invoke()` 内；真实执行路径要接这两项时另走 `invoke`，
 *    或后续把预算判定抽成可复用的纯步骤（本切片不动）；
 *  - 不写库、不建 Nest provider、不读 process.env：依赖全部构造期注入。
 *
 * 验收级别：单测 / 内存替身（真 PG / 真 Nest DI 由主控收口）。
 */
import type { CapabilityService } from "./capability.service";
import {
  classifyCapabilityPermission,
  type CapabilityInvokeMode,
  type Decision,
  type InProcessCapability,
} from "./inprocess-gate";
import { projectInProcessCapability } from "./inprocess-gate.service";

/** 工具 → 能力 key。返回 null / 空串 = 该工具不受能力闸约束（放行）。 */
export type CapabilityKeyResolver = (
  toolName: string,
  args: unknown,
) => string | null;

/** 调用面模式解析。返回 null = 回落 `defaultMode`。 */
export type CapabilityModeResolver = (
  toolName: string,
  args: unknown,
) => CapabilityInvokeMode | null;

/** 调用面副作用标记解析（送 `projectInProcessCapability` 的 runtime 提示）。 */
export type CapabilityAccessResolver = (
  toolName: string,
  args: unknown,
) => "read" | "write" | undefined;

/** 一次闸判定的完整结论。`allowed` 是唯一拦截开关，其余只解释与留证。 */
export interface CapabilityCallDecision {
  readonly allowed: boolean;
  /** 闸的最终结论：只有 deny 才为 false。 */
  readonly verdict: "allow" | "deny";
  /**
   * `classifyCapabilityPermission` 的原值（allow/ask/deny）；`null` = 本次判定
   * 没进入判据（未接线 / 未映射 / 未登记 / 未声明 scope / 已停用）。影子模式下
   * 用它可以统计「本会被收紧」的调用，而不必去解析 reason 文本。
   */
  readonly judged: Decision | null;
  readonly reason: string;
  readonly toolName: string;
  readonly capabilityKey: string | null;
  readonly mode: CapabilityInvokeMode;
}

/** 调用点消费的唯一接口（`check` 不可能返回 undefined）。 */
export interface CapabilityCallGate {
  check(toolName: string, args?: unknown): Promise<CapabilityCallDecision>;
}

/**
 * 能力源：只需要「列全部」与「按 key 分层合并」两法，正好是
 * `CapabilityService` 的既有读面（`Pick` 而不是新接口，避免第二份真值）。
 */
export type CapabilityCallGateSource = Pick<
  CapabilityService,
  "findAll" | "resolveFor"
>;

export interface CapabilityCallGateOptions {
  /** 自定义工具 → 能力 key 解析；优先级高于 `capabilityKeysByTool`。 */
  readonly resolveCapabilityKey?: CapabilityKeyResolver | null;
  /** 显式映射表（工具名 → 能力 key）。 */
  readonly capabilityKeysByTool?: Readonly<Record<string, string>> | null;
  readonly modeOf?: CapabilityModeResolver | null;
  readonly accessOf?: CapabilityAccessResolver | null;
  /** 缺省 `write`：与员工求值既有口径（`classifyCapabilityPermission(row, "write")`）一致。 */
  readonly defaultMode?: CapabilityInvokeMode;
  /** `ask` 是否也拦。缺省 false —— 只有**显式 deny** 才拦。 */
  readonly denyOnAsk?: boolean;
  /** 能力源异常时是否 fail-open。缺省 false（异常向上抛）。 */
  readonly failOpenOnError?: boolean;
  /** 观测钩子（审计/指标）；钩子自身抛错只 warn，不改变判定。 */
  readonly onDecision?: (decision: CapabilityCallDecision) => void;
  /** 观测口径 warn（缺省 console.warn）。 */
  readonly warn?: (message: string) => void;
}

export interface CapabilityCallGateDeps {
  readonly capabilities?: CapabilityCallGateSource | null;
  readonly options?: CapabilityCallGateOptions;
}

/** 与 inprocess-gate.ts:57-62 同口径（那边是模块私有常量，本文件只用于「是否已配置」判定）。 */
const KNOWN_SCOPE_MODES: ReadonlySet<string> = new Set([
  "managed",
  "supervised",
  "self_service",
]);
const KNOWN_GUIDANCE_LEVELS: ReadonlySet<string> = new Set(["L1", "L2", "L3"]);

/** resolve 的 managed 层名（scope-engine 的 MANAGED_LAYER 同字面量）。 */
const MANAGED_LAYER = "managed";

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function trimmed(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * 能力行是否**声明了可解释的 scope 策略**。
 *
 * 这是「显式 deny 才拦」的前置条件：没配 scope / 配错枚举都不进 deny 分支，
 * 否则 classify 的 fail-closed 会把既有可执行的工具面一刀切（R69-C09 明确要求
 * 「没有配置 ⇒ allow，不改变既有行为」）。
 */
export function hasConfiguredScopePolicy(scope: unknown): boolean {
  if (!isRecord(scope)) return false;
  return (
    KNOWN_SCOPE_MODES.has(trimmed(scope.mode)) &&
    KNOWN_GUIDANCE_LEVELS.has(trimmed(scope.guidance))
  );
}

/** 能力行的最小读面（落库实体 / 内存替身都满足）。 */
export interface CapabilityCallRowLike {
  readonly key?: string | null;
  readonly kind?: string | null;
  readonly scope?: unknown;
  readonly version?: string | null;
  readonly versionPin?: string | null;
  readonly attestation?: unknown;
  readonly enabled?: boolean;
}

/**
 * 能力行 → resolve 的 managed 层配置。
 *
 * 与 inprocess-gate.service.ts:364-371 逐字段同口径（kind / scope / version /
 * versionPin / attestation）。两处暂时并存的原因：那边是 service 私有方法，本切片
 * 不改既有文件；后续把 service 的 `resolveCapability` 换成调用本函数即可合一。
 */
export function projectManagedLayerConfig(
  row: CapabilityCallRowLike,
): Record<string, unknown> {
  const config: Record<string, unknown> = {};
  const kind = trimmed(row.kind);
  if (kind.length > 0) config.kind = row.kind;
  if (row.scope != null) config.scope = row.scope;
  const version = trimmed(row.version);
  if (version.length > 0) config.version = row.version;
  const versionPin = trimmed(row.versionPin);
  if (versionPin.length > 0) config.versionPin = row.versionPin;
  if (row.attestation != null) config.attestation = row.attestation;
  return config;
}

/**
 * 建闸。返回的 `check(toolName, args)` 就是工具执行前的唯一调用面。
 */
export function createCapabilityCallGate(
  deps: CapabilityCallGateDeps = {},
): CapabilityCallGate {
  const source = deps?.capabilities ?? null;
  const options: CapabilityCallGateOptions = deps?.options ?? {};

  const warn = (message: string): void => {
    if (typeof options.warn === "function") options.warn(message);
    else console.warn(message);
  };

  const modeOf = (toolName: string, args: unknown): CapabilityInvokeMode => {
    const resolved = options.modeOf?.(toolName, args);
    if (resolved === "read" || resolved === "write") return resolved;
    return options.defaultMode === "read" ? "read" : "write";
  };

  const keyOf = (toolName: string, args: unknown): string => {
    if (typeof options.resolveCapabilityKey === "function") {
      return trimmed(options.resolveCapabilityKey(toolName, args));
    }
    const table = options.capabilityKeysByTool;
    if (isRecord(table)) return trimmed(table[toolName]);
    // 缺省：工具名即能力 key。只可能命中**已登记**的能力，未登记一律放行，
    // 因此这条默认不会把「认识工具」当成「授予能力」（那是放行方向的错）。
    return toolName;
  };

  const observe = (decision: CapabilityCallDecision): void => {
    const hook = options.onDecision;
    if (typeof hook !== "function") return;
    try {
      hook(decision);
    } catch (err: unknown) {
      warn(
        "[CapabilityCallGate] onDecision hook failed: " +
          (err instanceof Error ? err.message : String(err)),
      );
    }
  };

  async function check(
    toolName: string,
    args?: unknown,
  ): Promise<CapabilityCallDecision> {
    const name = trimmed(toolName);
    const mode = modeOf(name, args);

    const decide = (
      verdict: "allow" | "deny",
      reason: string,
      capabilityKey: string,
      judged: Decision | null = null,
    ): CapabilityCallDecision => {
      const decision: CapabilityCallDecision = {
        allowed: verdict !== "deny",
        verdict,
        judged,
        reason,
        toolName: name,
        capabilityKey: capabilityKey.length > 0 ? capabilityKey : null,
        mode,
      };
      observe(decision);
      return decision;
    };

    const sourceFailure = (capabilityKey: string, err: unknown) => {
      const detail = err instanceof Error ? err.message : String(err);
      if (options.failOpenOnError !== true) {
        throw err instanceof Error ? err : new Error(detail);
      }
      warn(
        `[CapabilityCallGate] 能力源查询失败，fail-open 放行 ${name}: ${detail}`,
      );
      return decide(
        "allow",
        `允许：能力 ${capabilityKey} 查询异常，fail-open（${detail}）`,
        capabilityKey,
      );
    };

    if (name.length === 0) {
      return decide("allow", "允许：工具名为空，跳过能力闸", "");
    }
    if (!source) {
      return decide("allow", "允许：能力闸未接线（未装配能力源）", "");
    }

    const key = keyOf(name, args);
    if (key.length === 0) {
      return decide("allow", `允许：工具 ${name} 未映射能力 key`, "");
    }

    let rows: readonly CapabilityCallRowLike[];
    try {
      rows = (await source.findAll()) as readonly CapabilityCallRowLike[];
    } catch (err: unknown) {
      return sourceFailure(key, err);
    }

    const row = rows.find((item) => trimmed(item?.key) === key);
    if (!row) {
      return decide("allow", `允许：能力 ${key} 未在能力注册表登记`, key);
    }
    if (row.enabled === false) {
      return decide("allow", `允许：能力 ${key} 已停用，不参与治理判定`, key);
    }
    if (!hasConfiguredScopePolicy(row.scope)) {
      return decide(
        "allow",
        `允许：能力 ${key} 未声明合法 scope 策略（mode 须为 managed/supervised/self_service，guidance 须为 L1/L2/L3）`,
        key,
      );
    }

    let capability: InProcessCapability;
    try {
      const resolution = await source.resolveFor({
        key,
        layers: [
          { name: MANAGED_LAYER, config: projectManagedLayerConfig(row) },
        ],
      });
      const access = options.accessOf?.(name, args);
      capability = projectInProcessCapability(resolution, {
        ...(access === undefined ? {} : { access }),
      });
    } catch (err: unknown) {
      return sourceFailure(key, err);
    }

    const judged = classifyCapabilityPermission(capability, mode);
    if (judged === "allow") {
      return decide(
        "allow",
        `允许：能力 ${key} 治理判据为 allow（mode=${mode}）`,
        key,
        judged,
      );
    }
    if (judged === "ask") {
      return options.denyOnAsk === true
        ? decide(
            "deny",
            `拒绝：能力 ${key} 治理判据为 ask，且 denyOnAsk=true（mode=${mode}）`,
            key,
            judged,
          )
        : decide(
            "allow",
            `允许：能力 ${key} 治理判据为 ask（denyOnAsk=false，按默认放行；归因见 /capabilities/${key}/dump）`,
            key,
            judged,
          );
    }
    return decide(
      "deny",
      `拒绝：能力 ${key} 治理判据为 deny（mode=${mode}；managed 未背书 / managed+L3 / 只读能力承接写调用）`,
      key,
      judged,
    );
  }

  return { check };
}

// ── 端口：供工具执行处注入（本切片不接线，接线片段见交接说明） ────────────

let port: CapabilityCallGate | null = null;

/** 装配 / 拆卸闸（单测传 null 复位）。闸是只读判定，进程内共享安全。 */
export function setCapabilityCallGate(next: CapabilityCallGate | null): void {
  port = next;
}

/** 当前装配的闸；未接线为 null（调用方据此判断是否进入了治理面）。 */
export function getCapabilityCallGate(): CapabilityCallGate | null {
  return port;
}

/** 拆掉端口（等价 `setCapabilityCallGate(null)`，给 onModuleDestroy 用）。 */
export function resetCapabilityCallGate(): void {
  port = null;
}

/**
 * 工具执行处的最小调用口：未接线时返回一条 allow（不改变既有行为）。
 *
 * 调用方只需要看 `allowed`；`reason` 直接进日志/审计 detail 即可。
 */
export async function checkCapabilityCall(
  toolName: string,
  args?: unknown,
): Promise<CapabilityCallDecision> {
  if (!port) {
    return {
      allowed: true,
      verdict: "allow",
      judged: null,
      reason: "允许：能力闸未接线（默认放行）",
      toolName: typeof toolName === "string" ? toolName : "",
      capabilityKey: null,
      mode: "write",
    };
  }
  return port.check(toolName, args);
}

import { createHash } from "crypto";

import { isUuidShape } from "../../common/decorators/is-uuid-shape.decorator";
import type { SandboxPolicy } from "./entities/sandbox-policy.entity";
import { SandboxPolicyError } from "./sandbox-policy.errors";
import {
  SANDBOX_MODE_STRICTNESS,
  SANDBOX_NETWORK_STRICTNESS,
  SANDBOX_SCOPE_PRIORITY,
  type AppliedSandboxPolicyRef,
  type EffectiveSandboxPolicySnapshot,
  type SandboxMode,
  type SandboxNetworkMode,
  type SandboxScopeType,
} from "./sandbox-policy.types";

const MAX_PATHS = 100;
const MAX_COMMANDS = 200;
const MAX_HOSTS = 200;
const MAX_DETAILS_BYTES = 16 * 1024;

// 允许具体主机名、IPv4、可选 :port 或受控子域通配 *.example.com（禁裸 *、禁 scheme/path/空白）
const HOST_PATTERN =
  /^(?:\*\.)?(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*)(?::\d{1,5})?$/;

const DEFAULT_BASELINE = {
  mode: "workspace_only" as SandboxMode,
  failClosedWhenUnavailable: true,
  allowedReadPaths: [] as string[],
  allowedWritePaths: [] as string[],
  deniedCommands: [] as string[],
  networkMode: "none" as SandboxNetworkMode,
  allowedHosts: [] as string[],
  maxMemoryMb: null as number | null,
  maxCpuSeconds: null as number | null,
};

/** 校验并规范化 scopeType 与 scopeId 的配对一致性。 */
export function normalizeScope(
  scopeType: SandboxScopeType,
  scopeId: string | null | undefined,
): { scopeType: SandboxScopeType; scopeId: string | null } {
  const trimmedId =
    typeof scopeId === "string" && scopeId.trim().length > 0
      ? scopeId.trim()
      : null;

  if (scopeType === "global") {
    if (trimmedId !== null) {
      throw new SandboxPolicyError("SANDBOX_POLICY_INVALID_SCOPE", {
        detail: "global 作用域策略不得指定 scopeId",
      });
    }
    return { scopeType, scopeId: null };
  }

  if (!trimmedId || !isUuidShape(trimmedId)) {
    throw new SandboxPolicyError("SANDBOX_POLICY_INVALID_SCOPE", {
      detail: `${scopeType} 作用域必须提供合法的 UUID scopeId`,
    });
  }
  return { scopeType, scopeId: trimmedId };
}

/** 规范化单条路径并阻断控制字符及 `..` 目录穿越段。 */
export function normalizeSinglePath(raw: string): string {
  if (typeof raw !== "string") {
    throw new SandboxPolicyError("SANDBOX_POLICY_INVALID_PATH", {
      detail: "路径项必须为字符串",
    });
  }
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 512) {
    throw new SandboxPolicyError("SANDBOX_POLICY_INVALID_PATH", {
      detail: "路径不能为空且长度不得超过 512 字符",
    });
  }
  if (/[\0\r\n]/.test(trimmed)) {
    throw new SandboxPolicyError("SANDBOX_POLICY_INVALID_PATH", {
      detail: "路径不得包含空字节或换行控制字符",
    });
  }
  const posix = trimmed.replace(/\\/g, "/").replace(/\/{2,}/g, "/");
  const segments = posix.split("/");
  if (segments.some((seg) => seg === "..")) {
    throw new SandboxPolicyError("SANDBOX_POLICY_INVALID_PATH", {
      detail: `路径 "${trimmed}" 不得包含越级穿越段 ".."`,
    });
  }
  const cleaned =
    posix.length > 1 && posix.endsWith("/") ? posix.replace(/\/+$/, "") : posix;
  return cleaned;
}

export function normalizePathList(
  list: readonly string[] | undefined,
): string[] {
  if (!list || list.length === 0) return [];
  if (list.length > MAX_PATHS) {
    throw new SandboxPolicyError("SANDBOX_POLICY_INVALID_PATH", {
      detail: `目录白名单最多配置 ${MAX_PATHS} 条`,
    });
  }
  const dedup = new Set<string>();
  for (const item of list) {
    dedup.add(normalizeSinglePath(item));
  }
  return [...dedup].sort();
}

export function normalizeDeniedCommands(
  list: readonly string[] | undefined,
): string[] {
  if (!list || list.length === 0) return [];
  if (list.length > MAX_COMMANDS) {
    throw new SandboxPolicyError("SANDBOX_POLICY_INVALID_COMMAND", {
      detail: `拒绝命令列表最多配置 ${MAX_COMMANDS} 条`,
    });
  }
  const dedup = new Set<string>();
  for (const raw of list) {
    if (typeof raw !== "string") {
      throw new SandboxPolicyError("SANDBOX_POLICY_INVALID_COMMAND", {
        detail: "命令项必须为字符串",
      });
    }
    const trimmed = raw.trim();
    if (!trimmed || trimmed.length > 200 || /[\0\r\n]/.test(trimmed)) {
      throw new SandboxPolicyError("SANDBOX_POLICY_INVALID_COMMAND", {
        detail: "命令不能为空、不得含控制字符且不超过 200 字符",
      });
    }
    dedup.add(trimmed);
  }
  return [...dedup].sort();
}

export function normalizeAllowedHosts(
  list: readonly string[] | undefined,
): string[] {
  if (!list || list.length === 0) return [];
  if (list.length > MAX_HOSTS) {
    throw new SandboxPolicyError("SANDBOX_POLICY_INVALID_HOST", {
      detail: `白名单主机最多配置 ${MAX_HOSTS} 条`,
    });
  }
  const dedup = new Set<string>();
  for (const raw of list) {
    if (typeof raw !== "string") {
      throw new SandboxPolicyError("SANDBOX_POLICY_INVALID_HOST", {
        detail: "主机项必须为字符串",
      });
    }
    const lower = raw.trim().toLowerCase();
    if (
      !lower ||
      lower === "*" ||
      lower.length > 253 ||
      !HOST_PATTERN.test(lower)
    ) {
      throw new SandboxPolicyError("SANDBOX_POLICY_INVALID_HOST", {
        detail: `主机 "${raw}" 非法（仅允许主机名、IPv4、host:port 或 *.domain 形态，禁用协议与路径）`,
      });
    }
    const portMatch = lower.match(/:(\d+)$/);
    if (portMatch) {
      const port = Number(portMatch[1]);
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        throw new SandboxPolicyError("SANDBOX_POLICY_INVALID_HOST", {
          detail: `主机 "${raw}" 端口超出 1-65535 范围`,
        });
      }
    }
    dedup.add(lower);
  }
  return [...dedup].sort();
}

export function validatePositiveLimit(
  field: "maxMemoryMb" | "maxCpuSeconds",
  value: number | null | undefined,
): number | null {
  if (value === null || value === undefined) return null;
  if (!Number.isInteger(value) || value <= 0) {
    throw new SandboxPolicyError("SANDBOX_POLICY_INVALID_LIMIT", {
      detail: `${field} 必须为正整数或 null`,
    });
  }
  return value;
}

export function sanitizeAuditDetails(
  raw: Record<string, unknown> | undefined,
): Record<string, unknown> {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw new SandboxPolicyError("SANDBOX_AUDIT_EVENT_INVALID", {
      detail: "details 必须为 JSON 对象",
    });
  }
  let serialized: string;
  try {
    serialized = JSON.stringify(raw);
  } catch {
    throw new SandboxPolicyError("SANDBOX_AUDIT_EVENT_INVALID", {
      detail: "details 无法序列化为 JSON",
    });
  }
  if (Buffer.byteLength(serialized, "utf8") > MAX_DETAILS_BYTES) {
    throw new SandboxPolicyError("SANDBOX_AUDIT_EVENT_INVALID", {
      detail: `details 序列化体积不得超过 ${MAX_DETAILS_BYTES} 字节`,
    });
  }
  return JSON.parse(serialized) as Record<string, unknown>;
}

/** 判定路径 `child` 是否等于或位于 `parent` 目录子树之下。 */
export function isSameOrSubpath(child: string, parent: string): boolean {
  if (child === parent) return true;
  if (parent === "/") return child.startsWith("/");
  return child.startsWith(`${parent}/`);
}

/** 去除已被更宽父路径覆盖的冗余子路径，保持集合精简且确定排序。 */
function collapseRedundantPaths(paths: readonly string[]): string[] {
  const unique = [...new Set(paths)].sort(
    (a, b) => a.length - b.length || a.localeCompare(b),
  );
  const kept: string[] = [];
  for (const candidate of unique) {
    if (!kept.some((existing) => isSameOrSubpath(candidate, existing))) {
      kept.push(candidate);
    }
  }
  return kept.sort();
}

/**
 * 两组目录白名单的**目录感知交集**：
 * 若集合 A 允许 `/workspace`，集合 B 允许 `/workspace/finance`，
 * 则交集收敛为更窄的子树 `/workspace/finance`；若两组无任何包含关系，则交集为空。
 */
export function intersectTwoPathLists(
  listA: readonly string[],
  listB: readonly string[],
): string[] {
  const result: string[] = [];
  for (const a of listA) {
    for (const b of listB) {
      if (isSameOrSubpath(a, b)) {
        result.push(a);
      } else if (isSameOrSubpath(b, a)) {
        result.push(b);
      }
    }
  }
  return collapseRedundantPaths(result);
}

/**
 * 多层策略的目录白名单合成：
 *  - 跳过 `mode === 'disabled'` 的非限制层；
 *  - 若没有任何活跃策略声明非空目录白名单，返回 `[]`；
 *  - 对所有声明了非空目录白名单的层逐层做目录感知交集（若存在不相交层则收敛为 `[]`，fail-closed）。
 */
export function synthesizeAllowedPaths(
  policyPathLists: ReadonlyArray<readonly string[]>,
): string[] {
  const nonEmpty = policyPathLists
    .map((items) =>
      collapseRedundantPaths(
        items
          .filter(
            (p): p is string => typeof p === "string" && p.trim().length > 0,
          )
          .map((p) => {
            try {
              return normalizeSinglePath(p);
            } catch {
              return p.trim();
            }
          }),
      ),
    )
    .filter((items) => items.length > 0);

  if (nonEmpty.length === 0) return [];
  let acc = nonEmpty[0];
  for (let i = 1; i < nonEmpty.length; i += 1) {
    acc = intersectTwoPathLists(acc, nonEmpty[i]);
    if (acc.length === 0) return [];
  }
  return acc;
}

/** 判定主机规则 `narrow` 是否被 `broad` 覆盖（如 `api.corp.io` ⊂ `*.corp.io`）。 */
function hostMatchesRule(narrow: string, broad: string): boolean {
  if (narrow === broad) return true;
  if (broad.startsWith("*.")) {
    const suffix = broad.slice(1); // ".corp.io"
    const narrowNoPort = narrow.replace(/:\d+$/, "");
    const broadPort = broad.match(/:(\d+)$/)?.[1] ?? null;
    const narrowPort = narrow.match(/:(\d+)$/)?.[1] ?? null;
    if (broadPort !== narrowPort) return false;
    const cleanSuffix = suffix.replace(/:\d+$/, "");
    if (narrowNoPort.startsWith("*.")) {
      return narrowNoPort.slice(1).endsWith(cleanSuffix);
    }
    return (
      narrowNoPort.endsWith(cleanSuffix) &&
      narrowNoPort.length > cleanSuffix.length
    );
  }
  return false;
}

export function intersectTwoHostLists(
  listA: readonly string[],
  listB: readonly string[],
): string[] {
  const out = new Set<string>();
  for (const a of listA) {
    for (const b of listB) {
      if (hostMatchesRule(a, b)) out.add(a);
      else if (hostMatchesRule(b, a)) out.add(b);
    }
  }
  return [...out].sort();
}

export function computeSandboxSnapshotHash(payload: {
  mode: SandboxMode;
  failClosedWhenUnavailable: boolean;
  allowedReadPaths: string[];
  allowedWritePaths: string[];
  deniedCommands: string[];
  networkMode: SandboxNetworkMode;
  allowedHosts: string[];
  maxMemoryMb: number | null;
  maxCpuSeconds: number | null;
  appliedPolicyIds: string[];
}): string {
  const canonical = JSON.stringify({
    allowedHosts: payload.allowedHosts,
    allowedReadPaths: payload.allowedReadPaths,
    allowedWritePaths: payload.allowedWritePaths,
    appliedPolicyIds: payload.appliedPolicyIds,
    deniedCommands: payload.deniedCommands,
    failClosedWhenUnavailable: payload.failClosedWhenUnavailable,
    maxCpuSeconds: payload.maxCpuSeconds,
    maxMemoryMb: payload.maxMemoryMb,
    mode: payload.mode,
    networkMode: payload.networkMode,
  });
  return createHash("sha256").update(canonical).digest("hex");
}

/**
 * 按 `capability > employee > project > global` 优先级合成最严交集沙箱策略快照。
 *
 * 合成规则：
 *  1. 隔离级别（`mode`）：取最严档（`strict_confined > workspace_only > standard > disabled`）；
 *  2. `failClosedWhenUnavailable`：任意层为 `true` 则为 `true`（逻辑 OR）；
 *  3. 文件面（`allowedReadPaths` / `allowedWritePaths`）：非 `disabled` 层中的非空白名单逐层取目录感知交集；
 *  4. 命令面（`deniedCommands`）：全部启用层取去重并集；
 *  5. 网络面（`networkMode`）：取最严模式（`none > allowlist > unrestricted`）；
 *     - `none` → `allowedHosts = []`；
 *     - `allowlist` → 全部 `networkMode='allowlist'` 层的 `allowedHosts` 取交集（任一层为空则收敛为 `[]`，fail-closed）；
 *     - `unrestricted` → `allowedHosts = []`；
 *  6. 资源配额（`maxMemoryMb` / `maxCpuSeconds`）：全部非空值取最小值（最严上限）。
 *  7. 若无任何启用策略命中，返回安全缺省基线（`workspace_only`、`failClosedWhenUnavailable=true`、`networkMode='none'`）。
 */
export function synthesizeEffectiveSandboxPolicy(
  matchedPolicies: ReadonlyArray<SandboxPolicy>,
  scopeContext: {
    projectId: string | null;
    employeeId: string | null;
    capabilityId: string | null;
  },
  now: Date = new Date(),
): EffectiveSandboxPolicySnapshot {
  const active = matchedPolicies
    .filter((p) => p.enabled)
    .sort((a, b) => {
      const scopeDiff =
        SANDBOX_SCOPE_PRIORITY[b.scopeType] -
        SANDBOX_SCOPE_PRIORITY[a.scopeType];
      if (scopeDiff !== 0) return scopeDiff;
      const updatedDiff =
        (b.updatedAt?.getTime?.() ?? 0) - (a.updatedAt?.getTime?.() ?? 0);
      if (updatedDiff !== 0) return updatedDiff;
      return a.id.localeCompare(b.id);
    });

  if (active.length === 0) {
    const snapshotHash = computeSandboxSnapshotHash({
      ...DEFAULT_BASELINE,
      appliedPolicyIds: [],
    });
    return {
      ...DEFAULT_BASELINE,
      allowedReadPaths: [],
      allowedWritePaths: [],
      deniedCommands: [],
      allowedHosts: [],
      hasMatchedPolicy: false,
      primaryPolicyId: null,
      matchedScopes: [],
      appliedPolicies: [],
      scopeContext,
      snapshotHash,
      resolvedAt: now.toISOString(),
    };
  }

  let effectiveMode: SandboxMode = "disabled";
  let effectiveFailClosed = false;
  let effectiveNetworkMode: SandboxNetworkMode = "unrestricted";
  let minMemoryMb: number | null = null;
  let minCpuSeconds: number | null = null;

  const deniedCmdSet = new Set<string>();
  const confiningReadLists: string[][] = [];
  const confiningWriteLists: string[][] = [];
  const allowlistHostSets: string[][] = [];

  for (const policy of active) {
    if (
      SANDBOX_MODE_STRICTNESS[policy.mode] >
      SANDBOX_MODE_STRICTNESS[effectiveMode]
    ) {
      effectiveMode = policy.mode;
    }
    if (policy.failClosedWhenUnavailable) {
      effectiveFailClosed = true;
    }
    if (policy.mode !== "disabled") {
      confiningReadLists.push(
        Array.isArray(policy.allowedReadPaths) ? policy.allowedReadPaths : [],
      );
      confiningWriteLists.push(
        Array.isArray(policy.allowedWritePaths) ? policy.allowedWritePaths : [],
      );
    }
    if (Array.isArray(policy.deniedCommands)) {
      for (const cmd of policy.deniedCommands) {
        if (typeof cmd === "string" && cmd.trim()) {
          deniedCmdSet.add(cmd.trim());
        }
      }
    }
    if (
      SANDBOX_NETWORK_STRICTNESS[policy.networkMode] >
      SANDBOX_NETWORK_STRICTNESS[effectiveNetworkMode]
    ) {
      effectiveNetworkMode = policy.networkMode;
    }
    if (policy.networkMode === "allowlist") {
      const hosts = Array.isArray(policy.allowedHosts)
        ? policy.allowedHosts
            .filter(
              (h): h is string => typeof h === "string" && h.trim().length > 0,
            )
            .map((h) => h.trim().toLowerCase())
        : [];
      allowlistHostSets.push([...new Set(hosts)].sort());
    }
    if (typeof policy.maxMemoryMb === "number" && policy.maxMemoryMb > 0) {
      minMemoryMb =
        minMemoryMb === null
          ? policy.maxMemoryMb
          : Math.min(minMemoryMb, policy.maxMemoryMb);
    }
    if (typeof policy.maxCpuSeconds === "number" && policy.maxCpuSeconds > 0) {
      minCpuSeconds =
        minCpuSeconds === null
          ? policy.maxCpuSeconds
          : Math.min(minCpuSeconds, policy.maxCpuSeconds);
    }
  }

  const allowedReadPaths =
    effectiveMode === "disabled"
      ? []
      : synthesizeAllowedPaths(confiningReadLists);
  const allowedWritePaths =
    effectiveMode === "disabled"
      ? []
      : synthesizeAllowedPaths(confiningWriteLists);
  const deniedCommands = [...deniedCmdSet].sort();

  let allowedHosts: string[] = [];
  if (effectiveNetworkMode === "allowlist" && allowlistHostSets.length > 0) {
    let hostAcc = allowlistHostSets[0];
    for (let i = 1; i < allowlistHostSets.length; i += 1) {
      hostAcc = intersectTwoHostLists(hostAcc, allowlistHostSets[i]);
      if (hostAcc.length === 0) break;
    }
    allowedHosts = hostAcc;
  }

  const appliedPolicies: AppliedSandboxPolicyRef[] = active.map((p) => ({
    id: p.id,
    name: p.name,
    scopeType: p.scopeType,
    scopeId: p.scopeId,
    mode: p.mode,
    networkMode: p.networkMode,
    failClosedWhenUnavailable: p.failClosedWhenUnavailable,
  }));

  const matchedScopes: SandboxScopeType[] = [];
  for (const p of active) {
    if (!matchedScopes.includes(p.scopeType)) {
      matchedScopes.push(p.scopeType);
    }
  }

  const snapshotHash = computeSandboxSnapshotHash({
    mode: effectiveMode,
    failClosedWhenUnavailable: effectiveFailClosed,
    allowedReadPaths,
    allowedWritePaths,
    deniedCommands,
    networkMode: effectiveNetworkMode,
    allowedHosts,
    maxMemoryMb: minMemoryMb,
    maxCpuSeconds: minCpuSeconds,
    appliedPolicyIds: active.map((p) => p.id),
  });

  return {
    mode: effectiveMode,
    failClosedWhenUnavailable: effectiveFailClosed,
    allowedReadPaths,
    allowedWritePaths,
    deniedCommands,
    networkMode: effectiveNetworkMode,
    allowedHosts,
    maxMemoryMb: minMemoryMb,
    maxCpuSeconds: minCpuSeconds,
    hasMatchedPolicy: true,
    primaryPolicyId: active[0].id,
    matchedScopes,
    appliedPolicies,
    scopeContext,
    snapshotHash,
    resolvedAt: now.toISOString(),
  };
}

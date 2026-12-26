import { createHash } from "crypto";
import { sanitizeSecrets } from "../../../common/utils/sanitize-secrets.util";

/**
 * W45-7（F4-b）：持久化审批模式归一化 + 父子策略天花板求交（纯函数模块）。
 *
 * 刻意保持零 Nest / TypeORM / 运行时状态依赖，供服务层、工具执行体、
 * 子代理派生链与单元测试共用同一份安全判据。
 */

export const MAX_PATTERN_DEPTH = 32;
export const MAX_PATTERN_KEYS = 200;
export const MAX_PATTERN_STRING_LEN = 16_384;
export const MAX_PATTERN_PREVIEW_LEN = 300;
export const MAX_TOOL_NAME_LEN = 120;

const SAFE_TOOL_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,119}$/;
const UUID_SHAPE_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

/** 敏感字段键名：在 `patternPreview` 中强制脱敏，避免密钥落盘暴露。 */
const SECRET_KEY_RE =
  /token|password|passwd|secret|api[-_]?key|access[-_]?key|private[-_]?key|credential|auth[-_]?header/i;

/** 原型污染相关危险键名。 */
const FORBIDDEN_OBJECT_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

/**
 * 可执行代码源字段名（与 `AgentBoundaryService.EXECUTABLE_SOURCE_KEYS` 同源）：
 * 涉及代码源写入的工具参数一律禁止签发或命中持久化放行票据，必须走显式审批链。
 */
export const DURABLE_APPROVAL_EXECUTABLE_SOURCE_KEYS: ReadonlySet<string> =
  new Set([
    "glueSource",
    "glueLanguage",
    "gitRepo",
    "gitBranch",
    "gitCommit",
    "codeSource",
    "entrypoint",
    "runtimeVersion",
  ]);

export type DurableApprovalPatternErrorCode =
  | "INVALID_TOOL_NAME"
  | "INVALID_ARGS"
  | "MAX_DEPTH_EXCEEDED"
  | "MAX_KEYS_EXCEEDED"
  | "VALUE_TOO_LONG"
  | "UNSAFE_KEY"
  | "EXECUTABLE_SOURCE_KEY"
  | "CONTROL_CHARACTER"
  | "COMMAND_SUBSTITUTION"
  | "SHELL_METACHARACTER"
  | "SHELL_REDIRECT"
  | "SHELL_VARIABLE_EXPANSION"
  | "SHELL_WRAPPER"
  | "PATH_TRAVERSAL"
  | "SENSITIVE_PATH";

export interface DurableApprovalPatternOk {
  ok: true;
  toolName: string;
  normalizedArgs: Record<string, unknown>;
  canonicalPattern: string;
  patternDigest: string;
  patternPreview: string;
}

export interface DurableApprovalPatternError {
  ok: false;
  code: DurableApprovalPatternErrorCode;
  reason: string;
  field?: string;
}

export type DurableApprovalPatternResult =
  DurableApprovalPatternOk | DurableApprovalPatternError;

export function isDurableApprovalPatternError(
  result: DurableApprovalPatternResult,
): result is DurableApprovalPatternError {
  return result.ok === false;
}

interface UnsafeStringPattern {
  code: DurableApprovalPatternErrorCode;
  re: RegExp;
  reason: string;
}

/**
 * 字符串级注入 / shell 逃逸检测表（按最明确的原因优先排序）。
 * 任何命中均拒绝签发或匹配持久化放行票据，防止 `allow-always` 被包装命令逃逸。
 */
const UNSAFE_STRING_PATTERNS: readonly UnsafeStringPattern[] = [
  {
    code: "CONTROL_CHARACTER",
    re: /[\r\n\0\x01-\x08\x0b\x0c\x0e-\x1f\x7f]/,
    reason: "参数包含换行或控制字符，禁止纳入持久化放行模式",
  },
  {
    code: "COMMAND_SUBSTITUTION",
    re: /\$\(|\$\{|`|<\(|>\(/,
    reason: "参数包含命令替换或进程替换语法，禁止纳入持久化放行模式",
  },
  {
    code: "SHELL_REDIRECT",
    re: /[<>]/,
    reason: "参数包含 shell 重定向符号（< / >），禁止纳入持久化放行模式",
  },
  {
    code: "SHELL_METACHARACTER",
    re: /\|\||&&|[|;&]/,
    reason: "参数包含管道或命令链接元字符（| / ; / &），禁止纳入持久化放行模式",
  },
  {
    code: "SHELL_VARIABLE_EXPANSION",
    re: /\$(?:[A-Za-z_][A-Za-z0-9_]*|[0-9@*#?$!-])/,
    reason: "参数包含 shell 环境变量展开语法（$VAR），禁止纳入持久化放行模式",
  },
  {
    code: "SHELL_WRAPPER",
    re: /(?:^|[\s/\\])(?:sh|bash|zsh|dash|ksh|csh|tcsh|fish|ash)\s+(?:-[a-zA-Z]*[ce]|--command)\b/i,
    reason:
      "参数包含 shell 包装执行指令（如 sh -c / bash -c），禁止纳入持久化放行模式",
  },
  {
    code: "SHELL_WRAPPER",
    re: /(?:^|[\s/\\])cmd(?:\.exe)?\s+\/[ck]\b/i,
    reason: "参数包含 cmd 包装执行指令（cmd /c），禁止纳入持久化放行模式",
  },
  {
    code: "SHELL_WRAPPER",
    re: /(?:^|[\s/\\])(?:powershell(?:\.exe)?|pwsh)\s+(?:-[a-zA-Z]*[ce]|-enc(?:odedcommand)?|-command)\b/i,
    reason: "参数包含 PowerShell 包装执行指令，禁止纳入持久化放行模式",
  },
  {
    code: "SHELL_WRAPPER",
    re: /(?:^|[\s/\\])(?:python\d*(?:\.\d+)?|node|nodejs|perl|ruby|php|lua)\s+(?:-[a-zA-Z]*[ce]|--eval)\b/i,
    reason:
      "参数包含脚本解释器内联执行包装（如 python -c / node -e），禁止纳入持久化放行模式",
  },
  {
    code: "SHELL_WRAPPER",
    re: /(?:^|\s)(?:eval|exec|sudo|su|xargs|nohup)\s+/i,
    reason:
      "参数包含特权或二次执行包装命令（eval/exec/sudo/xargs），禁止纳入持久化放行模式",
  },
  {
    code: "SHELL_WRAPPER",
    re: /(?:^|[\s/\\])env\s+(?:-[a-zA-Z]+\s+)*(?:sh|bash|zsh|dash|python\d*|node|perl|ruby|php|cmd|powershell|pwsh)\b/i,
    reason: "参数包含 env 间接 shell/解释器调用包装，禁止纳入持久化放行模式",
  },
  {
    code: "PATH_TRAVERSAL",
    re: /(?:^|[\\/])\.\.(?:[\\/]|$)/,
    reason: "参数包含路径穿越片段（..），禁止纳入持久化放行模式",
  },
  {
    code: "SENSITIVE_PATH",
    re: /^(?:\/etc\/|\/proc\/|\/sys\/|\/root\/|\/dev\/|~[\\/])/,
    reason: "参数指向敏感系统路径或宿主目录展开，禁止纳入持久化放行模式",
  },
];

const SHELL_BINARIES = new Set([
  "sh",
  "bash",
  "zsh",
  "dash",
  "ksh",
  "csh",
  "tcsh",
  "fish",
  "ash",
]);

const INTERPRETER_BINARIES = new Set([
  "python",
  "python3",
  "python2",
  "node",
  "nodejs",
  "perl",
  "ruby",
  "php",
  "lua",
]);

const WRAPPER_BINARIES = new Set([
  "eval",
  "exec",
  "sudo",
  "su",
  "xargs",
  "nohup",
]);

function basenameLower(token: string): string {
  const normalized = token.trim().replace(/\\/g, "/");
  const idx = normalized.lastIndexOf("/");
  const base = idx >= 0 ? normalized.slice(idx + 1) : normalized;
  return base.toLowerCase();
}

/**
 * 识别数组形态的命令包装（例如 `["/bin/bash", "-lc", "..."]`、`["python3", "-c", "..."]`、
 * `["cmd", "/c", "..."]`、`["env", "bash", ...]`、`["sudo", ...]`）。
 */
function detectArgvShellWrapper(items: readonly unknown[]): string | null {
  const strings = items.filter((v): v is string => typeof v === "string");
  if (strings.length === 0) return null;

  for (let i = 0; i < strings.length; i++) {
    const bin = basenameLower(strings[i]);
    const next =
      i + 1 < strings.length ? strings[i + 1].trim().toLowerCase() : "";

    if (WRAPPER_BINARIES.has(bin) && i + 1 < strings.length) {
      return `参数数组包含危险包装命令（${bin}），禁止纳入持久化放行模式`;
    }

    if (bin === "env" && i + 1 < strings.length) {
      const rest = strings.slice(i + 1).map(basenameLower);
      if (
        rest.some(
          (r) =>
            SHELL_BINARIES.has(r) ||
            INTERPRETER_BINARIES.has(r) ||
            r === "cmd" ||
            r === "cmd.exe" ||
            r === "powershell" ||
            r === "powershell.exe" ||
            r === "pwsh",
        )
      ) {
        return "参数数组包含 env 间接 shell/解释器包装，禁止纳入持久化放行模式";
      }
    }

    if (
      SHELL_BINARIES.has(bin) &&
      (/^-[a-z]*[ce]$/.test(next) || next === "--command")
    ) {
      return `参数数组包含 shell 包装执行（${bin} ${strings[i + 1].trim()}），禁止纳入持久化放行模式`;
    }

    if (
      (bin === "cmd" || bin === "cmd.exe") &&
      (next === "/c" || next === "/k")
    ) {
      return `参数数组包含 cmd 包装执行（${bin} ${strings[i + 1].trim()}），禁止纳入持久化放行模式`;
    }

    if (
      (bin === "powershell" || bin === "powershell.exe" || bin === "pwsh") &&
      (/^-[a-z]*[ce]$/.test(next) ||
        next === "-enc" ||
        next === "-encodedcommand" ||
        next === "-command")
    ) {
      return `参数数组包含 PowerShell 包装执行（${bin} ${strings[i + 1].trim()}），禁止纳入持久化放行模式`;
    }

    if (
      (INTERPRETER_BINARIES.has(bin) || /^python\d+(\.\d+)?$/.test(bin)) &&
      (/^-[a-z]*[ce]$/.test(next) || next === "--eval")
    ) {
      return `参数数组包含解释器内联执行包装（${bin} ${strings[i + 1].trim()}），禁止纳入持久化放行模式`;
    }
  }
  return null;
}

export function isUuidShape(value: unknown): value is string {
  return typeof value === "string" && UUID_SHAPE_RE.test(value.trim());
}

export function isSha256Hex(value: unknown): value is string {
  return typeof value === "string" && SHA256_HEX_RE.test(value);
}

function checkStringSafety(
  value: string,
  field: string,
): DurableApprovalPatternError | null {
  if (value.length > MAX_PATTERN_STRING_LEN) {
    return {
      ok: false,
      code: "VALUE_TOO_LONG",
      reason: `参数字段 ${field} 长度超过上限（${MAX_PATTERN_STRING_LEN} 字符）`,
      field,
    };
  }
  for (const rule of UNSAFE_STRING_PATTERNS) {
    if (rule.re.test(value)) {
      return {
        ok: false,
        code: rule.code,
        reason: rule.reason,
        field,
      };
    }
  }
  return null;
}

function checkKeySafety(
  key: string,
  path: string,
): DurableApprovalPatternError | null {
  if (FORBIDDEN_OBJECT_KEYS.has(key)) {
    return {
      ok: false,
      code: "UNSAFE_KEY",
      reason: `参数包含禁止的保留键名 ${key}`,
      field: path,
    };
  }
  if (DURABLE_APPROVAL_EXECUTABLE_SOURCE_KEYS.has(key)) {
    return {
      ok: false,
      code: "EXECUTABLE_SOURCE_KEY",
      reason: `参数包含可执行代码源字段 ${key}，禁止签发或命中持久化审批票据`,
      field: path,
    };
  }
  if (/[\r\n\0\x01-\x1f\x7f;|&`$<>]/.test(key)) {
    return {
      ok: false,
      code: "UNSAFE_KEY",
      reason: `参数键名 ${key} 包含非法或危险字符`,
      field: path,
    };
  }
  return null;
}

interface NormalizeState {
  keyCount: number;
}

function normalizeValue(
  value: unknown,
  path: string,
  depth: number,
  state: NormalizeState,
): { ok: true; value: unknown } | DurableApprovalPatternError {
  if (depth > MAX_PATTERN_DEPTH) {
    return {
      ok: false,
      code: "MAX_DEPTH_EXCEEDED",
      reason: `参数嵌套深度超过上限（${MAX_PATTERN_DEPTH} 层）`,
      field: path,
    };
  }

  if (value === null || typeof value === "boolean") {
    return { ok: true, value };
  }

  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      return {
        ok: false,
        code: "INVALID_ARGS",
        reason: `参数字段 ${path} 包含非有限数值`,
        field: path,
      };
    }
    // 归一化 -0 为 0，保证序列化确定性
    return { ok: true, value: Object.is(value, -0) ? 0 : value };
  }

  if (typeof value === "string") {
    const normalized = value.normalize("NFC").trim();
    const err = checkStringSafety(normalized, path);
    if (err) return err;
    return { ok: true, value: normalized };
  }

  if (Array.isArray(value)) {
    const out: unknown[] = [];
    for (let i = 0; i < value.length; i++) {
      const item = value[i];
      const itemPath = `${path}[${i}]`;
      if (item === undefined) {
        out.push(null);
        continue;
      }
      const res = normalizeValue(item, itemPath, depth + 1, state);
      if (!res.ok) return res;
      out.push(res.value);
    }
    const wrapperReason = detectArgvShellWrapper(out);
    if (wrapperReason) {
      return {
        ok: false,
        code: "SHELL_WRAPPER",
        reason: wrapperReason,
        field: path,
      };
    }
    return { ok: true, value: out };
  }

  if (typeof value === "object") {
    const proto = Object.getPrototypeOf(value);
    if (proto !== null && proto !== Object.prototype) {
      return {
        ok: false,
        code: "INVALID_ARGS",
        reason: `参数字段 ${path} 必须为普通 JSON 对象`,
        field: path,
      };
    }
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

    const out: Record<string, unknown> = {};
    for (const [k, v] of entries) {
      state.keyCount += 1;
      if (state.keyCount > MAX_PATTERN_KEYS) {
        return {
          ok: false,
          code: "MAX_KEYS_EXCEEDED",
          reason: `参数键总数超过上限（${MAX_PATTERN_KEYS} 个）`,
          field: path,
        };
      }
      const fieldPath = path ? `${path}.${k}` : k;
      const keyErr = checkKeySafety(k, fieldPath);
      if (keyErr) return keyErr;

      const res = normalizeValue(v, fieldPath, depth + 1, state);
      if (!res.ok) return res;
      out[k] = res.value;
    }
    return { ok: true, value: out };
  }

  return {
    ok: false,
    code: "INVALID_ARGS",
    reason: `参数字段 ${path} 包含不支持的类型（${typeof value}）`,
    field: path,
  };
}

function stableJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value) ?? "null";
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableJson(item)).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>).sort(
    ([a], [b]) => (a < b ? -1 : a > b ? 1 : 0),
  );
  return `{${entries
    .map(([k, v]) => `${JSON.stringify(k)}:${stableJson(v)}`)
    .join(",")}}`;
}

function redactForPreview(value: unknown, keyName?: string): unknown {
  if (keyName && SECRET_KEY_RE.test(keyName)) {
    return "[REDACTED]";
  }
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactForPreview(item));
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = redactForPreview(v, k);
  }
  return out;
}

function formatPreview(
  toolName: string,
  normalizedArgs: Record<string, unknown>,
): string {
  const redacted = redactForPreview(normalizedArgs) as Record<string, unknown>;
  const entries = Object.entries(redacted);
  const raw =
    entries.length === 0
      ? `${toolName}()`
      : `${toolName}(${entries
          .map(([k, v]) => `${k}=${stableJson(v)}`)
          .join(", ")})`;
  const sanitized = sanitizeSecrets(raw, {
    maxLength: MAX_PATTERN_PREVIEW_LEN,
  });
  if (sanitized.length <= MAX_PATTERN_PREVIEW_LEN) {
    return sanitized;
  }
  return `${sanitized.slice(0, MAX_PATTERN_PREVIEW_LEN - 1)}…`;
}

/**
 * 对工具名与参数做确定性归一化与安全体检，生成 SHA-256 `patternDigest` 与
 * 脱敏后的人可读 `patternPreview`。
 *
 * 安全不变量：
 *  1. 含 shell 元字符、管道、重定向、命令替换、环境变量展开、shell/解释器包装、
 *     路径穿越、控制字符或可执行代码源字段的调用一律拒绝，防止 `allow-always` 逃逸；
 *  2. 对象键递归按字典序稳定排序、去除 undefined、`NFC + trim` 规范化字符串，
 *     保证语义等价的 JSON 参数得到一致的 `patternDigest`；
 *  3. `patternPreview` 经过键名与值双重密钥脱敏并截断至 300 字符。
 */
export function buildDurableApprovalPattern(
  toolName: string,
  args?: Record<string, unknown> | null,
): DurableApprovalPatternResult {
  if (typeof toolName !== "string") {
    return {
      ok: false,
      code: "INVALID_TOOL_NAME",
      reason: "toolName 必须为非空字符串",
      field: "toolName",
    };
  }

  const normalizedToolName = toolName.normalize("NFC").trim();
  if (
    !normalizedToolName ||
    normalizedToolName.length > MAX_TOOL_NAME_LEN ||
    !SAFE_TOOL_NAME_RE.test(normalizedToolName)
  ) {
    return {
      ok: false,
      code: "INVALID_TOOL_NAME",
      reason: "toolName 格式非法或长度超限",
      field: "toolName",
    };
  }

  if (args !== undefined && args !== null) {
    if (
      typeof args !== "object" ||
      Array.isArray(args) ||
      (Object.getPrototypeOf(args) !== Object.prototype &&
        Object.getPrototypeOf(args) !== null)
    ) {
      return {
        ok: false,
        code: "INVALID_ARGS",
        reason: "args 必须为普通键值对象或空",
        field: "args",
      };
    }
  }

  const state: NormalizeState = { keyCount: 0 };
  const normalizedRes = normalizeValue(args ?? {}, "", 0, state);
  if (normalizedRes.ok === false) {
    return normalizedRes as DurableApprovalPatternError;
  }

  const normalizedArgs = (normalizedRes as { ok: true; value: unknown })
    .value as Record<string, unknown>;
  const canonicalPattern = `${normalizedToolName}:${stableJson(normalizedArgs)}`;
  const patternDigest = createHash("sha256")
    .update(canonicalPattern)
    .digest("hex");
  const patternPreview = formatPreview(normalizedToolName, normalizedArgs);

  return {
    ok: true,
    toolName: normalizedToolName,
    normalizedArgs,
    canonicalPattern,
    patternDigest,
    patternPreview,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 父子策略天花板求交（Subagent Policy Ceiling Intersection）
// ═══════════════════════════════════════════════════════════════════════════

export const POLICY_EFFECTS = ["allow", "ask", "deny"] as const;
export type PolicyEffect = (typeof POLICY_EFFECTS)[number];

const POLICY_EFFECT_STRICTNESS: Record<PolicyEffect, number> = {
  allow: 0,
  ask: 1,
  deny: 2,
};

/** 取两者中更严的三态策略：`deny > ask > allow`。 */
export function strictestPolicyEffect(
  a: PolicyEffect,
  b: PolicyEffect,
): PolicyEffect {
  return POLICY_EFFECT_STRICTNESS[a] >= POLICY_EFFECT_STRICTNESS[b] ? a : b;
}

/** 父会话或子代理声明的策略天花板输入。 */
export interface PolicyCeilingInput {
  /** 默认动作三态（缺省按保守策略 `ask` 处理）。 */
  defaultEffect?: PolicyEffect | null;
  /** 工具级三态策略映射（`toolName -> allow | ask | deny`）。 */
  toolEffects?: Readonly<Record<string, PolicyEffect>> | null;
  /** 写操作是否需要审批（更严 = `true`，求交取 `parent || child`）。 */
  writeRequiresApproval?: boolean | null;
  /** 危险操作是否需要审批（更严 = `true`，缺省 `true`，求交取 `parent || child`）。 */
  dangerousRequiresApproval?: boolean | null;
  /** 是否允许执行 `dangerous` 级别工具（更严 = `false`，求交取 `parent && child`）。 */
  allowDangerous?: boolean | null;
  /** 可执行代码源闸门（更严 = `true`，缺省 `true`，求交取 `parent || child`）。 */
  executableSourceGate?: boolean | null;
  /** 是否允许消费跨会话持久化审批票据（更严 = `false`，求交取 `parent && child`）。 */
  allowCrossSessionDurableApprovals?: boolean | null;
  /** 工具白名单（双方均指定时取交集；仅一方指定时沿用该白名单；null 表示不额外限定）。 */
  allowedTools?: readonly string[] | null;
  /** 显式禁止的工具集合（求交取并集：任一方禁止即禁止）。 */
  deniedTools?: readonly string[] | null;
  /** 步数上限（严格取更小值）。 */
  maxSteps?: number | null;
  /** 工具调用总次数上限（严格取更小值）。 */
  maxToolCalls?: number | null;
  /** Token 预算上限（严格取更小值）。 */
  maxTokens?: number | null;
  /** 墙钟超时上限毫秒数（严格取更小值）。 */
  wallClockMs?: number | null;
  /** 单工具调用频次上限（严格取更小值）。 */
  maxCallsPerTool?: number | null;
  /** 连续失败熔断阈值（严格取更小值）。 */
  maxConsecutiveFailures?: number | null;
  /** 持久化票据单张最大使用次数天花板（严格取更小值）。 */
  maxDurableApprovalUses?: number | null;
  /** 持久化票据最大 TTL 毫秒数天花板（严格取更小值）。 */
  maxDurableApprovalTtlMs?: number | null;
}

/** 求交后的有效子代理策略天花板（单调收窄，绝不放大父级权限）。 */
export interface IntersectedPolicyCeiling {
  defaultEffect: PolicyEffect;
  toolEffects: Record<string, PolicyEffect>;
  writeRequiresApproval: boolean;
  dangerousRequiresApproval: boolean;
  allowDangerous: boolean;
  executableSourceGate: boolean;
  allowCrossSessionDurableApprovals: boolean;
  allowedTools: string[] | null;
  deniedTools: string[];
  maxSteps?: number;
  maxToolCalls?: number;
  maxTokens?: number;
  wallClockMs?: number;
  maxCallsPerTool?: number;
  maxConsecutiveFailures?: number;
  maxDurableApprovalUses?: number;
  maxDurableApprovalTtlMs?: number;
}

function isPolicyEffect(value: unknown): value is PolicyEffect {
  return value === "allow" || value === "ask" || value === "deny";
}

function normalizeLimit(value: number | null | undefined): number | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "number" || Number.isNaN(value)) return 0;
  if (value === Infinity) return undefined;
  if (value <= 0) return 0;
  return Math.floor(value);
}

function intersectNumericLimit(
  parentVal: number | null | undefined,
  childVal: number | null | undefined,
): number | undefined {
  const p = normalizeLimit(parentVal);
  const c = normalizeLimit(childVal);
  if (p !== undefined && c !== undefined) return Math.min(p, c);
  return p !== undefined ? p : c;
}

function cleanToolList(list: readonly string[] | null | undefined): string[] {
  if (!Array.isArray(list)) return [];
  const out = new Set<string>();
  for (const item of list) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (trimmed) out.add(trimmed);
  }
  return Array.from(out).sort();
}

/**
 * 父子策略天花板求交纯函数。
 *
 * 数学不变量（单调收窄 / Fail-Closed）：
 *  1. 三态裁决严格满足 `deny > ask > allow`：子代理无法把父级 `deny` 放宽为 `ask`/`allow`，
 *     也无法把父级 `ask`（含未显式声明时的默认 `ask`）放宽为 `allow`；
 *  2. 危险能力开关 `allowDangerous = Boolean(parent) && Boolean(child)`、
 *     `allowCrossSessionDurableApprovals = Boolean(parent) && Boolean(child)`；
 *  3. 审批与硬闸门取保守并集：`writeRequiresApproval`、`dangerousRequiresApproval`、
 *     `executableSourceGate` 只要任一方开启即生效；
 *  4. 工具集：`deniedTools` 取并集，`allowedTools` 取交集并剔除 `deniedTools`；
 *  5. 所有配额/步数/超时上限严格取 `Math.min(parent, child)`，零或负数按 0 收紧。
 */
export function intersectPolicyCeilings(
  parentPolicy: PolicyCeilingInput | null | undefined,
  childPolicy: PolicyCeilingInput | null | undefined,
): IntersectedPolicyCeiling {
  const parent = parentPolicy ?? {};
  const child = childPolicy ?? {};

  // 父级未声明 defaultEffect 时 fail-closed 为 "ask"，防止子代理越权放大为 "allow"
  const parentDefault: PolicyEffect = isPolicyEffect(parent.defaultEffect)
    ? parent.defaultEffect
    : "ask";
  const childDefaultRaw: PolicyEffect | undefined = isPolicyEffect(
    child.defaultEffect,
  )
    ? child.defaultEffect
    : undefined;
  const defaultEffect = strictestPolicyEffect(
    parentDefault,
    childDefaultRaw ?? parentDefault,
  );

  // deniedTools 取并集
  const deniedSet = new Set<string>([
    ...cleanToolList(parent.deniedTools),
    ...cleanToolList(child.deniedTools),
  ]);
  const deniedTools = Array.from(deniedSet).sort();

  // allowedTools：双方均给出则取交集；仅一方给出则沿用该方；始终剔除 deniedTools
  let allowedTools: string[] | null = null;
  const hasParentAllowed = Array.isArray(parent.allowedTools);
  const hasChildAllowed = Array.isArray(child.allowedTools);
  if (hasParentAllowed && hasChildAllowed) {
    const childSet = new Set(cleanToolList(child.allowedTools));
    allowedTools = cleanToolList(parent.allowedTools).filter(
      (t) => childSet.has(t) && !deniedSet.has(t),
    );
  } else if (hasParentAllowed) {
    allowedTools = cleanToolList(parent.allowedTools).filter(
      (t) => !deniedSet.has(t),
    );
  } else if (hasChildAllowed) {
    allowedTools = cleanToolList(child.allowedTools).filter(
      (t) => !deniedSet.has(t),
    );
  }

  // 工具级三态求交：任何工具都不得超过父级（含父级 defaultEffect）与子级两者中最严的档位
  const toolNames = new Set<string>([
    ...Object.keys(parent.toolEffects ?? {}),
    ...Object.keys(child.toolEffects ?? {}),
    ...deniedTools,
  ]);
  const toolEffects: Record<string, PolicyEffect> = {};
  for (const name of Array.from(toolNames).sort()) {
    const trimmed = name.trim();
    if (!trimmed) continue;
    if (deniedSet.has(trimmed)) {
      toolEffects[trimmed] = "deny";
      continue;
    }
    const pRaw = parent.toolEffects?.[name];
    const cRaw = child.toolEffects?.[name];
    const pEff: PolicyEffect = isPolicyEffect(pRaw) ? pRaw : parentDefault;
    const cEff: PolicyEffect = isPolicyEffect(cRaw)
      ? cRaw
      : (childDefaultRaw ?? pEff);
    toolEffects[trimmed] = strictestPolicyEffect(pEff, cEff);
  }

  const result: IntersectedPolicyCeiling = {
    defaultEffect,
    toolEffects,
    writeRequiresApproval:
      Boolean(parent.writeRequiresApproval) ||
      Boolean(child.writeRequiresApproval),
    dangerousRequiresApproval:
      (parent.dangerousRequiresApproval ?? true) ||
      (child.dangerousRequiresApproval ?? true),
    allowDangerous:
      Boolean(parent.allowDangerous) && Boolean(child.allowDangerous),
    executableSourceGate:
      (parent.executableSourceGate ?? true) ||
      (child.executableSourceGate ?? true),
    allowCrossSessionDurableApprovals:
      Boolean(parent.allowCrossSessionDurableApprovals) &&
      Boolean(child.allowCrossSessionDurableApprovals),
    allowedTools,
    deniedTools,
  };

  const maxSteps = intersectNumericLimit(parent.maxSteps, child.maxSteps);
  if (maxSteps !== undefined) result.maxSteps = maxSteps;

  const maxToolCalls = intersectNumericLimit(
    parent.maxToolCalls,
    child.maxToolCalls,
  );
  if (maxToolCalls !== undefined) result.maxToolCalls = maxToolCalls;

  const maxTokens = intersectNumericLimit(parent.maxTokens, child.maxTokens);
  if (maxTokens !== undefined) result.maxTokens = maxTokens;

  const wallClockMs = intersectNumericLimit(
    parent.wallClockMs,
    child.wallClockMs,
  );
  if (wallClockMs !== undefined) result.wallClockMs = wallClockMs;

  const maxCallsPerTool = intersectNumericLimit(
    parent.maxCallsPerTool,
    child.maxCallsPerTool,
  );
  if (maxCallsPerTool !== undefined) result.maxCallsPerTool = maxCallsPerTool;

  const maxConsecutiveFailures = intersectNumericLimit(
    parent.maxConsecutiveFailures,
    child.maxConsecutiveFailures,
  );
  if (maxConsecutiveFailures !== undefined) {
    result.maxConsecutiveFailures = maxConsecutiveFailures;
  }

  const maxDurableApprovalUses = intersectNumericLimit(
    parent.maxDurableApprovalUses,
    child.maxDurableApprovalUses,
  );
  if (maxDurableApprovalUses !== undefined) {
    result.maxDurableApprovalUses = maxDurableApprovalUses;
  }

  const maxDurableApprovalTtlMs = intersectNumericLimit(
    parent.maxDurableApprovalTtlMs,
    child.maxDurableApprovalTtlMs,
  );
  if (maxDurableApprovalTtlMs !== undefined) {
    result.maxDurableApprovalTtlMs = maxDurableApprovalTtlMs;
  }

  return result;
}

/** 在求交后的天花板中解析某个工具的最终三态裁决。 */
export function resolvePolicyCeilingEffect(
  ceiling: IntersectedPolicyCeiling,
  toolName: string,
): PolicyEffect {
  const trimmed = toolName.trim();
  if (!trimmed) return "deny";
  if (ceiling.deniedTools.includes(trimmed)) return "deny";
  if (
    ceiling.allowedTools !== null &&
    !ceiling.allowedTools.includes(trimmed)
  ) {
    return "deny";
  }
  return ceiling.toolEffects[trimmed] ?? ceiling.defaultEffect;
}

// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 953 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { createHash } from "node:crypto";
import { stableStringify } from "../../sop/sop-frontmatter";

/**
 * Closed set of 7 declared permission dimensions for a capability manifest.
 *
 * Every array is deduplicated and sorted by deterministic code-point order so
 * the canonical hash (`sha256(stableStringify(surface))`) is invariant under
 * key order and array permutation.
 */
export interface CapabilityDeclaredSurface {
  tools: string[];
  egressHosts: string[];
  hooks: string[];
  mcpServers: string[];
  envKeys: string[];
  fsScopes: string[];
  dangerousFlags: string[];
}

export const DECLARED_SURFACE_KEYS = [
  "tools",
  "egressHosts",
  "hooks",
  "mcpServers",
  "envKeys",
  "fsScopes",
  "dangerousFlags",
] as const;

export type DeclaredSurfaceKey = (typeof DECLARED_SURFACE_KEYS)[number];

export interface ExtractedDeclaredSurface {
  declaredSurface: CapabilityDeclaredSurface;
  declaredSurfaceHash: string;
}

export type SurfaceWideningRiskLevel = "none" | "low" | "medium" | "high";

export interface DeclaredSurfaceWideningDiff {
  hasWidening: boolean;
  added: CapabilityDeclaredSurface;
  removed: CapabilityDeclaredSurface;
  previousSurface: CapabilityDeclaredSurface;
  nextSurface: CapabilityDeclaredSurface;
  previousHash: string;
  nextHash: string;
  riskLevel: SurfaceWideningRiskLevel;
  highRiskReasons: string[];
}

export interface WideningConsentPayload {
  statusCode: 409;
  code: "CAPABILITY_SURFACE_WIDENING_CONSENT_REQUIRED";
  requiredSurfaceHash: string;
  riskLevel: SurfaceWideningRiskLevel;
  added: CapabilityDeclaredSurface;
  highRiskReasons: string[];
  message: string;
}

export type CodeSafetySeverity = "critical" | "high" | "medium" | "low";

export type CodeSafetyRuleId =
  | "dynamic-code-eval"
  | "child-process-shell-interpolation"
  | "process-env-bulk-dump"
  | "path-symlink-traversal"
  | "unpinned-latest-spec"
  | "runtime-env-tampering";

export interface CodeSafetyFileInput {
  path: string;
  content: string;
}

export interface CodeSafetyFinding {
  ruleId: CodeSafetyRuleId;
  severity: CodeSafetySeverity;
  path: string;
  line: number;
  message: string;
}

export interface CodeSafetyScanResult {
  safe: boolean;
  riskScore: number;
  scannedFiles: number;
  totalBytes: number;
  findings: CodeSafetyFinding[];
}

/** Max files accepted by the HTTP/service static code-safety scanner. */
export const MAX_CODE_SAFETY_SCAN_FILES = 50;
/** Max total UTF-8 content bytes accepted by the scanner (512 KiB). */
export const MAX_CODE_SAFETY_SCAN_BYTES = 512 * 1024;
/** Max findings emitted in one scan to keep responses bounded. */
export const MAX_CODE_SAFETY_FINDINGS = 500;

const MAX_MANIFEST_WALK_DEPTH = 4;

const IGNORED_OBJECT_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

const MANIFEST_CONTAINER_KEYS: ReadonlySet<string> = new Set([
  "permissions",
  "capabilities",
  "resources",
  "security",
  "sandbox",
  "runtime",
  "entrypoints",
]);

const BOOLEAN_DANGEROUS_FLAGS: ReadonlySet<string> = new Set([
  "privileged",
  "allowShell",
  "allowExec",
  "bypassSandbox",
  "disableSandbox",
  "noSandbox",
  "allowRoot",
  "rootFs",
  "hostNetwork",
  "allowEval",
  "unrestrictedEgress",
  "allowAllEnv",
  "allowSymlinks",
  "arbitraryCodeExecution",
  "sudo",
]);

/**
 * Token-level keywords identifying shell/exec/command-execution tools.
 * Checked on split alphanumeric tokens (so words like "publish" or "refresh"
 * never false-positive on "sh").
 */
const SHELL_EXEC_TOOL_TOKENS: ReadonlySet<string> = new Set([
  "shell",
  "bash",
  "sh",
  "zsh",
  "fish",
  "csh",
  "tcsh",
  "ksh",
  "cmd",
  "powershell",
  "pwsh",
  "exec",
  "execute",
  "execfile",
  "execsync",
  "spawn",
  "spawnsync",
  "subprocess",
  "terminal",
  "tty",
  "pty",
  "system",
  "eval",
]);

const SHELL_EXEC_COMPOUND_NAMES: ReadonlySet<string> = new Set([
  "run_command",
  "run-command",
  "runcommand",
  "run_shell",
  "run-shell",
  "runshell",
  "code_exec",
  "code-exec",
  "os_exec",
  "shell_exec",
  "command_exec",
  "local_exec",
]);

const WILDCARD_EGRESS_LITERALS: ReadonlySet<string> = new Set([
  "*",
  "*:*",
  "*.*",
  "0.0.0.0",
  "0.0.0.0/0",
  "::",
  "::/0",
  "any",
  "all",
]);

const SEVERITY_SCORE_WEIGHT: Readonly<Record<CodeSafetySeverity, number>> = {
  critical: 40,
  high: 25,
  medium: 15,
  low: 5,
};

function compareCodePoint(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function sortedUnique(values: Iterable<string>): string[] {
  const set = new Set<string>();
  for (const raw of values) {
    const trimmed = raw.trim();
    if (trimmed.length > 0) set.add(trimmed);
  }
  return Array.from(set).sort(compareCodePoint);
}

/**
 * Normalize an egress host / domain / URL into canonical lowercase host[:port].
 * Uses pure string slicing (no complex regex) so wildcards like `https://*.example.com/api`
 * normalize deterministically without backtracking.
 */
export function normalizeEgressHost(raw: string): string {
  const trimmed = raw.trim().toLowerCase();
  if (trimmed.length === 0) return "";

  let candidate = trimmed;
  let scheme = "";
  const schemeIdx = candidate.indexOf("://");
  if (schemeIdx > 0) {
    scheme = candidate.slice(0, schemeIdx);
    candidate = candidate.slice(schemeIdx + 3);
  }

  // Strip path, query, fragment
  let endIdx = candidate.length;
  for (const sep of ["/", "?", "#"]) {
    const pos = candidate.indexOf(sep);
    if (pos >= 0 && pos < endIdx) endIdx = pos;
  }
  candidate = candidate.slice(0, endIdx);

  // Strip userinfo (user:pass@host)
  const atIdx = candidate.lastIndexOf("@");
  if (atIdx >= 0) {
    candidate = candidate.slice(atIdx + 1);
  }

  // Strip trailing dot on FQDN (unless just ".")
  if (candidate.length > 1 && candidate.endsWith(".")) {
    candidate = candidate.slice(0, -1);
  }

  // Strip default scheme ports (:80 for http/ws, :443 for https/wss)
  if ((scheme === "http" || scheme === "ws") && candidate.endsWith(":80")) {
    candidate = candidate.slice(0, -3);
  } else if (
    (scheme === "https" || scheme === "wss") &&
    candidate.endsWith(":443")
  ) {
    candidate = candidate.slice(0, -4);
  }

  return candidate.trim();
}

function collectStrings(
  source: unknown,
  objectNameFields: readonly string[],
  target: Set<string>,
  options: {
    allowRecordKeys?: boolean;
    skipFalseKeysOnly?: boolean;
    transform?: (s: string) => string;
  } = {},
): void {
  if (source === null || source === undefined) return;
  const apply = (raw: string): void => {
    const out = options.transform ? options.transform(raw) : raw.trim();
    if (out.length > 0) target.add(out);
  };

  if (typeof source === "string") {
    apply(source);
    return;
  }

  if (Array.isArray(source)) {
    for (const entry of source) {
      if (typeof entry === "string") {
        apply(entry);
      } else if (isPlainRecord(entry)) {
        for (const field of objectNameFields) {
          const val = entry[field];
          if (typeof val === "string" && val.trim().length > 0) {
            apply(val);
            break;
          }
        }
      }
    }
    return;
  }

  if (options.allowRecordKeys && isPlainRecord(source)) {
    for (const [key, val] of Object.entries(source)) {
      if (IGNORED_OBJECT_KEYS.has(key)) continue;
      if (options.skipFalseKeysOnly) {
        if (val !== false) apply(key);
      } else if (
        val !== false &&
        val !== 0 &&
        val !== null &&
        val !== undefined
      ) {
        apply(key);
      }
    }
  }
}

function formatFsScope(pathStr: string, mode?: string): string {
  const trimmed = pathStr.trim();
  if (trimmed.length === 0) return "";
  if (
    trimmed.startsWith("read:") ||
    trimmed.startsWith("write:") ||
    trimmed.startsWith("rw:")
  ) {
    return trimmed;
  }
  if (mode && mode.trim().length > 0) {
    return `${mode.trim().toLowerCase()}:${trimmed}`;
  }
  return trimmed;
}

function collectFsScopes(
  source: unknown,
  target: Set<string>,
  defaultMode?: string,
): void {
  if (source === null || source === undefined) return;
  if (typeof source === "string") {
    const formatted = formatFsScope(source, defaultMode);
    if (formatted) target.add(formatted);
    return;
  }
  if (Array.isArray(source)) {
    for (const entry of source) {
      if (typeof entry === "string") {
        const formatted = formatFsScope(entry, defaultMode);
        if (formatted) target.add(formatted);
      } else if (isPlainRecord(entry)) {
        const rawPath =
          typeof entry.scope === "string"
            ? entry.scope
            : typeof entry.path === "string"
              ? entry.path
              : "";
        const mode = typeof entry.mode === "string" ? entry.mode : defaultMode;
        const formatted = formatFsScope(rawPath, mode);
        if (formatted) target.add(formatted);
      }
    }
    return;
  }
  if (isPlainRecord(source)) {
    let matchedSubKey = false;
    if ("read" in source) {
      matchedSubKey = true;
      collectFsScopes(source.read, target, "read");
    }
    if ("write" in source) {
      matchedSubKey = true;
      collectFsScopes(source.write, target, "write");
    }
    if ("rw" in source || "readWrite" in source) {
      matchedSubKey = true;
      collectFsScopes(source.rw ?? source.readWrite, target, "rw");
    }
    for (const sub of ["scopes", "paths", "allow", "allowlist"] as const) {
      if (sub in source) {
        matchedSubKey = true;
        collectFsScopes(source[sub], target, defaultMode);
      }
    }
    if (!matchedSubKey) {
      for (const [k, v] of Object.entries(source)) {
        if (IGNORED_OBJECT_KEYS.has(k)) continue;
        if (v === false || v === null || v === undefined) continue;
        const mode = typeof v === "string" ? v : defaultMode;
        const formatted = formatFsScope(k, mode);
        if (formatted) target.add(formatted);
      }
    }
  }
}

function collectEgressHosts(
  source: unknown,
  target: Set<string>,
  dangerousTarget: Set<string>,
): void {
  if (source === null || source === undefined) return;
  if (typeof source === "string" || Array.isArray(source)) {
    collectStrings(source, ["host", "domain", "url", "origin"], target, {
      transform: normalizeEgressHost,
    });
    return;
  }
  if (isPlainRecord(source)) {
    let matchedSubKey = false;
    for (const sub of [
      "egressHosts",
      "hosts",
      "domains",
      "allowedDomains",
      "allowedHosts",
      "allow",
      "allowlist",
      "outbound",
      "urls",
      "egress",
    ] as const) {
      if (sub in source) {
        matchedSubKey = true;
        collectEgressHosts(source[sub], target, dangerousTarget);
      }
    }
    if (source.unrestricted === true) {
      matchedSubKey = true;
      dangerousTarget.add("unrestrictedEgress");
    }
    if (source.hostNetwork === true) {
      matchedSubKey = true;
      dangerousTarget.add("hostNetwork");
    }
    if (!matchedSubKey) {
      collectStrings(source, ["host", "domain", "url"], target, {
        allowRecordKeys: true,
        transform: normalizeEgressHost,
      });
    }
  }
}

function collectMcpServers(source: unknown, target: Set<string>): void {
  if (source === null || source === undefined) return;
  if (typeof source === "string" || Array.isArray(source)) {
    collectStrings(source, ["name", "id", "key", "server", "url"], target);
    return;
  }
  if (isPlainRecord(source)) {
    if ("servers" in source) {
      collectMcpServers(source.servers, target);
      return;
    }
    collectStrings(source, ["name", "id", "key", "server"], target, {
      allowRecordKeys: true,
    });
  }
}

function emptySurface(): CapabilityDeclaredSurface {
  return {
    tools: [],
    egressHosts: [],
    hooks: [],
    mcpServers: [],
    envKeys: [],
    fsScopes: [],
    dangerousFlags: [],
  };
}

/**
 * Compute canonical SHA-256 hash for a closed `CapabilityDeclaredSurface`.
 * Reuses `stableStringify` from SOP front-matter (the repo's single canonical
 * serializer) after normalizing and sorting every closed array.
 */
export function computeDeclaredSurfaceHash(
  surface: CapabilityDeclaredSurface,
): string {
  const canonical: CapabilityDeclaredSurface = {
    tools: sortedUnique(surface.tools ?? []),
    egressHosts: sortedUnique(
      (surface.egressHosts ?? []).map(normalizeEgressHost),
    ),
    hooks: sortedUnique(surface.hooks ?? []),
    mcpServers: sortedUnique(surface.mcpServers ?? []),
    envKeys: sortedUnique(surface.envKeys ?? []),
    fsScopes: sortedUnique(surface.fsScopes ?? []),
    dangerousFlags: sortedUnique(surface.dangerousFlags ?? []),
  };
  return createHash("sha256").update(stableStringify(canonical)).digest("hex");
}

function isExtractedEnvelope(
  value: unknown,
): value is ExtractedDeclaredSurface {
  return (
    isPlainRecord(value) &&
    isPlainRecord(value.declaredSurface) &&
    typeof value.declaredSurfaceHash === "string"
  );
}

/**
 * Extract the closed, deterministically sorted 7-dimension permission surface
 * from any capability manifest (or pre-extracted surface) and compute its
 * canonical SHA-256 hash.
 */
export function extractDeclaredSurface(
  manifest: unknown,
): ExtractedDeclaredSurface {
  if (!isPlainRecord(manifest)) {
    const empty = emptySurface();
    return {
      declaredSurface: empty,
      declaredSurfaceHash: computeDeclaredSurfaceHash(empty),
    };
  }

  const root = isExtractedEnvelope(manifest)
    ? (manifest.declaredSurface as unknown as Record<string, unknown>)
    : manifest;

  const tools = new Set<string>();
  const egressHosts = new Set<string>();
  const hooks = new Set<string>();
  const mcpServers = new Set<string>();
  const envKeys = new Set<string>();
  const fsScopes = new Set<string>();
  const dangerousFlags = new Set<string>();

  const visited = new WeakSet<object>();

  const walk = (obj: Record<string, unknown>, depth: number): void => {
    if (depth > MAX_MANIFEST_WALK_DEPTH || visited.has(obj)) return;
    visited.add(obj);

    // 1. Tools
    for (const key of ["tools", "allowedTools", "declaredTools"] as const) {
      if (key in obj) {
        collectStrings(obj[key], ["name", "id", "tool", "key"], tools, {
          allowRecordKeys: true,
        });
      }
    }
    if (Array.isArray(obj.capabilities)) {
      collectStrings(obj.capabilities, ["name", "id", "tool", "key"], tools);
    }

    // 2. Egress hosts / network
    for (const key of [
      "egressHosts",
      "allowedDomains",
      "allowedHosts",
      "egress",
      "domains",
      "hosts",
      "network",
    ] as const) {
      if (key in obj) {
        collectEgressHosts(obj[key], egressHosts, dangerousFlags);
      }
    }

    // 3. Hooks
    for (const key of ["hooks", "lifecycleHooks", "eventHooks"] as const) {
      if (key in obj) {
        collectStrings(obj[key], ["name", "event", "hook", "type"], hooks, {
          allowRecordKeys: true,
        });
      }
    }

    // 4. MCP servers
    for (const key of ["mcpServers", "mcp"] as const) {
      if (key in obj) {
        collectMcpServers(obj[key], mcpServers);
      }
    }

    // 5. Environment keys (names only, never values)
    for (const key of [
      "envKeys",
      "requiredEnv",
      "optionalEnv",
      "env",
      "environment",
      "secrets",
      "secretKeys",
    ] as const) {
      if (key in obj) {
        collectStrings(obj[key], ["key", "name"], envKeys, {
          allowRecordKeys: true,
          skipFalseKeysOnly: true,
        });
      }
    }

    // 6. Filesystem scopes
    for (const key of [
      "fsScopes",
      "fileScopes",
      "paths",
      "fs",
      "filesystem",
    ] as const) {
      if (key in obj) {
        const val = obj[key];
        collectFsScopes(val, fsScopes);
        if (isPlainRecord(val)) {
          if (val.rootFs === true) dangerousFlags.add("rootFs");
          if (val.unrestricted === true) dangerousFlags.add("unrestrictedFs");
        }
      }
    }
    if ("readPaths" in obj) {
      collectFsScopes(obj.readPaths, fsScopes, "read");
    }
    if ("writePaths" in obj) {
      collectFsScopes(obj.writePaths, fsScopes, "write");
    }

    // 7. Dangerous flags
    for (const key of [
      "dangerousFlags",
      "unsafeFlags",
      "escalations",
    ] as const) {
      if (key in obj) {
        collectStrings(obj[key], ["flag", "name", "id"], dangerousFlags, {
          allowRecordKeys: true,
        });
      }
    }
    if ("dangerous" in obj) {
      if (obj.dangerous === true) {
        dangerousFlags.add("dangerous");
      } else {
        collectStrings(obj.dangerous, ["flag", "name", "id"], dangerousFlags, {
          allowRecordKeys: true,
        });
      }
    }
    for (const boolFlag of BOOLEAN_DANGEROUS_FLAGS) {
      if (obj[boolFlag] === true) {
        dangerousFlags.add(boolFlag);
      }
    }

    // Recurse into well-known nested manifest containers
    for (const containerKey of MANIFEST_CONTAINER_KEYS) {
      const child = obj[containerKey];
      if (isPlainRecord(child)) {
        walk(child, depth + 1);
      }
    }
  };

  walk(root, 0);

  const declaredSurface: CapabilityDeclaredSurface = {
    tools: sortedUnique(tools),
    egressHosts: sortedUnique(egressHosts),
    hooks: sortedUnique(hooks),
    mcpServers: sortedUnique(mcpServers),
    envKeys: sortedUnique(envKeys),
    fsScopes: sortedUnique(fsScopes),
    dangerousFlags: sortedUnique(dangerousFlags),
  };

  return {
    declaredSurface,
    declaredSurfaceHash: computeDeclaredSurfaceHash(declaredSurface),
  };
}

export function isWildcardEgressHost(host: string): boolean {
  const normalized = normalizeEgressHost(host);
  if (normalized.length === 0) return false;
  if (normalized.includes("*")) return true;
  return WILDCARD_EGRESS_LITERALS.has(normalized);
}

export function isShellOrExecTool(toolName: string): boolean {
  const lowered = toolName.trim().toLowerCase();
  if (lowered.length === 0) return false;
  if (SHELL_EXEC_COMPOUND_NAMES.has(lowered)) return true;
  const tokens = lowered.split(/[^a-z0-9]+/).filter((t) => t.length > 0);
  for (const token of tokens) {
    if (SHELL_EXEC_TOOL_TOKENS.has(token)) return true;
  }
  // Catch adjacent pairs like ["run", "command"] or ["execute", "script"]
  for (let i = 0; i < tokens.length - 1; i++) {
    const pair = `${tokens[i]}_${tokens[i + 1]}`;
    if (SHELL_EXEC_COMPOUND_NAMES.has(pair)) return true;
  }
  return false;
}

function isBroadOrSensitiveFsScope(scope: string): boolean {
  const trimmed = scope.trim().toLowerCase();
  const pathPart = trimmed.replace(/^(?:read|write|rw):/, "");
  if (
    pathPart === "*" ||
    pathPart === "/" ||
    pathPart === "/*" ||
    pathPart === "/**" ||
    pathPart === "**"
  ) {
    return true;
  }
  return (
    pathPart.startsWith("/etc") ||
    pathPart.startsWith("/root") ||
    pathPart.includes(".ssh") ||
    pathPart.includes(".aws")
  );
}

/**
 * Diff two capability manifests (or surfaces) and determine whether upgrading
 * from `previous` to `next` widens the declared permission surface and at what
 * risk level (`none` | `low` | `medium` | `high`).
 */
export function diffDeclaredSurfaceWidening(
  previous: unknown,
  next: unknown,
): DeclaredSurfaceWideningDiff {
  const prev = extractDeclaredSurface(previous);
  const curr = extractDeclaredSurface(next);

  const added = emptySurface();
  const removed = emptySurface();

  for (const key of DECLARED_SURFACE_KEYS) {
    const prevSet = new Set(prev.declaredSurface[key]);
    const currSet = new Set(curr.declaredSurface[key]);
    added[key] = curr.declaredSurface[key].filter((item) => !prevSet.has(item));
    removed[key] = prev.declaredSurface[key].filter(
      (item) => !currSet.has(item),
    );
  }

  const hasWidening = DECLARED_SURFACE_KEYS.some(
    (key) => added[key].length > 0,
  );

  const highRiskReasons: string[] = [];

  if (added.dangerousFlags.length > 0) {
    highRiskReasons.push(
      `new dangerousFlags added: ${added.dangerousFlags.join(", ")}`,
    );
  }

  const addedWildcardEgress = added.egressHosts.filter(isWildcardEgressHost);
  if (addedWildcardEgress.length > 0) {
    highRiskReasons.push(
      `wildcard egress host added: ${addedWildcardEgress.join(", ")}`,
    );
  }

  const addedShellTools = added.tools.filter(isShellOrExecTool);
  if (addedShellTools.length > 0) {
    highRiskReasons.push(
      `shell/exec tool added: ${addedShellTools.join(", ")}`,
    );
  }

  const addedBroadFs = added.fsScopes.filter(isBroadOrSensitiveFsScope);
  if (addedBroadFs.length > 0) {
    highRiskReasons.push(
      `broad/sensitive filesystem scope added: ${addedBroadFs.join(", ")}`,
    );
  }

  if (added.envKeys.some((k) => k === "*" || k.includes("*"))) {
    highRiskReasons.push("wildcard envKeys added");
  }

  let riskLevel: SurfaceWideningRiskLevel = "none";
  if (hasWidening) {
    if (highRiskReasons.length > 0) {
      riskLevel = "high";
    } else if (
      added.egressHosts.length > 0 ||
      added.fsScopes.length > 0 ||
      added.envKeys.length > 0 ||
      added.mcpServers.length > 0 ||
      added.hooks.length > 0
    ) {
      riskLevel = "medium";
    } else {
      riskLevel = "low";
    }
  }

  return {
    hasWidening,
    added,
    removed,
    previousSurface: prev.declaredSurface,
    nextSurface: curr.declaredSurface,
    previousHash: prev.declaredSurfaceHash,
    nextHash: curr.declaredSurfaceHash,
    riskLevel,
    highRiskReasons,
  };
}

/** Build the 409-ready consent gate payload when widening requires consent. */
export function buildWideningConsentPayload(
  diff: DeclaredSurfaceWideningDiff,
): WideningConsentPayload {
  return {
    statusCode: 409,
    code: "CAPABILITY_SURFACE_WIDENING_CONSENT_REQUIRED",
    requiredSurfaceHash: diff.nextHash,
    riskLevel: diff.riskLevel,
    added: diff.added,
    highRiskReasons: diff.highRiskReasons,
    message:
      "Capability upgrade widens the declared permission surface; confirm by supplying acceptedSurfaceHash matching requiredSurfaceHash.",
  };
}

// ---------------------------------------------------------------------------
// Static Code-Safety Scanner (all regexes linear-time, zero ReDoS)
// ---------------------------------------------------------------------------

// Rule 1: eval / new Function
const EVAL_CALL_RE = /(?:^|[^\w$.])eval(?:\?\.)?[ \t]*\(/;
const INDIRECT_EVAL_RE = /\([ \t]*0[ \t]*,[ \t]*eval[ \t]*\)[ \t]*\(/;
const NEW_FUNCTION_RE = /(?:^|[^\w$])new[ \t]+Function[ \t]*\(/;
const GLOBAL_EVAL_OR_FUNC_RE =
  /(?:globalThis|global|window)(?:\.[ \t]*(?:eval|Function)|\[[ \t]*['"](?:eval|Function)['"][ \t]*\])[ \t]*\(/;
const CONSTRUCTOR_CHAIN_RE = /\.constructor[ \t]*\.[ \t]*constructor[ \t]*\(/;

// Rule 2: child_process shell interpolation / shell: true
const CHILD_PROCESS_MENTION_RE = /\b(?:child_process|childProcess)\b/;
const DIRECT_CP_EXEC_RE =
  /(?:^|[^\w$])(?:child_process|childProcess|cp)\.[ \t]*(?:exec|execSync)[ \t]*\(/;
const REQUIRE_CP_CALL_RE =
  /require[ \t]*\([ \t]*['"](?:node:)?child_process['"][ \t]*\)[ \t]*\.[ \t]*(?:exec|execSync|spawn|spawnSync)[ \t]*\(/;
const STANDALONE_EXEC_CALL_RE = /(?:^|[^\w$.])(?:exec|execSync)[ \t]*\(/;
const EXEC_TEMPLATE_INTERP_RE =
  /(?:^|[^\w$.])(?:exec|execSync)[ \t]*\([ \t]*`[^`\n]{0,256}\$\{/;
const EXEC_STRING_CONCAT_RE =
  /(?:^|[^\w$.])(?:exec|execSync)[ \t]*\([ \t]*['"][^'"\n]{0,256}['"][ \t]*\+/;
const SHELL_OPTION_ENABLED_RE =
  /(?:^|[^\w$])shell[ \t]*:[ \t]*(?:true|['"][^'"\n]{1,64}['"])/;
const SPAWN_SHELL_TRUE_RE =
  /(?:^|[^\w$.])(?:spawn|spawnSync|execFile|execFileSync)[ \t]*\([^)\n]{0,256}\bshell[ \t]*:[ \t]*true\b/;

// Rule 3: process.env bulk dump
const ENV_SPREAD_RE = /\.\.\.[ \t]*process\.env(?![ \t]*[\[.A-Za-z0-9_$])/;
const ENV_FOR_IN_RE = /\bin[ \t]+process\.env(?![ \t]*[\[.A-Za-z0-9_$])/;
const ENV_BULK_CALL_RE =
  /\b(?:stringify|entries|keys|values|assign|ownKeys|inspect|log|dir|info|warn|error|debug|send|write|writeFile|writeFileSync|post|put|emit|URLSearchParams)[ \t]*\([^)\n]{0,160}\bprocess\.env(?![ \t]*[\[.A-Za-z0-9_$])/;
const ENV_BARE_EXFIL_RE =
  /(?:\b(?:body|data|payload|headers|query|dump|secrets|vars)[ \t]*:[ \t]*|\breturn[ \t]+)process\.env(?![ \t]*[\[.A-Za-z0-9_$])/;

// Rule 4: Symlink / path traversal
const PATH_SEGMENT_DOTDOT_RE = /(?:^|[\\/])\.\.(?:[\\/]|$)/;
const SYMLINK_API_RE = /\b(?:symlink|symlinkSync)[ \t]*\(/;
const SHELL_LN_S_RE = /(?:^|[^\w$-])ln[ \t]+-[a-zA-Z]{0,8}s(?=$|[\s"'`])/;
const ENCODED_TRAVERSAL_RE = /%2e%2e(?:%2f|%5c|\/|\\|$)/i;
const ES_IMPORT_EXPORT_LINE_RE =
  /^[ \t]*(?:import|export)\b[^;\n]{0,200}\bfrom[ \t]+['"][^'"\n]+['"]/;
const MULTI_PARENT_TRAVERSAL_RE = /(?:\.\.[\\/]){2,}|\.\.\\/;
const SENSITIVE_DOTDOT_RE =
  /\.\.[\\/](?:\.env|\.ssh|\.aws|\.kube|etc[\\/]|proc[\\/]|root[\\/]|windows[\\/])/i;
const FS_PATH_API_RE =
  /\b(?:path\.(?:join|resolve)|readFile|readFileSync|writeFile|writeFileSync|appendFile|appendFileSync|open|openSync|unlink|unlinkSync|rm|rmSync|copyFile|copyFileSync|rename|renameSync|createReadStream|createWriteStream|stat|statSync|lstat|lstatSync|realpath|realpathSync|readdir|readdirSync)[ \t]*\(/;
const QUOTED_DOTDOT_RE =
  /['"`](?:[^'"`\n]{0,120}[\\/])?\.\.(?:[\\/][^'"`\n]{0,120})?['"`]/;

// Rule 5: Unpinned latest specs
const TAG_LATEST_RE = /(?:@|:)latest(?=$|[\s"'`,;)\]}])/i;
const JSON_DEP_UNPINNED_RE = /"[^"\n]{1,120}"[ \t]*:[ \t]*"(?:latest|\*)"/i;
const YAML_VERSION_LATEST_RE =
  /(?:^|[\s,{])(?:version|tag|ref|image)[ \t]*:[ \t]*['"]?latest['"]?(?=$|[\s,}\]])/i;

// Rule 6: LD_PRELOAD / NODE_OPTIONS runtime env tampering
const RUNTIME_ENV_TAMPER_RE =
  /\b(?:LD_PRELOAD|DYLD_INSERT_LIBRARIES|NODE_OPTIONS)\b/;

function matchesDynamicEval(line: string): boolean {
  if (
    !line.includes("eval") &&
    !line.includes("Function") &&
    !line.includes("constructor")
  ) {
    return false;
  }
  return (
    EVAL_CALL_RE.test(line) ||
    INDIRECT_EVAL_RE.test(line) ||
    NEW_FUNCTION_RE.test(line) ||
    GLOBAL_EVAL_OR_FUNC_RE.test(line) ||
    CONSTRUCTOR_CHAIN_RE.test(line)
  );
}

function matchesChildProcessShell(
  line: string,
  hasChildProcessContext: boolean,
): boolean {
  if (
    DIRECT_CP_EXEC_RE.test(line) ||
    REQUIRE_CP_CALL_RE.test(line) ||
    EXEC_TEMPLATE_INTERP_RE.test(line) ||
    EXEC_STRING_CONCAT_RE.test(line) ||
    SPAWN_SHELL_TRUE_RE.test(line)
  ) {
    return true;
  }
  if (
    hasChildProcessContext &&
    (STANDALONE_EXEC_CALL_RE.test(line) || SHELL_OPTION_ENABLED_RE.test(line))
  ) {
    return true;
  }
  return false;
}

function matchesProcessEnvBulkDump(line: string): boolean {
  if (!line.includes("process.env")) return false;
  return (
    ENV_SPREAD_RE.test(line) ||
    ENV_FOR_IN_RE.test(line) ||
    ENV_BULK_CALL_RE.test(line) ||
    ENV_BARE_EXFIL_RE.test(line)
  );
}

function matchesPathOrSymlinkTraversal(line: string): boolean {
  if (SYMLINK_API_RE.test(line) || SHELL_LN_S_RE.test(line)) {
    return true;
  }
  if (ENCODED_TRAVERSAL_RE.test(line)) {
    return true;
  }
  if (!line.includes("..")) return false;
  if (SENSITIVE_DOTDOT_RE.test(line)) {
    return true;
  }
  if (FS_PATH_API_RE.test(line) && QUOTED_DOTDOT_RE.test(line)) {
    return true;
  }
  if (
    !ES_IMPORT_EXPORT_LINE_RE.test(line) &&
    MULTI_PARENT_TRAVERSAL_RE.test(line)
  ) {
    return true;
  }
  return false;
}

function matchesUnpinnedLatestSpec(line: string): boolean {
  const lower = line.toLowerCase();
  if (!lower.includes("latest") && !line.includes('"*"')) return false;
  return (
    TAG_LATEST_RE.test(line) ||
    JSON_DEP_UNPINNED_RE.test(line) ||
    YAML_VERSION_LATEST_RE.test(line)
  );
}

function matchesRuntimeEnvTampering(line: string): boolean {
  if (
    !line.includes("LD_PRELOAD") &&
    !line.includes("DYLD_INSERT_LIBRARIES") &&
    !line.includes("NODE_OPTIONS")
  ) {
    return false;
  }
  return RUNTIME_ENV_TAMPER_RE.test(line);
}

/**
 * Pure, deterministic, linear-time static code-safety scanner for capability
 * source bundles. Detects:
 *   1. `dynamic-code-eval` (eval / new Function / constructor chain)
 *   2. `child-process-shell-interpolation` (raw child_process exec / shell: true)
 *   3. `process-env-bulk-dump` (bulk process.env serialization / spread / enumeration)
 *   4. `path-symlink-traversal` (symlink creation & `..` traversal in paths or FS ops)
 *   5. `unpinned-latest-spec` (`@latest` / `:latest` / `"latest"` / `"*"` specs)
 *   6. `runtime-env-tampering` (`LD_PRELOAD` / `DYLD_INSERT_LIBRARIES` / `NODE_OPTIONS`)
 */
export function scanCapabilityCodeSafety(
  files: ReadonlyArray<CodeSafetyFileInput>,
): CodeSafetyScanResult {
  const findings: CodeSafetyFinding[] = [];
  let totalBytes = 0;

  const pushFinding = (finding: CodeSafetyFinding): void => {
    if (findings.length < MAX_CODE_SAFETY_FINDINGS) {
      findings.push(finding);
    }
  };

  for (const file of files) {
    const filePath = typeof file.path === "string" ? file.path : "";
    const content = typeof file.content === "string" ? file.content : "";
    totalBytes += Buffer.byteLength(content, "utf8");

    // File-path-level traversal or null byte check (line = 0)
    if (PATH_SEGMENT_DOTDOT_RE.test(filePath) || filePath.includes("\0")) {
      pushFinding({
        ruleId: "path-symlink-traversal",
        severity: "high",
        path: filePath,
        line: 0,
        message:
          "File path contains parent directory traversal ('..') or null byte.",
      });
    }

    if (content.length === 0) continue;

    const hasChildProcessContext = CHILD_PROCESS_MENTION_RE.test(content);
    const lines = content.split(/\r?\n/);

    for (let i = 0; i < lines.length; i++) {
      if (findings.length >= MAX_CODE_SAFETY_FINDINGS) break;
      const lineNo = i + 1;
      const line = lines[i];
      if (line.length === 0) continue;

      if (matchesDynamicEval(line)) {
        pushFinding({
          ruleId: "dynamic-code-eval",
          severity: "critical",
          path: filePath,
          line: lineNo,
          message:
            "Dynamic code evaluation ('eval' / 'new Function') is prohibited in capability bundles.",
        });
      }

      if (matchesChildProcessShell(line, hasChildProcessContext)) {
        pushFinding({
          ruleId: "child-process-shell-interpolation",
          severity: "critical",
          path: filePath,
          line: lineNo,
          message:
            "Raw child_process shell execution or command interpolation detected.",
        });
      }

      if (matchesProcessEnvBulkDump(line)) {
        pushFinding({
          ruleId: "process-env-bulk-dump",
          severity: "high",
          path: filePath,
          line: lineNo,
          message:
            "Bulk access or serialization of 'process.env' detected; read only declared envKeys.",
        });
      }

      if (matchesPathOrSymlinkTraversal(line)) {
        pushFinding({
          ruleId: "path-symlink-traversal",
          severity: "high",
          path: filePath,
          line: lineNo,
          message:
            "Symlink creation or parent directory traversal ('..') detected.",
        });
      }

      if (matchesUnpinnedLatestSpec(line)) {
        pushFinding({
          ruleId: "unpinned-latest-spec",
          severity: "medium",
          path: filePath,
          line: lineNo,
          message:
            "Unpinned 'latest' or wildcard version specifier detected; pin an immutable version or digest.",
        });
      }

      if (matchesRuntimeEnvTampering(line)) {
        pushFinding({
          ruleId: "runtime-env-tampering",
          severity: "critical",
          path: filePath,
          line: lineNo,
          message:
            "Runtime loader environment tampering ('LD_PRELOAD' / 'DYLD_INSERT_LIBRARIES' / 'NODE_OPTIONS') detected.",
        });
      }
    }
  }

  findings.sort((a, b) => {
    const byPath = compareCodePoint(a.path, b.path);
    if (byPath !== 0) return byPath;
    if (a.line !== b.line) return a.line - b.line;
    return compareCodePoint(a.ruleId, b.ruleId);
  });

  let rawScore = 0;
  for (const finding of findings) {
    rawScore += SEVERITY_SCORE_WEIGHT[finding.severity];
  }
  const riskScore = Math.min(100, rawScore);
  const safe = findings.every((f) => f.severity === "low");

  return {
    safe,
    riskScore,
    scannedFiles: files.length,
    totalBytes,
    findings,
  };
}

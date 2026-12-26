import { isObject } from "../join/orchestration-shared.util";

/**
 * MA-F2 · 上下游节点结构化上下文交接映射（纯函数：零 DI、零 IO）。
 *
 * 职责：
 * 1. 安全点路径解析与写入：显式拦截 `__proto__` / `constructor` / `prototype`
 *    与超深路径，所有属性读取均走 `Object.prototype.hasOwnProperty`；
 * 2. 构造下游节点的 `inputSnapshot`：默认附带 `upstreamResults` 汇总，并按边上
 *    声明的 `inputMapping` 将上游 `result` 或 `runContext` 字段映射到下游字段；
 * 3. 提供与运行时同源的 `validateInputMapping`，供图干跑校验复用，杜绝双口径漂移。
 */

export const MAX_MAPPING_PATH_DEPTH = 16;
const MAX_CLONE_DEPTH = 16;
const PATH_SEGMENT_RE = /^[A-Za-z0-9_$-]+$/;
const FORBIDDEN_SEGMENTS = new Set(["__proto__", "constructor", "prototype"]);
const RUN_CONTEXT_PREFIXES = new Set(["$run", "runContext", "context"]);
const UPSTREAM_PREFIXES = new Set(["upstream", "upstreamResults"]);

export interface UpstreamHandoffEntry {
  nodeId: string;
  nodeKey?: string;
  nodeRunId: string;
  branchKey?: string | null;
  result: Record<string, unknown> | null;
  /** 可选：该上游对应入边的字段映射（多入边汇合时逐边解析各自相对路径）。 */
  inputMapping?: Record<string, unknown> | null;
}

export interface BuildDownstreamInputSnapshotParams {
  upstreamResults: readonly UpstreamHandoffEntry[] | Record<string, unknown>;
  inputMapping?: Record<string, unknown> | null;
  runContext?: Record<string, unknown> | null;
}

export interface InputMappingValidationIssue {
  field: string;
  expression: string;
  reason: string;
}

interface LookupResult {
  found: boolean;
  value: unknown;
}

const NOT_FOUND: LookupResult = { found: false, value: undefined };

function hasOwn(target: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(target, key);
}

function normalizeExpressionText(raw: string): string {
  const trimmed = raw.trim();
  const unwrapped =
    trimmed.startsWith("{{") && trimmed.endsWith("}}")
      ? trimmed.slice(2, -2).trim()
      : trimmed;
  return unwrapped.startsWith("$.") ? unwrapped.slice(2) : unwrapped;
}

/**
 * 解析安全点路径；任何原型污染段、空段、非法字符或超深路径均返回 null。
 */
export function parseSafeDotPath(rawPath: string): string[] | null {
  if (typeof rawPath !== "string") return null;
  const normalized = normalizeExpressionText(rawPath);
  if (!normalized) return null;
  const segments = normalized.split(".");
  if (segments.length === 0 || segments.length > MAX_MAPPING_PATH_DEPTH) {
    return null;
  }
  for (const segment of segments) {
    if (!segment || FORBIDDEN_SEGMENTS.has(segment)) return null;
    if (!PATH_SEGMENT_RE.test(segment)) return null;
  }
  return segments;
}

function readSegmentsSafe(
  source: unknown,
  segments: readonly string[],
): LookupResult {
  let current: unknown = source;
  for (const segment of segments) {
    if (FORBIDDEN_SEGMENTS.has(segment)) return NOT_FOUND;
    if (Array.isArray(current)) {
      if (!/^\d+$/.test(segment)) return NOT_FOUND;
      const idx = Number(segment);
      if (!Number.isInteger(idx) || idx < 0 || idx >= current.length) {
        return NOT_FOUND;
      }
      current = current[idx];
      continue;
    }
    if (!isObject(current) || !hasOwn(current, segment)) return NOT_FOUND;
    current = current[segment];
  }
  return { found: true, value: current };
}

/** 安全点路径读取（缺失或非法路径返回 undefined，不触发原型链查找）。 */
export function readSafeDotPath(source: unknown, path: string): unknown {
  const segments = parseSafeDotPath(path);
  if (!segments) return undefined;
  const hit = readSegmentsSafe(source, segments);
  return hit.found ? hit.value : undefined;
}

function cloneJsonSafe(value: unknown, depth = 0): unknown {
  if (depth > MAX_CLONE_DEPTH || value === null || value === undefined) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => cloneJsonSafe(item, depth + 1));
  }
  if (!isObject(value)) return value;
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (FORBIDDEN_SEGMENTS.has(key)) continue;
    out[key] = cloneJsonSafe(entry, depth + 1);
  }
  return out;
}

function writeSegmentsSafe(
  target: Record<string, unknown>,
  segments: readonly string[],
  value: unknown,
): void {
  let cursor = target;
  for (let i = 0; i < segments.length - 1; i++) {
    const key = segments[i];
    if (FORBIDDEN_SEGMENTS.has(key)) return;
    const existing = hasOwn(cursor, key) ? cursor[key] : undefined;
    if (!isObject(existing)) {
      const next: Record<string, unknown> = {};
      cursor[key] = next;
      cursor = next;
    } else {
      cursor = existing;
    }
  }
  const leaf = segments[segments.length - 1];
  if (FORBIDDEN_SEGMENTS.has(leaf)) return;
  cursor[leaf] = cloneJsonSafe(value);
}

interface ParsedRule {
  kind: "path" | "literal";
  path?: string;
  hasDefault?: boolean;
  defaultValue?: unknown;
  literalValue?: unknown;
}

function parseRule(rule: unknown): ParsedRule | null {
  if (typeof rule === "string") {
    return { kind: "path", path: rule };
  }
  if (!isObject(rule)) return null;
  if (hasOwn(rule, "literal")) {
    return { kind: "literal", literalValue: rule.literal };
  }
  const sourcePath =
    typeof rule.path === "string"
      ? rule.path
      : typeof rule.from === "string"
        ? rule.from
        : null;
  if (sourcePath === null) return null;
  return {
    kind: "path",
    path: sourcePath,
    hasDefault: hasOwn(rule, "default"),
    defaultValue: rule.default,
  };
}

/**
 * 校验单条边的 `inputMapping` 合法性（干跑校验与运行时同源）。
 * null / undefined / 空对象视为合法无映射。
 */
export function validateInputMapping(
  mapping: unknown,
): InputMappingValidationIssue[] {
  if (mapping === null || mapping === undefined) return [];
  if (!isObject(mapping)) {
    return [
      {
        field: "",
        expression: String(mapping),
        reason: "inputMapping 必须是 JSON 对象",
      },
    ];
  }
  const issues: InputMappingValidationIssue[] = [];
  for (const [targetField, rawRule] of Object.entries(mapping)) {
    if (!parseSafeDotPath(targetField)) {
      issues.push({
        field: targetField,
        expression: targetField,
        reason: "目标字段路径非法或包含受限原型键",
      });
      continue;
    }
    const parsed = parseRule(rawRule);
    if (!parsed) {
      issues.push({
        field: targetField,
        expression: String(rawRule),
        reason: "映射规则必须是点路径字符串，或含 path/from/literal 键的对象",
      });
      continue;
    }
    if (parsed.kind === "path" && !parseSafeDotPath(parsed.path ?? "")) {
      issues.push({
        field: targetField,
        expression: parsed.path ?? "",
        reason: "源路径表达式非法、超深或包含受限原型键",
      });
    }
  }
  return issues;
}

interface LookupScope {
  primaryResult: Record<string, unknown> | null;
  upstreamSummary: Record<string, unknown>;
  upstreamRawByKey: Record<string, Record<string, unknown>>;
  runContext: Record<string, unknown>;
}

function lookupInUpstream(
  scope: LookupScope,
  segments: readonly string[],
): LookupResult {
  const direct = readSegmentsSafe(scope.upstreamSummary, segments);
  if (direct.found) return direct;
  if (segments.length >= 2) {
    const [nodeRef, ...rest] = segments;
    if (hasOwn(scope.upstreamRawByKey, nodeRef)) {
      const fromRaw = readSegmentsSafe(scope.upstreamRawByKey[nodeRef], rest);
      if (fromRaw.found) return fromRaw;
    }
  }
  return NOT_FOUND;
}

function resolveMappingPath(
  scope: LookupScope,
  segments: readonly string[],
): LookupResult {
  const [head, ...tail] = segments;
  if (RUN_CONTEXT_PREFIXES.has(head) && tail.length > 0) {
    return readSegmentsSafe(scope.runContext, tail);
  }
  if (UPSTREAM_PREFIXES.has(head) && tail.length > 0) {
    return lookupInUpstream(scope, tail);
  }
  if (head === "result" && tail.length > 0) {
    if (scope.primaryResult) {
      const primaryHit = readSegmentsSafe(scope.primaryResult, tail);
      if (primaryHit.found) return primaryHit;
    }
    const direct = lookupInUpstream(scope, segments);
    return direct.found ? direct : lookupInUpstream(scope, tail);
  }
  if (scope.primaryResult) {
    const primaryHit = readSegmentsSafe(scope.primaryResult, segments);
    if (primaryHit.found) return primaryHit;
  }
  return lookupInUpstream(scope, segments);
}

function applyMappingRules(
  target: Record<string, unknown>,
  mapping: Record<string, unknown> | null | undefined,
  scope: LookupScope,
): void {
  if (!isObject(mapping)) return;
  for (const [targetField, rawRule] of Object.entries(mapping)) {
    const targetSegments = parseSafeDotPath(targetField);
    const parsed = parseRule(rawRule);
    if (!targetSegments || !parsed) continue;
    if (parsed.kind === "literal") {
      writeSegmentsSafe(target, targetSegments, parsed.literalValue);
      continue;
    }
    const sourceSegments = parseSafeDotPath(parsed.path ?? "");
    if (!sourceSegments) continue;
    const hit = resolveMappingPath(scope, sourceSegments);
    if (hit.found && hit.value !== undefined) {
      writeSegmentsSafe(target, targetSegments, hit.value);
    } else if (parsed.hasDefault) {
      writeSegmentsSafe(target, targetSegments, parsed.defaultValue);
    }
  }
}

function normalizeUpstreamInputs(
  input: readonly UpstreamHandoffEntry[] | Record<string, unknown>,
): {
  entries: UpstreamHandoffEntry[];
  summary: Record<string, unknown>;
  rawByKey: Record<string, Record<string, unknown>>;
} {
  const summary: Record<string, unknown> = {};
  const rawByKey: Record<string, Record<string, unknown>> = {};
  if (Array.isArray(input)) {
    const entries: UpstreamHandoffEntry[] = [];
    for (const item of input) {
      if (!item || !item.nodeId) continue;
      entries.push(item);
      const key = (item.nodeKey?.trim() || item.nodeId).trim();
      const safeResult = isObject(item.result)
        ? (cloneJsonSafe(item.result) as Record<string, unknown>)
        : {};
      if (!FORBIDDEN_SEGMENTS.has(key)) {
        summary[key] = {
          nodeId: item.nodeId,
          nodeKey: key,
          nodeRunId: item.nodeRunId,
          branchKey: item.branchKey ?? null,
          result: safeResult,
        };
        rawByKey[key] = safeResult;
      }
      if (!FORBIDDEN_SEGMENTS.has(item.nodeId)) {
        rawByKey[item.nodeId] = safeResult;
      }
    }
    return { entries, summary, rawByKey };
  }
  if (isObject(input)) {
    for (const [key, val] of Object.entries(input)) {
      if (FORBIDDEN_SEGMENTS.has(key)) continue;
      const cloned = cloneJsonSafe(val);
      summary[key] = cloned;
      if (isObject(cloned)) {
        rawByKey[key] = isObject(cloned.result)
          ? (cloned.result as Record<string, unknown>)
          : cloned;
      }
    }
  }
  return { entries: [], summary, rawByKey };
}

/**
 * 构造下游节点 `inputSnapshot`：
 * - 默认附带 `upstreamResults` 汇总（保证下游数字员工天然拿到上游产出）；
 * - 逐边应用入边 `inputMapping` 及顶层 `inputMapping`；
 * - 全程安全点路径读写，阻断原型链污染。
 */
export function buildDownstreamInputSnapshot(
  params: BuildDownstreamInputSnapshotParams,
): Record<string, unknown> {
  const runContext = isObject(params.runContext)
    ? (cloneJsonSafe(params.runContext) as Record<string, unknown>)
    : {};
  const { entries, summary, rawByKey } = normalizeUpstreamInputs(
    params.upstreamResults,
  );
  const snapshot: Record<string, unknown> = {
    upstreamResults: summary,
  };

  for (const entry of entries) {
    if (!isObject(entry.inputMapping)) continue;
    applyMappingRules(snapshot, entry.inputMapping, {
      primaryResult: isObject(entry.result) ? entry.result : null,
      upstreamSummary: summary,
      upstreamRawByKey: rawByKey,
      runContext,
    });
  }

  const summaryKeys = Object.keys(summary);
  const rawKeys = Object.keys(rawByKey);
  const defaultPrimary =
    entries.length > 0
      ? isObject(entries[entries.length - 1].result)
        ? entries[entries.length - 1].result
        : null
      : summaryKeys.length === 1 && rawKeys.length === 1
        ? rawByKey[rawKeys[0]]
        : summaryKeys.length > 0 && rawKeys.length < summaryKeys.length
          ? summary
          : null;

  applyMappingRules(snapshot, params.inputMapping, {
    primaryResult: defaultPrimary,
    upstreamSummary: summary,
    upstreamRawByKey: rawByKey,
    runContext,
  });

  return snapshot;
}

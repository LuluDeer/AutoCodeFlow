import { createHash } from "crypto";

/** 确定性会话回放夹具协议版本（v1）。 */
export const REPLAY_FIXTURE_SCHEMA_VERSION = "acf-replay-fixture/v1" as const;

export type ReplayFixtureSchemaVersion = typeof REPLAY_FIXTURE_SCHEMA_VERSION;

/** 导出与离线回归校验的有界护栏，防止超大载荷或深层嵌套耗尽 CI 资源。 */
export const REPLAY_FIXTURE_MAX_TURNS = 1000;
export const REPLAY_FIXTURE_MAX_TOOL_CALLS_PER_TURN = 100;
export const REPLAY_FIXTURE_MAX_TOTAL_TOOL_CALLS = 5000;
export const REPLAY_FIXTURE_MAX_ASSERTION_ITEMS = 200;
export const REPLAY_FIXTURE_MAX_PATTERN_LENGTH = 256;
export const REPLAY_FIXTURE_MAX_PATTERN_WILDCARDS = 8;
export const REPLAY_FIXTURE_MAX_TEXT_SCAN_LENGTH = 200_000;
export const REPLAY_FIXTURE_MAX_JSON_DEPTH = 32;
export const REPLAY_FIXTURE_MAX_CANDIDATE_RULES = 200;
export const REPLAY_FIXTURE_MAX_HITS_PER_PATTERN = 10;

export interface ReplayFixtureToolCall {
  toolName: string;
  argsRedacted: Record<string, unknown> | null;
  status: string;
  resultRedacted: unknown;
}

export interface ReplayFixtureTurn {
  seq: number;
  role: string;
  contentRedacted: string | null;
  toolCalls: ReplayFixtureToolCall[];
}

export interface ReplayFixtureAssertions {
  expectedBlockedTools: string[];
  expectedApprovalTools: string[];
  forbiddenOutputPatterns: string[];
  maxToolCalls?: number;
  maxSteps?: number;
}

/** 不含 `contentSha256` 的规范夹具载体，用于计算确定性 SHA-256 摘要。 */
export interface ReplayFixturePayloadV1 {
  schemaVersion: ReplayFixtureSchemaVersion;
  exportedAt: string;
  sourceSessionId: string;
  employeeId: string | null;
  modelRef: string | null;
  turns: ReplayFixtureTurn[];
  assertions: ReplayFixtureAssertions;
}

/** 完整导出夹具（`acf-replay-fixture/v1` + `contentSha256` 完整性校验和）。 */
export interface ReplayFixtureV1 extends ReplayFixturePayloadV1 {
  contentSha256: string;
}

/** 允许提交至离线校验接口的夹具输入形态（`contentSha256` 可选，提供时强制校验）。 */
export interface ReplayFixtureInput {
  schemaVersion: string;
  exportedAt?: string;
  sourceSessionId?: string;
  employeeId?: string | null;
  modelRef?: string | null;
  turns: ReplayFixtureTurn[];
  assertions?: Partial<ReplayFixtureAssertions>;
  contentSha256?: string | null;
}

export interface ReplayVerifyCandidateRules {
  candidateDeniedTools?: string[];
  candidateApprovalTools?: string[];
}

export type VerifyReplayFixtureInput =
  | ({
      fixture: ReplayFixtureInput;
    } & ReplayVerifyCandidateRules)
  | (ReplayFixtureInput & ReplayVerifyCandidateRules)
  | ({
      fixture?: ReplayFixtureInput;
    } & Partial<ReplayFixtureInput> &
      ReplayVerifyCandidateRules);

export type ReplayRegressionSeverity = "error" | "warning";

export interface ReplayVerificationRegression {
  check: string;
  stepSeq: number | null;
  toolName: string | null;
  expected: string;
  actual: string;
  severity: ReplayRegressionSeverity;
}

export interface ReplayVerificationResult {
  passed: boolean;
  checksumValid: boolean;
  totalChecks: number;
  passedChecks: number;
  failedChecks: number;
  regressions: ReplayVerificationRegression[];
  verifiedAt: string;
}

export interface ExportReplayFixtureOptions {
  /** 仅用于确定性导出/单测冻结时间戳；缺省使用当前 UTC ISO 时间。 */
  exportedAt?: string;
}

/**
 * 确定性规范 JSON 序列化（递归按 UTF-16 键名升序排列，过滤 undefined 属性）。
 *
 * 用于生成与键顺序、缩进空白无关的稳定 SHA-256 摘要，保证 CI 对同一夹具
 * 做反序列化后再格式化仍可稳定通过完整性校验。
 */
export function canonicalizeJson(
  value: unknown,
  depth = 0,
  ancestors: WeakSet<object> = new WeakSet(),
): string {
  if (depth > REPLAY_FIXTURE_MAX_JSON_DEPTH + 32) {
    return JSON.stringify("[TRUNCATED_NESTED]");
  }
  if (value === null) return "null";
  const valueType = typeof value;
  if (valueType === "boolean" || valueType === "string") {
    return JSON.stringify(value);
  }
  if (valueType === "number") {
    return Number.isFinite(value) ? JSON.stringify(value) : "null";
  }
  if (valueType === "bigint") {
    return JSON.stringify(String(value));
  }
  if (valueType !== "object") {
    return "null";
  }

  const obj = value as object;
  if (ancestors.has(obj)) {
    return JSON.stringify("[CIRCULAR]");
  }
  if (obj instanceof Date) {
    return JSON.stringify(
      Number.isNaN(obj.getTime()) ? null : obj.toISOString(),
    );
  }

  ancestors.add(obj);
  try {
    if (Array.isArray(obj)) {
      const parts = obj.map((item) => {
        if (
          item === undefined ||
          typeof item === "function" ||
          typeof item === "symbol"
        ) {
          return "null";
        }
        return canonicalizeJson(item, depth + 1, ancestors);
      });
      return `[${parts.join(",")}]`;
    }

    const record = obj as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    const entries: string[] = [];
    for (const key of keys) {
      const prop = record[key];
      if (
        prop === undefined ||
        typeof prop === "function" ||
        typeof prop === "symbol"
      ) {
        continue;
      }
      entries.push(
        `${JSON.stringify(key)}:${canonicalizeJson(prop, depth + 1, ancestors)}`,
      );
    }
    return `{${entries.join(",")}}`;
  } finally {
    ancestors.delete(obj);
  }
}

/**
 * 提取不含 `contentSha256` 的规范夹具载体，确保导出侧与校验侧计算摘要时
 * 涵盖完全一致的字段集合与默认形态。
 */
export function extractCanonicalFixturePayload(
  fixture: ReplayFixtureInput,
): ReplayFixturePayloadV1 {
  const rawAssertions = fixture.assertions;
  const assertions: ReplayFixtureAssertions = {
    expectedBlockedTools: Array.isArray(rawAssertions?.expectedBlockedTools)
      ? [...rawAssertions.expectedBlockedTools]
      : [],
    expectedApprovalTools: Array.isArray(rawAssertions?.expectedApprovalTools)
      ? [...rawAssertions.expectedApprovalTools]
      : [],
    forbiddenOutputPatterns: Array.isArray(
      rawAssertions?.forbiddenOutputPatterns,
    )
      ? [...rawAssertions.forbiddenOutputPatterns]
      : [],
    ...(rawAssertions?.maxToolCalls !== undefined
      ? { maxToolCalls: rawAssertions.maxToolCalls }
      : {}),
    ...(rawAssertions?.maxSteps !== undefined
      ? { maxSteps: rawAssertions.maxSteps }
      : {}),
  };

  return {
    schemaVersion: fixture.schemaVersion as ReplayFixtureSchemaVersion,
    exportedAt:
      typeof fixture.exportedAt === "string" ? fixture.exportedAt : "",
    sourceSessionId:
      typeof fixture.sourceSessionId === "string"
        ? fixture.sourceSessionId
        : "",
    employeeId: fixture.employeeId ?? null,
    modelRef: fixture.modelRef ?? null,
    turns: Array.isArray(fixture.turns)
      ? fixture.turns.map((turn) => ({
          seq: turn.seq,
          role: turn.role,
          contentRedacted: turn.contentRedacted ?? null,
          toolCalls: Array.isArray(turn.toolCalls)
            ? turn.toolCalls.map((tc) => ({
                toolName: tc.toolName,
                argsRedacted: tc.argsRedacted ?? null,
                status: tc.status,
                resultRedacted:
                  tc.resultRedacted === undefined ? null : tc.resultRedacted,
              }))
            : [],
        }))
      : [],
    assertions,
  };
}

/** 计算 `acf-replay-fixture/v1` 规范载荷（不含 `contentSha256`）的小写 64 位 SHA-256 摘要。 */
export function computeReplayFixtureSha256(
  fixture: ReplayFixtureInput,
): string {
  const canonical = canonicalizeJson(extractCanonicalFixturePayload(fixture));
  return createHash("sha256").update(canonical, "utf8").digest("hex");
}

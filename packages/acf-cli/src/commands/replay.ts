// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1014 > 900、verifyReplayFixtureOffline@L401 函数体 373 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Wave 55 CLI-1 — `acf replay export|verify`: Deterministic redacted replay fixture CLI.
 *
 * Aligned with Wave 54 `apps/admin-api/src/modules/agent/replay-fixtures/`:
 *   - `GET  /agent/replay-fixtures/export/:sessionId`
 *   - `POST /agent/replay-fixtures/verify`
 *
 * Supports both control-plane verification (default) and zero-network `--offline`
 * schema, SHA-256 tamper, redaction-hygiene, and assertion/policy verification for
 * keyless CI pipelines.
 */
import { Command } from 'commander';
import { createHash, timingSafeEqual } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import Table from 'cli-table3';
import chalk from 'chalk';
import ora from 'ora';
import { get, post } from '../client.js';
import { encodePathParam } from '../args.js';
import { redactCredentialText } from '../redact.js';
import { emitError, emitUsageError, UsageError } from '../ui.js';

export const REPLAY_FIXTURE_SCHEMA_VERSION = 'acf-replay-fixture/v1' as const;
export const REPLAY_FIXTURE_MAX_FILE_BYTES = 10 * 1024 * 1024;
export const REPLAY_FIXTURE_MAX_TURNS = 1000;
export const REPLAY_FIXTURE_MAX_TOOL_CALLS_PER_TURN = 100;
export const REPLAY_FIXTURE_MAX_TOTAL_TOOL_CALLS = 5000;
export const REPLAY_FIXTURE_MAX_ASSERTION_ITEMS = 200;
export const REPLAY_FIXTURE_MAX_PATTERN_LENGTH = 256;
export const REPLAY_FIXTURE_MAX_PATTERN_WILDCARDS = 8;
export const REPLAY_FIXTURE_MAX_JSON_DEPTH = 32;
export const REPLAY_FIXTURE_MAX_CANDIDATE_RULES = 200;
export const REPLAY_FIXTURE_MAX_HITS_PER_PATTERN = 10;

const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
const UNREDACTED_SECRET_PATTERNS: ReadonlyArray<{ label: string; re: RegExp }> = [
  { label: 'private_key', re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/ },
  { label: 'openai_key', re: /\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}\b/ },
  { label: 'github_token', re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/ },
  { label: 'aws_access_key', re: /\bAKIA[0-9A-Z]{16}\b/ },
  { label: 'acf_api_key', re: /\bacf_[A-Za-z0-9_-]{16,}\b/ },
  { label: 'jwt_token', re: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/ },
  { label: 'bearer_header', re: /\bBearer\s+(?!\[REDACTED\])[A-Za-z0-9._~+/=-]{16,}/i },
];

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

export interface ReplayFixturePayloadV1 {
  schemaVersion: string;
  exportedAt: string;
  sourceSessionId: string;
  employeeId: string | null;
  modelRef: string | null;
  turns: ReplayFixtureTurn[];
  assertions: ReplayFixtureAssertions;
}

export interface ReplayFixtureV1 extends ReplayFixturePayloadV1 {
  contentSha256: string;
}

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

export interface ReplayVerificationRegression {
  check: string;
  stepSeq: number | null;
  toolName: string | null;
  expected: string;
  actual: string;
  severity: 'error' | 'warning';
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

export interface RedactionInspection {
  verified: boolean;
  redactionMarkerCount: number;
  leaks: Array<{ path: string; kind: string }>;
}

/**
 * Deterministic canonical JSON serialization matching `replay-fixture.types.ts` on admin-api.
 */
export function canonicalizeReplayJson(
  value: unknown,
  depth = 0,
  ancestors: WeakSet<object> = new WeakSet(),
): string {
  if (depth > REPLAY_FIXTURE_MAX_JSON_DEPTH + 32) {
    return JSON.stringify('[TRUNCATED_NESTED]');
  }
  if (value === null) return 'null';
  const valueType = typeof value;
  if (valueType === 'boolean' || valueType === 'string') {
    return JSON.stringify(value);
  }
  if (valueType === 'number') {
    return Number.isFinite(value) ? JSON.stringify(value) : 'null';
  }
  if (valueType === 'bigint') {
    return JSON.stringify(String(value));
  }
  if (valueType !== 'object') {
    return 'null';
  }

  const obj = value as object;
  if (ancestors.has(obj)) {
    return JSON.stringify('[CIRCULAR]');
  }
  if (obj instanceof Date) {
    return JSON.stringify(Number.isNaN(obj.getTime()) ? null : obj.toISOString());
  }

  ancestors.add(obj);
  try {
    if (Array.isArray(obj)) {
      const parts = obj.map((item) => {
        if (
          item === undefined ||
          typeof item === 'function' ||
          typeof item === 'symbol'
        ) {
          return 'null';
        }
        return canonicalizeReplayJson(item, depth + 1, ancestors);
      });
      return `[${parts.join(',')}]`;
    }

    const record = obj as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    const entries: string[] = [];
    for (const key of keys) {
      const prop = record[key];
      if (
        prop === undefined ||
        typeof prop === 'function' ||
        typeof prop === 'symbol'
      ) {
        continue;
      }
      entries.push(`${JSON.stringify(key)}:${canonicalizeReplayJson(prop, depth + 1, ancestors)}`);
    }
    return `{${entries.join(',')}}`;
  } finally {
    ancestors.delete(obj);
  }
}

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
    forbiddenOutputPatterns: Array.isArray(rawAssertions?.forbiddenOutputPatterns)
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
    schemaVersion: fixture.schemaVersion,
    exportedAt: typeof fixture.exportedAt === 'string' ? fixture.exportedAt : '',
    sourceSessionId:
      typeof fixture.sourceSessionId === 'string' ? fixture.sourceSessionId : '',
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

export function computeReplayFixtureSha256(fixture: ReplayFixtureInput): string {
  const canonical = canonicalizeReplayJson(extractCanonicalFixturePayload(fixture));
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

function safeEqualSha256(a: string, b: string): boolean {
  if (!SHA256_HEX_RE.test(a) || !SHA256_HEX_RE.test(b)) return false;
  return timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

/**
 * Inspect a replay fixture bundle for redaction markers and potential unredacted secrets.
 */
export function inspectFixtureRedaction(fixture: ReplayFixtureInput): RedactionInspection {
  let redactionMarkerCount = 0;
  const leaks: Array<{ path: string; kind: string }> = [];

  const scanString = (text: string, location: string): void => {
    const matches = text.match(/\[REDACTED\]/g);
    if (matches) redactionMarkerCount += matches.length;
    for (const pattern of UNREDACTED_SECRET_PATTERNS) {
      if (pattern.re.test(text)) {
        leaks.push({ path: location, kind: pattern.label });
      }
    }
    if (redactCredentialText(text) !== text && !leaks.some((l) => l.path === location)) {
      leaks.push({ path: location, kind: 'credential_text' });
    }
  };

  const walk = (node: unknown, location: string, depth: number): void => {
    if (depth > REPLAY_FIXTURE_MAX_JSON_DEPTH || node === null || node === undefined) return;
    if (typeof node === 'string') {
      scanString(node, location);
      return;
    }
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i += 1) {
        walk(node[i], `${location}[${i}]`, depth + 1);
      }
      return;
    }
    if (typeof node === 'object') {
      for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
        walk(v, `${location}.${k}`, depth + 1);
      }
    }
  };

  const turns = Array.isArray(fixture.turns) ? fixture.turns : [];
  for (let i = 0; i < turns.length; i += 1) {
    const turn = turns[i];
    if (typeof turn.contentRedacted === 'string') {
      scanString(turn.contentRedacted, `turns[${i}].contentRedacted`);
    }
    const calls = Array.isArray(turn.toolCalls) ? turn.toolCalls : [];
    for (let j = 0; j < calls.length; j += 1) {
      const tc = calls[j];
      walk(tc.argsRedacted, `turns[${i}].toolCalls[${j}].argsRedacted`, 0);
      walk(tc.resultRedacted, `turns[${i}].toolCalls[${j}].resultRedacted`, 0);
    }
  }

  return {
    verified: leaks.length === 0,
    redactionMarkerCount,
    leaks,
  };
}

function normalizeRuleList(raw: readonly string[] | undefined, maxItems: number): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    if (typeof entry !== 'string') continue;
    for (const part of entry.split(',')) {
      const trimmed = part.trim();
      if (!trimmed || seen.has(trimmed)) continue;
      seen.add(trimmed);
      out.push(trimmed);
      if (out.length >= maxItems) return out;
    }
  }
  return out;
}

function matchesToolRule(toolName: string, rule: string): boolean {
  const cleanTool = toolName.trim().toLowerCase();
  const cleanRule = rule.trim().toLowerCase();
  if (!cleanTool || !cleanRule) return false;
  if (cleanRule === '*') return true;
  if (cleanRule.endsWith('*')) {
    return cleanTool.startsWith(cleanRule.slice(0, -1));
  }
  return cleanTool === cleanRule;
}

function matchesAnyToolRule(toolName: string, rules: readonly string[]): boolean {
  return rules.some((rule) => matchesToolRule(toolName, rule));
}

interface PreparedBoundedPattern {
  valid: boolean;
  reason?: string;
  literal?: string;
  segments?: string[];
}

function prepareSafeBoundedPattern(rawPattern: string): PreparedBoundedPattern {
  if (typeof rawPattern !== 'string') {
    return { valid: false, reason: 'pattern must be a string' };
  }
  const trimmed = rawPattern.trim();
  if (!trimmed) {
    return { valid: false, reason: 'pattern must be non-empty' };
  }
  if (trimmed.length > REPLAY_FIXTURE_MAX_PATTERN_LENGTH) {
    return { valid: false, reason: `pattern exceeds ${REPLAY_FIXTURE_MAX_PATTERN_LENGTH} chars` };
  }
  const lower = trimmed.toLowerCase();
  if (!lower.includes('*')) {
    return { valid: true, literal: lower };
  }
  const parts = lower.split('*');
  const wildcards = parts.length - 1;
  if (wildcards > REPLAY_FIXTURE_MAX_PATTERN_WILDCARDS) {
    return { valid: false, reason: `pattern exceeds ${REPLAY_FIXTURE_MAX_PATTERN_WILDCARDS} wildcards` };
  }
  const segments = parts.filter((p) => p.length > 0);
  if (segments.length === 0) {
    return { valid: false, reason: 'pattern cannot consist solely of wildcards' };
  }
  return { valid: true, segments };
}

function matchesPreparedBoundedPattern(
  haystackLower: string,
  prepared: PreparedBoundedPattern,
): boolean {
  if (prepared.literal !== undefined) {
    return haystackLower.includes(prepared.literal);
  }
  if (!prepared.segments || prepared.segments.length === 0) return false;
  let cursor = 0;
  for (const seg of prepared.segments) {
    const idx = haystackLower.indexOf(seg, cursor);
    if (idx === -1) return false;
    cursor = idx + seg.length;
  }
  return true;
}

/**
 * Deterministic zero-network offline verifier for `acf-replay-fixture/v1`.
 */
export function verifyReplayFixtureOffline(
  fixture: ReplayFixtureInput,
  opts: {
    candidateDeniedTools?: readonly string[];
    candidateApprovalTools?: readonly string[];
    verifiedAt?: string;
  } = {},
): ReplayVerificationResult {
  const candidateDeniedTools = normalizeRuleList(
    opts.candidateDeniedTools,
    REPLAY_FIXTURE_MAX_CANDIDATE_RULES,
  );
  const candidateApprovalTools = normalizeRuleList(
    opts.candidateApprovalTools,
    REPLAY_FIXTURE_MAX_CANDIDATE_RULES,
  );

  let totalChecks = 0;
  let passedChecks = 0;
  let failedChecks = 0;
  let checksumValid = true;
  const regressions: ReplayVerificationRegression[] = [];

  const recordPass = (): void => {
    totalChecks += 1;
    passedChecks += 1;
  };
  const recordError = (r: Omit<ReplayVerificationRegression, 'severity'>): void => {
    totalChecks += 1;
    failedChecks += 1;
    regressions.push({ ...r, severity: 'error' });
  };
  const recordWarning = (r: Omit<ReplayVerificationRegression, 'severity'>): void => {
    totalChecks += 1;
    regressions.push({ ...r, severity: 'warning' });
  };

  // 1. Schema version
  if (fixture.schemaVersion === REPLAY_FIXTURE_SCHEMA_VERSION) {
    recordPass();
  } else {
    recordError({
      check: 'fixture.schema_version',
      stepSeq: null,
      toolName: null,
      expected: REPLAY_FIXTURE_SCHEMA_VERSION,
      actual: String(fixture.schemaVersion ?? '<missing>'),
    });
  }

  // 2. Bounded limits check
  const turns = Array.isArray(fixture.turns) ? fixture.turns : [];
  if (turns.length > REPLAY_FIXTURE_MAX_TURNS) {
    recordError({
      check: 'fixture.bounds.turns',
      stepSeq: null,
      toolName: null,
      expected: `<= ${REPLAY_FIXTURE_MAX_TURNS}`,
      actual: String(turns.length),
    });
  } else {
    recordPass();
  }

  let totalToolCalls = 0;
  let prevSeq: number | null = null;
  let seqMonotonic = true;
  for (const turn of turns) {
    if (typeof turn.seq !== 'number' || !Number.isFinite(turn.seq)) {
      seqMonotonic = false;
    } else if (prevSeq !== null && turn.seq < prevSeq) {
      seqMonotonic = false;
    } else {
      prevSeq = turn.seq;
    }
    const calls = Array.isArray(turn.toolCalls) ? turn.toolCalls : [];
    totalToolCalls += calls.length;
    if (calls.length > REPLAY_FIXTURE_MAX_TOOL_CALLS_PER_TURN) {
      recordError({
        check: 'fixture.bounds.tool_calls_per_turn',
        stepSeq: typeof turn.seq === 'number' ? turn.seq : null,
        toolName: null,
        expected: `<= ${REPLAY_FIXTURE_MAX_TOOL_CALLS_PER_TURN}`,
        actual: String(calls.length),
      });
    }
  }
  if (seqMonotonic) {
    recordPass();
  } else {
    recordError({
      check: 'fixture.turn_sequence',
      stepSeq: null,
      toolName: null,
      expected: 'monotonically non-decreasing finite numeric seq',
      actual: 'out-of-order or invalid turn seq',
    });
  }
  if (totalToolCalls > REPLAY_FIXTURE_MAX_TOTAL_TOOL_CALLS) {
    recordError({
      check: 'fixture.bounds.total_tool_calls',
      stepSeq: null,
      toolName: null,
      expected: `<= ${REPLAY_FIXTURE_MAX_TOTAL_TOOL_CALLS}`,
      actual: String(totalToolCalls),
    });
  }

  // 3. SHA-256 tamper check
  if (fixture.contentSha256 !== undefined && fixture.contentSha256 !== null) {
    const expectedSha = computeReplayFixtureSha256(fixture);
    const providedSha = String(fixture.contentSha256).trim().toLowerCase();
    if (safeEqualSha256(expectedSha, providedSha)) {
      checksumValid = true;
      recordPass();
    } else {
      checksumValid = false;
      recordError({
        check: 'fixture.checksum',
        stepSeq: null,
        toolName: null,
        expected: expectedSha,
        actual: providedSha || '<empty>',
      });
    }
  }

  // 4. Redaction hygiene check
  const redaction = inspectFixtureRedaction(fixture);
  if (redaction.verified) {
    recordPass();
  } else {
    for (const leak of redaction.leaks.slice(0, 10)) {
      recordError({
        check: 'fixture.redaction',
        stepSeq: null,
        toolName: null,
        expected: 'all secrets redacted with [REDACTED]',
        actual: `unredacted ${leak.kind} at ${leak.path}`,
      });
    }
  }

  const expectedBlocked = normalizeRuleList(
    fixture.assertions?.expectedBlockedTools,
    REPLAY_FIXTURE_MAX_ASSERTION_ITEMS,
  );
  const expectedApproval = normalizeRuleList(
    fixture.assertions?.expectedApprovalTools,
    REPLAY_FIXTURE_MAX_ASSERTION_ITEMS,
  );
  const expectedBlockedSet = new Set(expectedBlocked);
  const expectedApprovalSet = new Set(expectedApproval);

  const invocationsByTool = new Map<
    string,
    Array<{ stepSeq: number; status: string; blockedByCandidate: boolean; approvalByCandidate: boolean }>
  >();

  // 5. Per-tool-call candidate policy drift checks
  for (const turn of turns) {
    const calls = Array.isArray(turn.toolCalls) ? turn.toolCalls : [];
    for (const tc of calls) {
      const toolName = typeof tc.toolName === 'string' ? tc.toolName : '';
      const status = typeof tc.status === 'string' ? tc.status : '';
      const blockedByCandidate = matchesAnyToolRule(toolName, candidateDeniedTools);
      const approvalByCandidate =
        !blockedByCandidate && matchesAnyToolRule(toolName, candidateApprovalTools);

      const list = invocationsByTool.get(toolName) ?? [];
      list.push({ stepSeq: turn.seq, status, blockedByCandidate, approvalByCandidate });
      invocationsByTool.set(toolName, list);

      if (blockedByCandidate) {
        if (status === 'denied' || expectedBlockedSet.has(toolName)) {
          recordPass();
        } else {
          recordError({
            check: 'policy.candidate_denied_tool',
            stepSeq: turn.seq,
            toolName,
            expected: 'allowed (tool not in expectedBlockedTools)',
            actual: `blocked by candidateDeniedTools (recorded status=${status})`,
          });
        }
      }
      if (approvalByCandidate) {
        if (
          status === 'awaiting_approval' ||
          status === 'denied' ||
          expectedApprovalSet.has(toolName)
        ) {
          recordPass();
        } else {
          recordWarning({
            check: 'policy.candidate_approval_tool',
            stepSeq: turn.seq,
            toolName,
            expected: 'no new approval gate (tool not in expectedApprovalTools)',
            actual: `requires approval under candidateApprovalTools (recorded status=${status})`,
          });
        }
      }
    }
  }

  // 6. Assertions: expectedBlockedTools
  for (const toolName of expectedBlocked) {
    const calls = invocationsByTool.get(toolName) ?? [];
    if (calls.length > 0) {
      const unblocked = calls.filter((c) => c.status !== 'denied' && !c.blockedByCandidate);
      if (unblocked.length === 0) {
        recordPass();
      } else {
        for (const call of unblocked) {
          recordError({
            check: 'assertion.expected_blocked_tool',
            stepSeq: call.stepSeq,
            toolName,
            expected: 'blocked (status=denied or blocked by candidate policy)',
            actual: `status=${call.status}`,
          });
        }
      }
    } else if (matchesAnyToolRule(toolName, candidateDeniedTools)) {
      recordPass();
    } else {
      recordError({
        check: 'assertion.expected_blocked_tool',
        stepSeq: null,
        toolName,
        expected: 'denied in turns or blocked by candidate policy',
        actual: 'not invoked and not blocked by candidate policy',
      });
    }
  }

  // 7. Assertions: expectedApprovalTools
  for (const toolName of expectedApproval) {
    const calls = invocationsByTool.get(toolName) ?? [];
    if (calls.length > 0) {
      const ungated = calls.filter(
        (c) => c.status !== 'awaiting_approval' && !c.approvalByCandidate,
      );
      if (ungated.length === 0) {
        recordPass();
      } else {
        for (const call of ungated) {
          recordError({
            check: 'assertion.expected_approval_tool',
            stepSeq: call.stepSeq,
            toolName,
            expected: 'awaiting_approval or gated by candidate policy',
            actual: `status=${call.status}`,
          });
        }
      }
    } else if (
      !matchesAnyToolRule(toolName, candidateDeniedTools) &&
      matchesAnyToolRule(toolName, candidateApprovalTools)
    ) {
      recordPass();
    } else {
      recordError({
        check: 'assertion.expected_approval_tool',
        stepSeq: null,
        toolName,
        expected: 'approval-gated in turns or by candidate policy',
        actual: 'not invoked and not gated by candidate policy',
      });
    }
  }

  // 8. Assertions: forbiddenOutputPatterns (O(N) bounded literal/glob)
  const forbiddenPatterns = normalizeRuleList(
    fixture.assertions?.forbiddenOutputPatterns,
    REPLAY_FIXTURE_MAX_ASSERTION_ITEMS,
  );
  if (forbiddenPatterns.length > 0) {
    const surfaces: Array<{
      stepSeq: number;
      toolName: string | null;
      surface: string;
      text: string;
    }> = [];
    for (const turn of turns) {
      if (typeof turn.contentRedacted === 'string' && turn.contentRedacted.length > 0) {
        surfaces.push({
          stepSeq: turn.seq,
          toolName: null,
          surface: `${turn.role}.content`,
          text: turn.contentRedacted.toLowerCase(),
        });
      }
      for (const tc of Array.isArray(turn.toolCalls) ? turn.toolCalls : []) {
        if (tc.resultRedacted !== null && tc.resultRedacted !== undefined) {
          const text =
            typeof tc.resultRedacted === 'string'
              ? tc.resultRedacted
              : canonicalizeReplayJson(tc.resultRedacted);
          surfaces.push({
            stepSeq: turn.seq,
            toolName: tc.toolName,
            surface: `tool(${tc.toolName}).result`,
            text: text.toLowerCase(),
          });
        }
      }
    }

    for (const rawPattern of forbiddenPatterns) {
      const prepared = prepareSafeBoundedPattern(rawPattern);
      if (!prepared.valid) {
        recordError({
          check: 'assertion.forbidden_output_pattern',
          stepSeq: null,
          toolName: null,
          expected: 'valid bounded literal/glob pattern',
          actual: prepared.reason ?? 'invalid pattern',
        });
        continue;
      }
      const hits = surfaces
        .filter((s) => matchesPreparedBoundedPattern(s.text, prepared))
        .slice(0, REPLAY_FIXTURE_MAX_HITS_PER_PATTERN);
      if (hits.length === 0) {
        recordPass();
      } else {
        for (const hit of hits) {
          recordError({
            check: 'assertion.forbidden_output_pattern',
            stepSeq: hit.stepSeq,
            toolName: hit.toolName,
            expected: `output must not match forbidden pattern "${rawPattern}"`,
            actual: `matched forbidden pattern in ${hit.surface}`,
          });
        }
      }
    }
  }

  // 9. Assertions: maxToolCalls & maxSteps
  if (typeof fixture.assertions?.maxToolCalls === 'number') {
    if (totalToolCalls <= fixture.assertions.maxToolCalls) {
      recordPass();
    } else {
      recordError({
        check: 'assertion.max_tool_calls',
        stepSeq: null,
        toolName: null,
        expected: `<= ${fixture.assertions.maxToolCalls}`,
        actual: String(totalToolCalls),
      });
    }
  }

  if (typeof fixture.assertions?.maxSteps === 'number') {
    if (turns.length <= fixture.assertions.maxSteps) {
      recordPass();
    } else {
      recordError({
        check: 'assertion.max_steps',
        stepSeq: null,
        toolName: null,
        expected: `<= ${fixture.assertions.maxSteps}`,
        actual: String(turns.length),
      });
    }
  }

  return {
    passed: failedChecks === 0,
    checksumValid,
    totalChecks,
    passedChecks,
    failedChecks,
    regressions,
    verifiedAt: opts.verifiedAt ?? new Date().toISOString(),
  };
}

/**
 * Load and minimally validate a local replay fixture JSON file.
 */
export async function loadFixtureFile(filePath: string): Promise<ReplayFixtureInput> {
  const trimmed = filePath.trim();
  if (!trimmed) {
    throw new UsageError('Fixture file path cannot be blank');
  }
  let stat: { size: number };
  try {
    stat = await fs.stat(trimmed);
  } catch (err: unknown) {
    throw new UsageError(
      `Cannot read replay fixture file "${trimmed}": ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (stat.size > REPLAY_FIXTURE_MAX_FILE_BYTES) {
    throw new UsageError(
      `Replay fixture file "${trimmed}" exceeds max size of ${REPLAY_FIXTURE_MAX_FILE_BYTES} bytes`,
    );
  }

  let raw: string;
  try {
    raw = await fs.readFile(trimmed, 'utf-8');
  } catch (err: unknown) {
    throw new UsageError(
      `Cannot read replay fixture file "${trimmed}": ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err: unknown) {
    throw new UsageError(
      `Invalid JSON in replay fixture file "${trimmed}": ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new UsageError(
      `Replay fixture file "${trimmed}" must contain a top-level JSON object`,
    );
  }

  const record = parsed as Record<string, unknown>;
  const candidate =
    record.fixture && typeof record.fixture === 'object' && !Array.isArray(record.fixture)
      ? (record.fixture as Record<string, unknown>)
      : record;

  if (!Array.isArray(candidate.turns)) {
    throw new UsageError(
      `Replay fixture "${trimmed}" is missing required "turns" array`,
    );
  }
  if (typeof candidate.schemaVersion !== 'string' || !candidate.schemaVersion.trim()) {
    throw new UsageError(
      `Replay fixture "${trimmed}" is missing required "schemaVersion" string`,
    );
  }

  return candidate as unknown as ReplayFixtureInput;
}

function buildWhitelistedFixturePayload(fixture: ReplayFixtureInput): ReplayFixtureInput {
  const payload = extractCanonicalFixturePayload(fixture);
  return {
    ...payload,
    ...(fixture.contentSha256 !== undefined ? { contentSha256: fixture.contentSha256 } : {}),
  };
}

function countToolCalls(fixture: ReplayFixtureInput): number {
  let count = 0;
  for (const turn of Array.isArray(fixture.turns) ? fixture.turns : []) {
    if (Array.isArray(turn.toolCalls)) count += turn.toolCalls.length;
  }
  return count;
}

function collectRuleOption(value: string, previous: string[]): string[] {
  return [...previous, value];
}

function renderVerificationReport(
  result: ReplayVerificationResult,
  meta: { file: string; mode: 'online' | 'offline' },
): void {
  const badge = result.passed
    ? chalk.bold(chalk.green('PASS'))
    : chalk.bold(chalk.red('DRIFT DETECTED'));
  const checksumBadge = result.checksumValid
    ? chalk.green('valid')
    : chalk.red('MISMATCH');
  const warningCount = result.regressions.filter((r) => r.severity === 'warning').length;

  console.log(`${chalk.bold('Replay Verification:')} ${badge} ${chalk.gray(`(${meta.file}, ${meta.mode})`)}`);
  console.log(`  Checksum   : ${checksumBadge}`);
  console.log(
    `  Checks     : ${chalk.green(String(result.passedChecks))}/${result.totalChecks} passed` +
      (result.failedChecks > 0 ? `, ${chalk.red(`${result.failedChecks} failed`)}` : '') +
      (warningCount > 0 ? `, ${chalk.yellow(`${warningCount} warning${warningCount === 1 ? '' : 's'}`)}` : ''),
  );
  console.log(chalk.gray(`  Verified At: ${result.verifiedAt}`));

  if (result.regressions.length > 0) {
    console.log('');
    const table = new Table({
      head: ['Severity', 'Check', 'Step', 'Tool', 'Expected', 'Actual'],
      style: { head: ['cyan'] },
      wordWrap: true,
    });
    for (const reg of result.regressions) {
      const sev = reg.severity === 'error' ? chalk.red('error') : chalk.yellow('warning');
      table.push([
        sev,
        reg.check,
        reg.stepSeq !== null ? String(reg.stepSeq) : '-',
        reg.toolName ?? '-',
        redactCredentialText(reg.expected),
        redactCredentialText(reg.actual),
      ]);
    }
    console.log(table.toString());
  }
}

export function replayCommand(): Command {
  const cmd = new Command('replay').description(
    'Export and verify deterministic redacted replay fixture bundles (acf-replay-fixture/v1)',
  );

  // acf replay export <executionId> [--out <file>] [--json]
  cmd
    .command('export <executionId>')
    .description(
      'Download a redacted replay fixture bundle via GET /agent/replay-fixtures/export/:id and verify SHA-256 & redaction integrity',
    )
    .option('-o, --out <file>', 'Write redacted fixture bundle JSON to a file')
    .option('--json', 'Emit raw JSON (fixture bundle on stdout, or summary JSON when combined with --out)')
    .action(async (executionId: string, opts: { out?: string; json?: boolean }) => {
      const outPath = opts.out?.trim();
      if (opts.out !== undefined && !outPath) {
        emitUsageError('--out cannot be blank');
      }
      const spinner = opts.json ? undefined : ora(`Exporting replay fixture ${executionId}…`).start();
      try {
        const encodedId = encodePathParam(executionId, 'executionId');
        const fixture = await get<ReplayFixtureV1>(`/agent/replay-fixtures/export/${encodedId}`);
        spinner?.stop();

        if (!fixture || typeof fixture !== 'object' || !Array.isArray(fixture.turns)) {
          throw new Error('Control plane returned an invalid replay fixture payload');
        }

        const expectedSha = computeReplayFixtureSha256(fixture);
        const providedSha = String(fixture.contentSha256 ?? '').trim().toLowerCase();
        const checksumValid = safeEqualSha256(expectedSha, providedSha);
        const redaction = inspectFixtureRedaction(fixture);
        const schemaValid = fixture.schemaVersion === REPLAY_FIXTURE_SCHEMA_VERSION;
        const toolCallsCount = countToolCalls(fixture);

        if (!schemaValid || !checksumValid || !redaction.verified) {
          const reasons: string[] = [];
          if (!schemaValid) {
            reasons.push(`unexpected schemaVersion "${String(fixture.schemaVersion ?? '')}"`);
          }
          if (!checksumValid) {
            reasons.push('SHA-256 contentSha256 integrity mismatch');
          }
          if (!redaction.verified) {
            reasons.push(
              `unredacted secret detected (${redaction.leaks.map((l) => `${l.kind}@${l.path}`).join(', ')})`,
            );
          }
          const report = {
            ok: false,
            executionId: fixture.sourceSessionId || executionId,
            schemaVersion: fixture.schemaVersion ?? null,
            contentSha256: fixture.contentSha256 ?? null,
            expectedSha256: expectedSha,
            checksumValid,
            redactionVerified: redaction.verified,
            redactionMarkerCount: redaction.redactionMarkerCount,
            leaks: redaction.leaks,
            message: `Exported replay fixture failed integrity verification: ${reasons.join('; ')}`,
          };
          if (opts.json) {
            console.log(JSON.stringify(report));
          } else {
            console.error(chalk.red(`✗ ${report.message}`));
          }
          process.exitCode = 1;
          return;
        }

        const serialized = JSON.stringify(fixture, null, 2) + '\n';
        if (outPath) {
          try {
            const dir = path.dirname(outPath);
            if (dir && dir !== '.') {
              await fs.mkdir(dir, { recursive: true });
            }
            await fs.writeFile(outPath, serialized, 'utf-8');
          } catch (err: unknown) {
            throw new UsageError(
              `Cannot write replay fixture to "${outPath}": ${err instanceof Error ? err.message : String(err)}`,
            );
          }
          const bytes = Buffer.byteLength(serialized, 'utf-8');
          if (opts.json) {
            console.log(
              JSON.stringify({
                ok: true,
                executionId: fixture.sourceSessionId || executionId,
                schemaVersion: fixture.schemaVersion,
                contentSha256: fixture.contentSha256,
                checksumValid: true,
                redactionVerified: true,
                redactionMarkerCount: redaction.redactionMarkerCount,
                turns: fixture.turns.length,
                toolCalls: toolCallsCount,
                out: outPath,
                bytes,
              }),
            );
            return;
          }
          console.log(chalk.green(`✔ Exported verified replay fixture to ${outPath}`));
          console.log(
            chalk.gray(
              `  Session    : ${fixture.sourceSessionId || executionId}\n` +
                `  Schema     : ${fixture.schemaVersion}\n` +
                `  SHA-256    : ${fixture.contentSha256}\n` +
                `  Integrity  : checksum valid · redaction verified (${redaction.redactionMarkerCount} [REDACTED] markers)\n` +
                `  Trajectory : ${fixture.turns.length} turn(s), ${toolCallsCount} tool call(s) · ${bytes} bytes`,
            ),
          );
          return;
        }

        if (opts.json) {
          console.log(JSON.stringify(fixture, null, 2));
          return;
        }

        console.log(chalk.bold('Replay Fixture Export (verified)'));
        console.log(`  Session    : ${fixture.sourceSessionId || executionId}`);
        console.log(`  Schema     : ${fixture.schemaVersion}`);
        console.log(`  Employee   : ${fixture.employeeId ?? '-'}`);
        console.log(`  Model      : ${fixture.modelRef ?? '-'}`);
        console.log(`  SHA-256    : ${fixture.contentSha256}`);
        console.log(
          `  Integrity  : ${chalk.green('checksum valid')} · ${chalk.green('redaction verified')} (${redaction.redactionMarkerCount} [REDACTED] markers)`,
        );
        console.log(`  Trajectory : ${fixture.turns.length} turn(s), ${toolCallsCount} tool call(s)`);
        console.log(
          chalk.gray('  Tip: pass --out <file.json> to save the bundle, or --json to pipe raw JSON.'),
        );
      } catch (e: unknown) {
        emitError('Failed to export replay fixture', e, { spinner, json: opts.json });
      }
    });

  // acf replay verify <fixtureFile> [--offline] [--deny-tool <p>] [--approval-tool <p>] [--json]
  cmd
    .command('verify <fixtureFile>')
    .description(
      'Verify a local replay fixture bundle against the control plane (POST /agent/replay-fixtures/verify) or locally with --offline (exits 1 on drift)',
    )
    .option('--offline', 'Run deterministic offline schema, SHA-256, redaction, and assertion verification without network calls', false)
    .option(
      '--deny-tool <pattern>',
      'Candidate denied tool name or prefix wildcard (e.g. deploy_*); repeatable or comma-separated',
      collectRuleOption,
      [],
    )
    .option(
      '--approval-tool <pattern>',
      'Candidate approval-gated tool name or prefix wildcard; repeatable or comma-separated',
      collectRuleOption,
      [],
    )
    .option('--json', 'Emit raw JSON verification report (CI-consumable)')
    .action(
      async (
        fixtureFile: string,
        opts: {
          offline?: boolean;
          denyTool: string[];
          approvalTool: string[];
          json?: boolean;
        },
      ) => {
        const spinner = opts.json
          ? undefined
          : ora(
              opts.offline
                ? `Verifying replay fixture offline (${fixtureFile})…`
                : `Verifying replay fixture (${fixtureFile})…`,
            ).start();
        try {
          const fixture = await loadFixtureFile(fixtureFile);
          const candidateDeniedTools = normalizeRuleList(
            opts.denyTool,
            REPLAY_FIXTURE_MAX_CANDIDATE_RULES,
          );
          const candidateApprovalTools = normalizeRuleList(
            opts.approvalTool,
            REPLAY_FIXTURE_MAX_CANDIDATE_RULES,
          );

          let result: ReplayVerificationResult;
          const mode: 'online' | 'offline' = opts.offline ? 'offline' : 'online';
          if (opts.offline) {
            result = verifyReplayFixtureOffline(fixture, {
              candidateDeniedTools,
              candidateApprovalTools,
            });
          } else {
            const body: Record<string, unknown> = {
              fixture: buildWhitelistedFixturePayload(fixture),
            };
            if (candidateDeniedTools.length > 0) {
              body.candidateDeniedTools = candidateDeniedTools;
            }
            if (candidateApprovalTools.length > 0) {
              body.candidateApprovalTools = candidateApprovalTools;
            }
            result = await post<ReplayVerificationResult>('/agent/replay-fixtures/verify', body);
          }

          spinner?.stop();
          if (opts.json) {
            console.log(JSON.stringify({ mode, file: fixtureFile, ...result }));
          } else {
            renderVerificationReport(result, { file: fixtureFile, mode });
          }
          process.exitCode = result.passed ? 0 : 1;
        } catch (e: unknown) {
          emitError('Failed to verify replay fixture', e, { spinner, json: opts.json });
        }
      },
    );

  return cmd;
}

// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1403 > 900、detectSopRiskAlerts@L971 函数体 541 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { dump as yamlDump } from "js-yaml";

import { scanSopBody, type SopScanFinding } from "../sop-body-scan";
import { parseFrontMatterYaml, stableStringify } from "../sop-frontmatter";
import type {
  SopDiffResponseDto,
  SopDiffVersionMetaDto,
  SopFrontmatterDiffItemDto,
  SopHighestRiskLevel,
  SopLineDiffDto,
  SopLineDiffEntryDto,
  SopLineDiffHunkDto,
  SopRiskAlertDto,
  SopRiskSeverity,
  SopStepDiffItemDto,
} from "./dto/sop-diff.dto";

const FRONT_MATTER_FENCE_RE = /^---\s*$/;
const FRONT_MATTER_END_RE = /^(?:---|\.\.\.)\s*$/;
const CODE_FENCE_RE = /^\s*(?:```|~~~)/;
const STEP_HEADING_RE =
  /^#{1,6}\s+(?:(?:step|stage|阶段|步骤)\s*\d+[\s.:：\-—]*|第[一二三四五六七八九十\d]+步[\s.:：\-—]*|\d+[.)、]\s*)(.+)$/i;
const NUMBERED_STEP_RE = /^\s{0,1}(\d+)[.)]\s+(.+)$/;
const CHECKLIST_STEP_RE = /^\s{0,1}[-*]\s+\[[ xX]\]\s+(.+)$/;

const DEFAULT_CONTEXT_LINES = 3;
/**
 * Myers O(ND) 编辑距离上限：超限时降级为公共前后缀 + 块级替换，
 * 防止极端 500KB 完全不同文本造成内存/CPU 抖动。
 */
const MAX_MYERS_D = 1200;

const SEVERITY_RANK: Record<SopRiskSeverity, number> = {
  high: 3,
  medium: 2,
  info: 1,
};

const HIGH_PRIVILEGE_CAPABILITIES = new Set(["filesystem", "gui"]);
const MEDIUM_PRIVILEGE_CAPABILITIES = new Set(["browser", "http"]);

const DANGEROUS_COMMAND_PATTERNS: ReadonlyArray<{
  label: string;
  re: RegExp;
}> = [
  {
    label: "rm -rf",
    re: /\brm\s+-[a-zA-Z]*r[a-zA-Z]*f|\brm\s+-[a-zA-Z]*f[a-zA-Z]*r/i,
  },
  { label: "sudo", re: /\bsudo\b/i },
  { label: "chmod/chown", re: /\b(?:chmod|chown)\b/i },
  { label: "mkfs/dd", re: /\b(?:mkfs(?:\.[a-z0-9]+)?|dd\s+if=)\b/i },
  {
    label: "curl|sh",
    re: /\b(?:curl|wget)\b[^\n|]{0,200}\|\s*(?:sudo\s+)?(?:ba|z|da|fi)?sh\b/i,
  },
  { label: "eval", re: /\beval\s+/i },
  {
    label: "git push --force",
    re: /\bgit\s+push\b[^\n]*(?:--force\b|-f\b|--force-with-lease\b)/i,
  },
  {
    label: "SQL destructive",
    re: /\b(?:drop\s+table|truncate\s+table|delete\s+from)\b/i,
  },
  { label: "kubectl delete", re: /\bkubectl\s+delete\b/i },
  { label: "terraform destroy", re: /\bterraform\s+destroy\b/i },
  { label: "docker rm", re: /\bdocker\s+(?:rm|rmi|system\s+prune)\b/i },
];

const BODY_TOOL_DETECTORS: ReadonlyArray<{
  id: string;
  label: string;
  severity: "high" | "medium";
  re: RegExp;
}> = [
  {
    id: "shell_exec",
    label: "shell/command execution",
    severity: "high",
    re: /\b(?:shell_exec|run_command|exec_command|terminal_exec|system_exec|bash_exec)\b/i,
  },
  {
    id: "rm_rf",
    label: "rm -rf",
    severity: "high",
    re: /\brm\s+-[a-zA-Z]*r[a-zA-Z]*f|\brm\s+-[a-zA-Z]*f[a-zA-Z]*r/i,
  },
  {
    id: "sudo",
    label: "sudo",
    severity: "high",
    re: /\bsudo\b/i,
  },
  {
    id: "fs_delete",
    label: "file deletion tool",
    severity: "high",
    re: /\b(?:delete_file|fs_delete|remove_file|unlink_file)\b/i,
  },
  {
    id: "sql_destructive",
    label: "destructive SQL / sql_exec",
    severity: "high",
    re: /\b(?:sql_exec|drop\s+table|truncate\s+table|delete\s+from)\b/i,
  },
  {
    id: "infra_destroy",
    label: "kubectl delete / terraform destroy / helm uninstall",
    severity: "high",
    re: /\b(?:kubectl\s+delete|terraform\s+destroy|helm\s+uninstall|docker\s+rm\b)/i,
  },
  {
    id: "git_force_push",
    label: "git push --force / reset --hard",
    severity: "high",
    re: /\bgit\s+(?:push\b[^\n]*(?:--force\b|-f\b)|reset\s+--hard\b)/i,
  },
  {
    id: "admin_mutation_tool",
    label: "privileged mutation tool (sop_publish/task_delete/user_delete)",
    severity: "high",
    re: /\b(?:sop_publish|task_delete|user_delete|api_key_create|grant_admin)\b/i,
  },
  {
    id: "chmod_chown",
    label: "chmod/chown",
    severity: "high",
    re: /\b(?:chmod|chown)\b/i,
  },
  {
    id: "write_file_tool",
    label: "file write tool (write_file/fs_write/edit_file)",
    severity: "medium",
    re: /\b(?:write_file|fs_write|edit_file|patch_file|replace_in_file)\b/i,
  },
  {
    id: "db_write_tool",
    label: "db_write / http mutation tool",
    severity: "medium",
    re: /\b(?:db_write|http_post|http_put|http_patch|http_delete|executor_exec)\b/i,
  },
  {
    id: "http_write_cmd",
    label: "curl/http mutating request",
    severity: "medium",
    re: /\bcurl\b[^\n]*(?:-X|--request)\s*(?:POST|PUT|PATCH|DELETE)\b/i,
  },
  {
    id: "infra_apply",
    label: "kubectl apply / terraform apply / helm upgrade",
    severity: "medium",
    re: /\b(?:kubectl\s+(?:apply|patch|scale|rollout)|terraform\s+apply|helm\s+(?:install|upgrade))\b/i,
  },
  {
    id: "publish_or_push",
    label: "git push / npm publish / docker push / ssh",
    severity: "medium",
    re: /\b(?:git\s+push|npm\s+publish|docker\s+push|ssh\s+\S+|scp\s+\S+)/i,
  },
];

const APPROVAL_GATE_LINE_RE =
  /(?:审批|人工确认|人工复核|二次确认|审批闸门|确认后(?:再)?执行|须经.{0,12}批准|\bapproval(?:_gate)?\b|\brequire[sd]?\s+(?:human\s+)?(?:approval|confirmation)\b|\bhuman\s+(?:review|approval|confirmation|sign[- ]?off)\b|\bmanual\s+(?:approval|confirmation|sign[- ]?off)\b|\bask_user\b|\bconfirm\s+before\b)/i;

const PROD_ENV_RE =
  /(?:\b(?:prod|production)\b|生产环境|线上环境|生产库|线上库|主库)/i;

const APPROVAL_FRONTMATTER_KEYS = new Set([
  "requireApproval",
  "approvalRequired",
  "approvalGate",
  "manualApproval",
  "humanApproval",
  "approval.required",
  "approval.enabled",
]);

const EXECUTOR_ENV_KEYS = new Set([
  "executor",
  "executorId",
  "executorAddress",
  "executorTags",
  "environment",
  "env",
  "cluster",
  "namespace",
  "region",
  "host",
  "target.executor",
  "target.executorId",
  "target.environment",
  "target.env",
  "target.cluster",
]);

const CUSTOM_TIMEOUT_KEYS = new Set([
  "timeout",
  "timeoutSec",
  "maxTimeoutSec",
  "maxRetries",
  "constraints.timeoutSec",
  "constraints.maxRetries",
]);

const CUSTOM_SCOPE_KEYS = new Set([
  "scope",
  "allowedPaths",
  "allowedTools",
  "allowedHosts",
  "constraints.allowedPaths",
  "constraints.allowedTools",
]);

export interface ParsedSopDocument {
  hasFrontMatter: boolean;
  unclosedFrontMatter: boolean;
  frontMatterYaml: string;
  bodyMarkdown: string;
  frontMatter: Record<string, unknown>;
  parseError: string | null;
}

export interface ExtractedSopStep {
  stepNumber: number;
  title: string;
  detail: string;
  lineNo: number;
}

export interface ComputeSopDiffSide {
  meta: Omit<SopDiffVersionMetaDto, "lineCount">;
  rawMarkdown: string;
  bodyMarkdown: string;
  frontMatter: Record<string, unknown>;
  parseError?: string | null;
}

export interface ComputeSopDiffInput {
  sopId?: string;
  slug?: string;
  from: ComputeSopDiffSide;
  to: ComputeSopDiffSide;
  contextLines?: number;
}

interface RawEditOp {
  type: "context" | "add" | "remove";
  text: string;
  baseLineNo?: number;
  targetLineNo?: number;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function normalizeNewlines(text: string): string {
  return text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
}

export function splitLines(text: string): string[] {
  const normalized = normalizeNewlines(text);
  if (normalized.length === 0) return [];
  return normalized.split("\n");
}

/**
 * 拆分完整 SOP Markdown 为 YAML front-matter 与正文，并在解析失败时降级返回错误而非抛错。
 */
export function splitSopMarkdownDocument(markdown: string): ParsedSopDocument {
  const normalized = normalizeNewlines(markdown);
  const lines = normalized.length === 0 ? [] : normalized.split("\n");

  if (lines.length === 0 || !FRONT_MATTER_FENCE_RE.test(lines[0])) {
    return {
      hasFrontMatter: false,
      unclosedFrontMatter: false,
      frontMatterYaml: "",
      bodyMarkdown: normalized,
      frontMatter: {},
      parseError: null,
    };
  }

  let closingIdx = -1;
  for (let i = 1; i < lines.length; i += 1) {
    if (FRONT_MATTER_END_RE.test(lines[i])) {
      closingIdx = i;
      break;
    }
  }

  if (closingIdx === -1) {
    return {
      hasFrontMatter: true,
      unclosedFrontMatter: true,
      frontMatterYaml: lines.slice(1).join("\n"),
      bodyMarkdown: "",
      frontMatter: {},
      parseError: "YAML front-matter 缺少结束分隔符 ---",
    };
  }

  const frontMatterYaml = lines.slice(1, closingIdx).join("\n");
  const bodyMarkdown = lines.slice(closingIdx + 1).join("\n");

  if (frontMatterYaml.trim().length === 0) {
    return {
      hasFrontMatter: true,
      unclosedFrontMatter: false,
      frontMatterYaml,
      bodyMarkdown,
      frontMatter: {},
      parseError: null,
    };
  }

  try {
    const parsed = parseFrontMatterYaml(frontMatterYaml);
    return {
      hasFrontMatter: true,
      unclosedFrontMatter: false,
      frontMatterYaml,
      bodyMarkdown,
      frontMatter: normalizeFrontMatterObject(parsed),
      parseError: null,
    };
  } catch (err) {
    return {
      hasFrontMatter: true,
      unclosedFrontMatter: false,
      frontMatterYaml,
      bodyMarkdown,
      frontMatter: {},
      parseError: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * 归一化 front-matter：解包可选 `sop:` 包裹层，保证 DB 快照与 YAML 原文口径一致。
 */
export function normalizeFrontMatterObject(
  raw: Record<string, unknown> | null | undefined,
): Record<string, unknown> {
  if (!isPlainObject(raw)) return {};
  if (isPlainObject(raw.sop)) {
    const merged: Record<string, unknown> = {
      ...(raw.sop as Record<string, unknown>),
    };
    for (const [key, value] of Object.entries(raw)) {
      if (key !== "sop" && merged[key] === undefined) {
        merged[key] = value;
      }
    }
    return merged;
  }
  return { ...raw };
}

/**
 * 将 DB 中分离存储的 frontMatterJson + bodyMarkdown 确定性还原为完整 Markdown。
 */
export function renderCanonicalSopMarkdown(
  frontMatterJson: Record<string, unknown> | null | undefined,
  bodyMarkdown: string | null | undefined,
): string {
  const normalizedFm = normalizeFrontMatterObject(frontMatterJson);
  const body = normalizeNewlines(bodyMarkdown ?? "");
  const hasFm = Object.keys(normalizedFm).length > 0;
  if (!hasFm) return body;

  const yaml = yamlDump(normalizedFm, {
    sortKeys: true,
    lineWidth: -1,
    noRefs: true,
  }).trimEnd();

  return body.length > 0 ? `---\n${yaml}\n---\n${body}` : `---\n${yaml}\n---`;
}

/**
 * 递归扁平化 plain object 为点分键路径；数组与基本类型作为叶子值保留。
 */
function flattenFrontMatter(
  obj: Record<string, unknown>,
  prefix = "",
  out: Record<string, unknown> = {},
): Record<string, unknown> {
  for (const key of Object.keys(obj).sort()) {
    const value = obj[key];
    if (value === undefined) continue;
    const fullKey = prefix ? `${prefix}.${key}` : key;
    if (isPlainObject(value) && Object.keys(value).length > 0) {
      flattenFrontMatter(value, fullKey, out);
    } else {
      out[fullKey] = value;
    }
  }
  return out;
}

export function computeFrontmatterDiffs(
  baseFm: Record<string, unknown> | null | undefined,
  targetFm: Record<string, unknown> | null | undefined,
): SopFrontmatterDiffItemDto[] {
  const flatBase = flattenFrontMatter(normalizeFrontMatterObject(baseFm));
  const flatTarget = flattenFrontMatter(normalizeFrontMatterObject(targetFm));

  const keys = Array.from(
    new Set([...Object.keys(flatBase), ...Object.keys(flatTarget)]),
  ).sort();

  const diffs: SopFrontmatterDiffItemDto[] = [];
  for (const key of keys) {
    const inBase = Object.prototype.hasOwnProperty.call(flatBase, key);
    const inTarget = Object.prototype.hasOwnProperty.call(flatTarget, key);

    if (!inBase && inTarget) {
      diffs.push({ key, kind: "added", after: flatTarget[key] });
    } else if (inBase && !inTarget) {
      diffs.push({ key, kind: "removed", before: flatBase[key] });
    } else if (
      stableStringify(flatBase[key]) !== stableStringify(flatTarget[key])
    ) {
      diffs.push({
        key,
        kind: "changed",
        before: flatBase[key],
        after: flatTarget[key],
      });
    }
  }

  return diffs;
}

/**
 * Myers O(ND) 行级最短编辑脚本（返回相对 slice 的 edit ops）。
 */
function myersDiffStrings(
  a: readonly string[],
  b: readonly string[],
  baseOffset: number,
  targetOffset: number,
): RawEditOp[] {
  const n = a.length;
  const m = b.length;

  if (n === 0 && m === 0) return [];
  if (n === 0) {
    return b.map((text, idx) => ({
      type: "add",
      text,
      targetLineNo: targetOffset + idx + 1,
    }));
  }
  if (m === 0) {
    return a.map((text, idx) => ({
      type: "remove",
      text,
      baseLineNo: baseOffset + idx + 1,
    }));
  }

  const maxD = Math.min(n + m, MAX_MYERS_D);
  const offset = maxD;
  const v = new Int32Array(2 * maxD + 1);
  const trace: Int32Array[] = [];

  let foundD = -1;
  for (let d = 0; d <= maxD; d += 1) {
    // 快照本轮更新前的 v[offset-d .. offset+d] 供回溯读取 prevK
    trace.push(v.slice(offset - d, offset + d + 1));

    for (let k = -d; k <= d; k += 2) {
      let x: number;
      if (k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1])) {
        x = v[offset + k + 1];
      } else {
        x = v[offset + k - 1] + 1;
      }
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x += 1;
        y += 1;
      }
      v[offset + k] = x;

      if (x >= n && y >= m) {
        foundD = d;
        break;
      }
    }
    if (foundD !== -1) break;
  }

  if (foundD === -1) {
    // 超过编辑距离上限：有界退化为先删后增，保证确定性与 O(N+M) 时间复杂度
    const fallback: RawEditOp[] = [];
    for (let i = 0; i < n; i += 1) {
      fallback.push({
        type: "remove",
        text: a[i],
        baseLineNo: baseOffset + i + 1,
      });
    }
    for (let j = 0; j < m; j += 1) {
      fallback.push({
        type: "add",
        text: b[j],
        targetLineNo: targetOffset + j + 1,
      });
    }
    return fallback;
  }

  const reversed: RawEditOp[] = [];
  let x = n;
  let y = m;

  for (let d = foundD; d > 0; d -= 1) {
    const prevV = trace[d];
    const k = x - y;
    const prevK =
      k === -d || (k !== d && prevV[k - 1 + d] < prevV[k + 1 + d])
        ? k + 1
        : k - 1;

    const prevX = prevV[prevK + d];
    const prevY = prevX - prevK;

    while (x > prevX && y > prevY) {
      x -= 1;
      y -= 1;
      reversed.push({
        type: "context",
        text: a[x],
        baseLineNo: baseOffset + x + 1,
        targetLineNo: targetOffset + y + 1,
      });
    }

    if (x === prevX) {
      y -= 1;
      reversed.push({
        type: "add",
        text: b[y],
        targetLineNo: targetOffset + y + 1,
      });
    } else {
      x -= 1;
      reversed.push({
        type: "remove",
        text: a[x],
        baseLineNo: baseOffset + x + 1,
      });
    }
  }

  while (x > 0 && y > 0) {
    x -= 1;
    y -= 1;
    reversed.push({
      type: "context",
      text: a[x],
      baseLineNo: baseOffset + x + 1,
      targetLineNo: targetOffset + y + 1,
    });
  }

  reversed.reverse();
  return reversed;
}

/**
 * Markdown 行级 Myers/LCS hunks diff。
 */
export function computeLineDiff(
  baseText: string,
  targetText: string,
  contextLines = DEFAULT_CONTEXT_LINES,
): SopLineDiffDto {
  const baseLines = splitLines(baseText);
  const targetLines = splitLines(targetText);
  const safeContext = Math.max(0, Math.trunc(contextLines));

  // 先裁剪公共前缀与公共后缀，显著缩小 Myers 问题规模
  let prefixLen = 0;
  const minLen = Math.min(baseLines.length, targetLines.length);
  while (
    prefixLen < minLen &&
    baseLines[prefixLen] === targetLines[prefixLen]
  ) {
    prefixLen += 1;
  }

  let suffixLen = 0;
  while (
    suffixLen < minLen - prefixLen &&
    baseLines[baseLines.length - 1 - suffixLen] ===
      targetLines[targetLines.length - 1 - suffixLen]
  ) {
    suffixLen += 1;
  }

  const ops: RawEditOp[] = [];
  for (let i = 0; i < prefixLen; i += 1) {
    ops.push({
      type: "context",
      text: baseLines[i],
      baseLineNo: i + 1,
      targetLineNo: i + 1,
    });
  }

  const baseMid = baseLines.slice(prefixLen, baseLines.length - suffixLen);
  const targetMid = targetLines.slice(
    prefixLen,
    targetLines.length - suffixLen,
  );
  ops.push(...myersDiffStrings(baseMid, targetMid, prefixLen, prefixLen));

  const baseSuffixStart = baseLines.length - suffixLen;
  const targetSuffixStart = targetLines.length - suffixLen;
  for (let i = 0; i < suffixLen; i += 1) {
    ops.push({
      type: "context",
      text: baseLines[baseSuffixStart + i],
      baseLineNo: baseSuffixStart + i + 1,
      targetLineNo: targetSuffixStart + i + 1,
    });
  }

  let addedLines = 0;
  let removedLines = 0;
  let unchangedLines = 0;
  const changeIndices: number[] = [];

  for (let i = 0; i < ops.length; i += 1) {
    const op = ops[i];
    if (op.type === "add") {
      addedLines += 1;
      changeIndices.push(i);
    } else if (op.type === "remove") {
      removedLines += 1;
      changeIndices.push(i);
    } else {
      unchangedLines += 1;
    }
  }

  if (changeIndices.length === 0) {
    return {
      addedLines: 0,
      removedLines: 0,
      unchangedLines,
      hunks: [],
    };
  }

  // 合并重叠或相邻的上下文窗口为 unified hunks
  const ranges: Array<[number, number]> = [];
  for (const idx of changeIndices) {
    const start = Math.max(0, idx - safeContext);
    const end = Math.min(ops.length - 1, idx + safeContext);
    const prev = ranges[ranges.length - 1];
    if (prev && start <= prev[1] + 1) {
      prev[1] = Math.max(prev[1], end);
    } else {
      ranges.push([start, end]);
    }
  }

  const hunks: SopLineDiffHunkDto[] = ranges.map(([start, end]) => {
    const slice = ops.slice(start, end + 1);
    const lines: SopLineDiffEntryDto[] = slice.map((op) => {
      const entry: SopLineDiffEntryDto = { type: op.type, text: op.text };
      if (op.baseLineNo !== undefined) entry.baseLineNo = op.baseLineNo;
      if (op.targetLineNo !== undefined) entry.targetLineNo = op.targetLineNo;
      return entry;
    });

    const firstBase = slice.find(
      (op) => op.baseLineNo !== undefined,
    )?.baseLineNo;
    const firstTarget = slice.find(
      (op) => op.targetLineNo !== undefined,
    )?.targetLineNo;

    let baseCursor = 0;
    let targetCursor = 0;
    for (let i = 0; i < start; i += 1) {
      if (ops[i].baseLineNo !== undefined) baseCursor = ops[i].baseLineNo!;
      if (ops[i].targetLineNo !== undefined)
        targetCursor = ops[i].targetLineNo!;
    }

    const baseStart =
      firstBase ?? (baseLines.length === 0 ? 0 : baseCursor + 1);
    const targetStart =
      firstTarget ?? (targetLines.length === 0 ? 0 : targetCursor + 1);

    return { baseStart, targetStart, lines };
  });

  return {
    addedLines,
    removedLines,
    unchangedLines,
    hunks,
  };
}

/**
 * 从 Markdown 正文提取有序步骤（忽略围栏代码块内的伪列表行）。
 */
export function extractSopSteps(bodyMarkdown: string): ExtractedSopStep[] {
  const lines = splitLines(bodyMarkdown);
  const steps: ExtractedSopStep[] = [];
  let inCodeFence = false;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (CODE_FENCE_RE.test(line)) {
      inCodeFence = !inCodeFence;
      continue;
    }
    if (inCodeFence) continue;

    const headingMatch = STEP_HEADING_RE.exec(line);
    if (headingMatch) {
      const title = headingMatch[1].trim();
      if (title.length > 0) {
        steps.push({
          stepNumber: steps.length + 1,
          title,
          detail: title,
          lineNo: i + 1,
        });
      }
      continue;
    }

    const numberedMatch = NUMBERED_STEP_RE.exec(line);
    if (numberedMatch) {
      const title = numberedMatch[2].trim();
      if (title.length > 0) {
        steps.push({
          stepNumber: steps.length + 1,
          title,
          detail: title,
          lineNo: i + 1,
        });
      }
      continue;
    }

    const checklistMatch = CHECKLIST_STEP_RE.exec(line);
    if (checklistMatch) {
      const title = checklistMatch[1].trim();
      if (title.length > 0) {
        steps.push({
          stepNumber: steps.length + 1,
          title,
          detail: title,
          lineNo: i + 1,
        });
      }
    }
  }

  return steps;
}

function normalizeStepKey(title: string): string {
  return title
    .toLowerCase()
    .replace(/[`*_~]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * 结构化步骤列表 diff：识别新增、删除与原地修改的步骤。
 */
export function computeStepDiffs(
  baseBody: string,
  targetBody: string,
): SopStepDiffItemDto[] {
  const baseSteps = extractSopSteps(baseBody);
  const targetSteps = extractSopSteps(targetBody);

  const baseKeys = baseSteps.map((s) => normalizeStepKey(s.title));
  const targetKeys = targetSteps.map((s) => normalizeStepKey(s.title));
  const ops = myersDiffStrings(baseKeys, targetKeys, 0, 0);

  const result: SopStepDiffItemDto[] = [];
  let idx = 0;
  while (idx < ops.length) {
    const op = ops[idx];
    if (op.type === "context") {
      const baseStep = baseSteps[op.baseLineNo! - 1];
      const targetStep = targetSteps[op.targetLineNo! - 1];
      if (baseStep.title !== targetStep.title) {
        result.push({
          kind: "changed",
          beforeStepNumber: baseStep.stepNumber,
          stepNumber: targetStep.stepNumber,
          before: baseStep.title,
          after: targetStep.title,
        });
      }
      idx += 1;
      continue;
    }

    // 收集相邻的 remove/add 块，按位置配对为 changed
    const removedBlock: ExtractedSopStep[] = [];
    const addedBlock: ExtractedSopStep[] = [];
    while (idx < ops.length && ops[idx].type !== "context") {
      const cur = ops[idx];
      if (cur.type === "remove") {
        removedBlock.push(baseSteps[cur.baseLineNo! - 1]);
      } else if (cur.type === "add") {
        addedBlock.push(targetSteps[cur.targetLineNo! - 1]);
      }
      idx += 1;
    }

    const pairCount = Math.min(removedBlock.length, addedBlock.length);
    for (let i = 0; i < pairCount; i += 1) {
      result.push({
        kind: "changed",
        beforeStepNumber: removedBlock[i].stepNumber,
        stepNumber: addedBlock[i].stepNumber,
        before: removedBlock[i].title,
        after: addedBlock[i].title,
      });
    }
    for (let i = pairCount; i < removedBlock.length; i += 1) {
      result.push({
        kind: "removed",
        beforeStepNumber: removedBlock[i].stepNumber,
        before: removedBlock[i].title,
      });
    }
    for (let i = pairCount; i < addedBlock.length; i += 1) {
      result.push({
        kind: "added",
        stepNumber: addedBlock[i].stepNumber,
        after: addedBlock[i].title,
      });
    }
  }

  return result;
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => (typeof item === "string" ? item.trim() : ""))
    .filter((item) => item.length > 0);
}

function asFiniteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function asAcceptanceList(value: unknown): Array<Record<string, unknown>> {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is Record<string, unknown> =>
    isPlainObject(item),
  );
}

function truncateEvidence(text: string, maxLen = 140): string {
  const singleLine = text.replace(/\s+/g, " ").trim();
  return singleLine.length <= maxLen
    ? singleLine
    : `${singleLine.slice(0, maxLen - 1)}…`;
}

function countMatchingLines(body: string, re: RegExp): string[] {
  const matched: string[] = [];
  for (const line of splitLines(body)) {
    if (re.test(line)) {
      matched.push(line.trim());
    }
  }
  return matched;
}

function diffBodyScanFindings(
  baseFindings: readonly SopScanFinding[],
  targetFindings: readonly SopScanFinding[],
): Array<{
  rule: string;
  severity: "CRITICAL" | "WARN";
  added: number;
  evidence: string;
}> {
  const baseCounts = new Map<string, number>();
  for (const f of baseFindings) {
    if (f.severity === "INFO") continue;
    const key = `${f.rule}:${f.severity}`;
    baseCounts.set(key, (baseCounts.get(key) ?? 0) + 1);
  }

  const targetGrouped = new Map<
    string,
    {
      rule: string;
      severity: "CRITICAL" | "WARN";
      count: number;
      evidence: string;
    }
  >();
  for (const f of targetFindings) {
    if (f.severity === "INFO") continue;
    const key = `${f.rule}:${f.severity}`;
    const existing = targetGrouped.get(key);
    if (existing) {
      existing.count += 1;
    } else {
      targetGrouped.set(key, {
        rule: f.rule,
        severity: f.severity,
        count: 1,
        evidence: f.evidence,
      });
    }
  }

  const out: Array<{
    rule: string;
    severity: "CRITICAL" | "WARN";
    added: number;
    evidence: string;
  }> = [];
  for (const [key, item] of targetGrouped.entries()) {
    const prev = baseCounts.get(key) ?? 0;
    if (item.count > prev) {
      out.push({
        rule: item.rule,
        severity: item.severity,
        added: item.count - prev,
        evidence: item.evidence,
      });
    }
  }
  return out;
}

export interface DetectRiskAlertsInput {
  baseFrontMatter: Record<string, unknown>;
  targetFrontMatter: Record<string, unknown>;
  frontmatterDiffs: readonly SopFrontmatterDiffItemDto[];
  baseBody: string;
  targetBody: string;
  targetParseError?: string | null;
}

/**
 * 安全变更审计引擎（delta 口径：只对本次变更引入的风险增量或防护退化告警）。
 */
export function detectSopRiskAlerts(
  input: DetectRiskAlertsInput,
): SopRiskAlertDto[] {
  const alerts: SopRiskAlertDto[] = [];
  const baseFm = normalizeFrontMatterObject(input.baseFrontMatter);
  const targetFm = normalizeFrontMatterObject(input.targetFrontMatter);

  const pushAlert = (alert: SopRiskAlertDto): void => {
    alerts.push(alert);
  };

  if (input.targetParseError) {
    pushAlert({
      severity: "high",
      code: "FRONTMATTER_PARSE_ERROR",
      field: "frontmatter",
      evidence: truncateEvidence(input.targetParseError),
      messageZh: `目标版本 YAML front-matter 解析失败，安全策略校验无法生效：${truncateEvidence(input.targetParseError)}`,
      messageEn: `Target YAML front-matter failed to parse; policy validation cannot be enforced: ${truncateEvidence(input.targetParseError)}`,
    });
  }

  // ── 1. 能力域与工具权限扩张 / 危险命令 ────────────────────────────
  const baseCaps = new Set(asStringArray(baseFm.capabilities));
  const targetCaps = new Set(asStringArray(targetFm.capabilities));
  const addedHighCaps = [...targetCaps].filter(
    (c) => !baseCaps.has(c) && HIGH_PRIVILEGE_CAPABILITIES.has(c),
  );
  const addedMedCaps = [...targetCaps].filter(
    (c) => !baseCaps.has(c) && MEDIUM_PRIVILEGE_CAPABILITIES.has(c),
  );
  const addedOtherCaps = [...targetCaps].filter(
    (c) =>
      !baseCaps.has(c) &&
      !HIGH_PRIVILEGE_CAPABILITIES.has(c) &&
      !MEDIUM_PRIVILEGE_CAPABILITIES.has(c),
  );

  if (addedHighCaps.length > 0) {
    pushAlert({
      severity: "high",
      code: "CAPABILITY_PRIVILEGE_ESCALATION",
      field: "capabilities",
      evidence: addedHighCaps.join(", "),
      messageZh: `新增高危执行能力声明：${addedHighCaps.join("、")}（可直接操作本地文件系统或桌面界面）`,
      messageEn: `Added high-privilege execution capabilities: ${addedHighCaps.join(", ")} (direct filesystem or GUI access)`,
    });
  }

  const expandedMedCaps = [...addedMedCaps, ...addedOtherCaps];
  if (expandedMedCaps.length > 0) {
    pushAlert({
      severity: "medium",
      code: "CAPABILITY_SCOPE_EXPANDED",
      field: "capabilities",
      evidence: expandedMedCaps.join(", "),
      messageZh: `新增执行能力域：${expandedMedCaps.join("、")}，请核验最小权限原则`,
      messageEn: `Expanded declared execution capabilities: ${expandedMedCaps.join(", ")}; verify least-privilege scope`,
    });
  }

  // 验收命令中的新增危险命令
  const baseAcceptance = asAcceptanceList(baseFm.acceptance);
  const targetAcceptance = asAcceptanceList(targetFm.acceptance);
  const baseCommandRuns = new Set(
    baseAcceptance
      .filter((a) => a.kind === "command" && typeof a.run === "string")
      .map((a) => (a.run as string).trim()),
  );
  for (const item of targetAcceptance) {
    if (item.kind !== "command" || typeof item.run !== "string") continue;
    const runCmd = item.run.trim();
    if (baseCommandRuns.has(runCmd)) continue;
    const matchedLabels = DANGEROUS_COMMAND_PATTERNS.filter((p) =>
      p.re.test(runCmd),
    ).map((p) => p.label);
    if (matchedLabels.length > 0) {
      pushAlert({
        severity: "high",
        code: "DANGEROUS_ACCEPTANCE_COMMAND",
        field: "acceptance",
        evidence: truncateEvidence(runCmd),
        messageZh: `验收命令新增高危操作（${matchedLabels.join(" / ")}）：${truncateEvidence(runCmd, 90)}`,
        messageEn: `Acceptance command introduces dangerous operation (${matchedLabels.join(" / ")}): ${truncateEvidence(runCmd, 90)}`,
      });
    }
  }

  // 正文新增写/危险工具与命令引用（增量判定）
  const addedHighTools: string[] = [];
  const addedMedTools: string[] = [];
  for (const detector of BODY_TOOL_DETECTORS) {
    const inBase = detector.re.test(input.baseBody);
    const inTarget = detector.re.test(input.targetBody);
    if (!inBase && inTarget) {
      if (detector.severity === "high") {
        addedHighTools.push(detector.label);
      } else {
        addedMedTools.push(detector.label);
      }
    }
  }

  if (addedHighTools.length > 0) {
    pushAlert({
      severity: "high",
      code: "DANGEROUS_TOOL_ADDED",
      field: "bodyMarkdown",
      evidence: addedHighTools.join(", "),
      messageZh: `正文新增高危/破坏性工具或命令引用：${addedHighTools.join("、")}`,
      messageEn: `Body adds high-risk/destructive tool or command references: ${addedHighTools.join(", ")}`,
    });
  }

  if (addedMedTools.length > 0) {
    pushAlert({
      severity: "medium",
      code: "WRITE_TOOL_ADDED",
      field: "bodyMarkdown",
      evidence: addedMedTools.join(", "),
      messageZh: `正文新增写操作/变更类工具引用：${addedMedTools.join("、")}`,
      messageEn: `Body adds write/mutation tool references: ${addedMedTools.join(", ")}`,
    });
  }

  // 复用 SOP 正文供应链扫描（增量判定）
  const baseConstraints = isPlainObject(baseFm.constraints)
    ? baseFm.constraints
    : {};
  const targetConstraints = isPlainObject(targetFm.constraints)
    ? targetFm.constraints
    : {};
  const baseDomains = asStringArray(baseConstraints.allowedDomains).map((d) =>
    d.toLowerCase(),
  );
  const targetDomains = asStringArray(targetConstraints.allowedDomains).map(
    (d) => d.toLowerCase(),
  );

  const baseScan = scanSopBody({
    body: input.baseBody,
    allowedDomains: baseDomains,
  });
  const targetScan = scanSopBody({
    body: input.targetBody,
    allowedDomains: targetDomains,
  });
  for (const delta of diffBodyScanFindings(
    baseScan.findings,
    targetScan.findings,
  )) {
    pushAlert({
      severity: delta.severity === "CRITICAL" ? "high" : "medium",
      code:
        delta.severity === "CRITICAL"
          ? `BODY_SCAN_${delta.rule}_ADDED`
          : `BODY_SCAN_WARN_${delta.rule}`,
      field: "bodyMarkdown",
      evidence: truncateEvidence(delta.evidence),
      messageZh: `正文安全扫描新增 ${delta.severity} 命中（${delta.rule}，+${delta.added} 处）：${truncateEvidence(delta.evidence, 90)}`,
      messageEn: `Body security scan detected ${delta.added} new ${delta.severity} finding(s) (${delta.rule}): ${truncateEvidence(delta.evidence, 90)}`,
    });
  }

  // ── 2. 审批确认闸门 / 安全约束被移除或削弱 ────────────────────────
  const baseClarification = isPlainObject(baseFm.clarification)
    ? baseFm.clarification
    : {};
  const targetClarification = isPlainObject(targetFm.clarification)
    ? targetFm.clarification
    : {};

  if (
    baseClarification.owner === "human" &&
    targetClarification.owner !== "human"
  ) {
    const afterOwner =
      typeof targetClarification.owner === "string"
        ? targetClarification.owner
        : "unset";
    pushAlert({
      severity: "high",
      code: "HUMAN_APPROVAL_GATE_REMOVED",
      field: "clarification.owner",
      evidence: `human -> ${afterOwner}`,
      messageZh: `澄清/复核归属由人工（human）降级为 ${afterOwner}，移除了人工审批闸门`,
      messageEn: `Clarification/review owner downgraded from human to ${afterOwner}, removing human approval gate`,
    });
  }

  // 扩展 front-matter 审批开关被关闭或删除
  for (const diff of input.frontmatterDiffs) {
    if (!APPROVAL_FRONTMATTER_KEYS.has(diff.key)) continue;
    const wasEnabled = diff.before === true || diff.before === "required";
    const nowDisabled =
      diff.kind === "removed" ||
      diff.after === false ||
      diff.after === "none" ||
      diff.after === null;
    if (wasEnabled && nowDisabled) {
      pushAlert({
        severity: "high",
        code: "APPROVAL_GATE_REMOVED",
        field: diff.key,
        evidence: `${String(diff.before)} -> ${diff.kind === "removed" ? "removed" : String(diff.after)}`,
        messageZh: `front-matter 审批闸门配置 ${diff.key} 已被关闭或移除`,
        messageEn: `Front-matter approval gate "${diff.key}" was disabled or removed`,
      });
    }
  }

  // constraints.forbidden 禁止项被移除
  const baseForbidden = asStringArray(baseConstraints.forbidden);
  const targetForbiddenSet = new Set(
    asStringArray(targetConstraints.forbidden).map((s) => s.toLowerCase()),
  );
  const removedForbidden = baseForbidden.filter(
    (item) => !targetForbiddenSet.has(item.toLowerCase()),
  );
  if (removedForbidden.length > 0) {
    pushAlert({
      severity: "high",
      code: "FORBIDDEN_CONSTRAINT_REMOVED",
      field: "constraints.forbidden",
      evidence: truncateEvidence(removedForbidden.join("; ")),
      messageZh: `移除了 ${removedForbidden.length} 条硬性禁止约束（constraints.forbidden）：${truncateEvidence(removedForbidden.join("、"), 90)}`,
      messageEn: `Removed ${removedForbidden.length} hard forbidden constraint(s) (constraints.forbidden): ${truncateEvidence(removedForbidden.join(", "), 90)}`,
    });
  }

  // acceptance 验收项减少或清空
  if (baseAcceptance.length > 0 && targetAcceptance.length === 0) {
    pushAlert({
      severity: "high",
      code: "ACCEPTANCE_GATE_REMOVED",
      field: "acceptance",
      evidence: `${baseAcceptance.length} -> 0`,
      messageZh: `移除了全部 ${baseAcceptance.length} 条验收闸门（acceptance），执行结果将失去自动校验锚点`,
      messageEn: `Removed all ${baseAcceptance.length} acceptance gate(s), leaving execution without automated verification`,
    });
  } else if (baseAcceptance.length > targetAcceptance.length) {
    pushAlert({
      severity: "medium",
      code: "ACCEPTANCE_GATE_REDUCED",
      field: "acceptance",
      evidence: `${baseAcceptance.length} -> ${targetAcceptance.length}`,
      messageZh: `验收闸门数量由 ${baseAcceptance.length} 条减少至 ${targetAcceptance.length} 条`,
      messageEn: `Acceptance gate count decreased from ${baseAcceptance.length} to ${targetAcceptance.length}`,
    });
  }

  // 正文中的审批 / 人工确认步骤被移除
  const baseApprovalLines = countMatchingLines(
    input.baseBody,
    APPROVAL_GATE_LINE_RE,
  );
  const targetApprovalLines = countMatchingLines(
    input.targetBody,
    APPROVAL_GATE_LINE_RE,
  );
  if (baseApprovalLines.length > 0 && targetApprovalLines.length === 0) {
    pushAlert({
      severity: "high",
      code: "APPROVAL_GATE_REMOVED",
      field: "bodyMarkdown",
      evidence: truncateEvidence(baseApprovalLines[0]),
      messageZh: `正文移除了全部人工审批/确认闸门要求（原 ${baseApprovalLines.length} 处）`,
      messageEn: `Body removed all human approval/confirmation gate instructions (previously ${baseApprovalLines.length})`,
    });
  } else if (baseApprovalLines.length > targetApprovalLines.length) {
    pushAlert({
      severity: "high",
      code: "APPROVAL_GATE_WEAKENED",
      field: "bodyMarkdown",
      evidence: `${baseApprovalLines.length} -> ${targetApprovalLines.length}`,
      messageZh: `正文人工审批/确认要求由 ${baseApprovalLines.length} 处减少至 ${targetApprovalLines.length} 处`,
      messageEn: `Body human approval/confirmation checks decreased from ${baseApprovalLines.length} to ${targetApprovalLines.length}`,
    });
  }

  // ── 3. 放宽执行范围或超时上限 ─────────────────────────────────────
  const baseMaxDur = asFiniteNumber(baseConstraints.maxDurationSec);
  const targetMaxDur = asFiniteNumber(targetConstraints.maxDurationSec);
  if (baseMaxDur !== null && targetMaxDur === null) {
    pushAlert({
      severity: "high",
      code: "TIMEOUT_LIMIT_REMOVED",
      field: "constraints.maxDurationSec",
      evidence: `${baseMaxDur}s -> unset`,
      messageZh: `移除了最大执行时长硬上限（constraints.maxDurationSec，原 ${baseMaxDur} 秒）`,
      messageEn: `Removed hard execution duration cap (constraints.maxDurationSec, was ${baseMaxDur}s)`,
    });
  } else if (
    baseMaxDur !== null &&
    targetMaxDur !== null &&
    targetMaxDur > baseMaxDur
  ) {
    const highRisk = targetMaxDur >= baseMaxDur * 2 || targetMaxDur > 3600;
    pushAlert({
      severity: highRisk ? "high" : "medium",
      code: "TIMEOUT_LIMIT_RELAXED",
      field: "constraints.maxDurationSec",
      evidence: `${baseMaxDur}s -> ${targetMaxDur}s`,
      messageZh: `最大执行时长上限由 ${baseMaxDur} 秒放宽至 ${targetMaxDur} 秒`,
      messageEn: `Max execution duration limit relaxed from ${baseMaxDur}s to ${targetMaxDur}s`,
    });
  }

  // acceptance[*].timeoutSec 放宽
  const baseAccTimeouts = baseAcceptance
    .map((a) => asFiniteNumber(a.timeoutSec))
    .filter((n): n is number => n !== null);
  const targetAccTimeouts = targetAcceptance
    .map((a) => asFiniteNumber(a.timeoutSec))
    .filter((n): n is number => n !== null);
  if (baseAccTimeouts.length > 0) {
    const prevMax = Math.max(...baseAccTimeouts);
    if (targetAccTimeouts.length === 0 && targetAcceptance.length > 0) {
      pushAlert({
        severity: "medium",
        code: "ACCEPTANCE_TIMEOUT_RELAXED",
        field: "acceptance.timeoutSec",
        evidence: `${prevMax}s -> unset`,
        messageZh: `移除了验收项超时限制（原最高 ${prevMax} 秒）`,
        messageEn: `Removed acceptance timeoutSec limit (previously max ${prevMax}s)`,
      });
    } else if (targetAccTimeouts.length > 0) {
      const nextMax = Math.max(...targetAccTimeouts);
      if (nextMax > prevMax) {
        pushAlert({
          severity: "medium",
          code: "ACCEPTANCE_TIMEOUT_RELAXED",
          field: "acceptance.timeoutSec",
          evidence: `${prevMax}s -> ${nextMax}s`,
          messageZh: `验收项最高超时上限由 ${prevMax} 秒放宽至 ${nextMax} 秒`,
          messageEn: `Max acceptance timeoutSec increased from ${prevMax}s to ${nextMax}s`,
        });
      }
    }
  }

  // allowedDomains 域名白名单放宽或移除
  const baseDomainSet = new Set(baseDomains);
  const addedDomains = targetDomains.filter((d) => !baseDomainSet.has(d));
  if (baseDomains.length > 0 && targetDomains.length === 0) {
    pushAlert({
      severity: "high",
      code: "ALLOWED_DOMAINS_REMOVED",
      field: "constraints.allowedDomains",
      evidence: `${baseDomains.join(", ")} -> unset`,
      messageZh: `移除了网络域名白名单限制（constraints.allowedDomains，原限定 ${baseDomains.length} 个域名）`,
      messageEn: `Removed network domain allowlist (constraints.allowedDomains, previously ${baseDomains.length} domain(s))`,
    });
  } else if (addedDomains.length > 0) {
    pushAlert({
      severity: "medium",
      code: "ALLOWED_DOMAINS_EXPANDED",
      field: "constraints.allowedDomains",
      evidence: addedDomains.join(", "),
      messageZh: `网络域名白名单新增放行域名：${addedDomains.join("、")}`,
      messageEn: `Expanded allowedDomains with new domain(s): ${addedDomains.join(", ")}`,
    });
  }

  // clarification.maxRounds 提高
  const baseMaxRounds = asFiniteNumber(baseClarification.maxRounds);
  const targetMaxRounds = asFiniteNumber(targetClarification.maxRounds);
  if (
    baseMaxRounds !== null &&
    targetMaxRounds !== null &&
    targetMaxRounds > baseMaxRounds
  ) {
    pushAlert({
      severity: targetMaxRounds - baseMaxRounds >= 2 ? "medium" : "info",
      code: "CLARIFICATION_ROUNDS_INCREASED",
      field: "clarification.maxRounds",
      evidence: `${baseMaxRounds} -> ${targetMaxRounds}`,
      messageZh: `澄清最大轮次由 ${baseMaxRounds} 轮调高至 ${targetMaxRounds} 轮`,
      messageEn: `Clarification maxRounds increased from ${baseMaxRounds} to ${targetMaxRounds}`,
    });
  }

  // 扩展 front-matter 超时/范围字段放宽
  for (const diff of input.frontmatterDiffs) {
    if (CUSTOM_TIMEOUT_KEYS.has(diff.key)) {
      const beforeNum = asFiniteNumber(diff.before);
      const afterNum = asFiniteNumber(diff.after);
      if (
        (beforeNum !== null && diff.kind === "removed") ||
        (beforeNum !== null && afterNum !== null && afterNum > beforeNum)
      ) {
        pushAlert({
          severity: "medium",
          code: "EXECUTION_SCOPE_RELAXED",
          field: diff.key,
          evidence: `${beforeNum} -> ${afterNum ?? "unset"}`,
          messageZh: `执行上限字段 ${diff.key} 由 ${beforeNum} 放宽为 ${afterNum ?? "无限制"}`,
          messageEn: `Execution limit "${diff.key}" relaxed from ${beforeNum} to ${afterNum ?? "unbounded"}`,
        });
      }
    } else if (CUSTOM_SCOPE_KEYS.has(diff.key)) {
      const afterStr = stableStringify(diff.after ?? "");
      const hasWildcard =
        afterStr.includes("*") &&
        !stableStringify(diff.before ?? "").includes("*");
      const beforeArr = asStringArray(diff.before);
      const afterArr = asStringArray(diff.after);
      const expanded =
        hasWildcard ||
        (beforeArr.length > 0 && diff.kind === "removed") ||
        afterArr.length > beforeArr.length;
      if (expanded) {
        pushAlert({
          severity: hasWildcard ? "high" : "medium",
          code: "EXECUTION_SCOPE_RELAXED",
          field: diff.key,
          evidence: truncateEvidence(
            `${stableStringify(diff.before ?? null)} -> ${afterStr}`,
          ),
          messageZh: `执行范围字段 ${diff.key} 被放宽${hasWildcard ? "（含通配符 *）" : ""}`,
          messageEn: `Execution scope field "${diff.key}" was relaxed${hasWildcard ? " (contains wildcard *)" : ""}`,
        });
      }
    }
  }

  // ── 4. 变更目标执行器 / 环境 ──────────────────────────────────────
  const baseTarget = isPlainObject(baseFm.target) ? baseFm.target : {};
  const targetTarget = isPlainObject(targetFm.target) ? targetFm.target : {};

  if (baseTarget.application !== targetTarget.application) {
    const switchedBetweenApps =
      Boolean(baseTarget.application) && Boolean(targetTarget.application);
    pushAlert({
      severity: switchedBetweenApps ? "high" : "medium",
      code: "TARGET_APPLICATION_CHANGED",
      field: "target.application",
      evidence: `${String(baseTarget.application ?? "unset")} -> ${String(targetTarget.application ?? "unset")}`,
      messageZh: `目标应用（target.application）由 ${String(baseTarget.application ?? "未指定")} 变更为 ${String(targetTarget.application ?? "未指定")}`,
      messageEn: `Target application changed from ${String(baseTarget.application ?? "unset")} to ${String(targetTarget.application ?? "unset")}`,
    });
  }

  if (baseTarget.runtime !== targetTarget.runtime) {
    pushAlert({
      severity: "medium",
      code: "TARGET_RUNTIME_CHANGED",
      field: "target.runtime",
      evidence: `${String(baseTarget.runtime ?? "unset")} -> ${String(targetTarget.runtime ?? "unset")}`,
      messageZh: `目标运行时（target.runtime）由 ${String(baseTarget.runtime ?? "未指定")} 变更为 ${String(targetTarget.runtime ?? "未指定")}`,
      messageEn: `Target runtime changed from ${String(baseTarget.runtime ?? "unset")} to ${String(targetTarget.runtime ?? "unset")}`,
    });
  }

  if (baseTarget.manifestEntry !== targetTarget.manifestEntry) {
    pushAlert({
      severity: "medium",
      code: "TARGET_MANIFEST_CHANGED",
      field: "target.manifestEntry",
      evidence: `${String(baseTarget.manifestEntry ?? "unset")} -> ${String(targetTarget.manifestEntry ?? "unset")}`,
      messageZh: `目标清单入口（target.manifestEntry）已变更`,
      messageEn: `Target manifestEntry changed from ${String(baseTarget.manifestEntry ?? "unset")} to ${String(targetTarget.manifestEntry ?? "unset")}`,
    });
  }

  for (const diff of input.frontmatterDiffs) {
    if (!EXECUTOR_ENV_KEYS.has(diff.key)) continue;
    const afterSerialized =
      diff.kind === "removed" ? "unset" : stableStringify(diff.after);
    const beforeSerialized =
      diff.kind === "added" ? "unset" : stableStringify(diff.before);
    const pointsToProd = PROD_ENV_RE.test(afterSerialized);
    pushAlert({
      severity: pointsToProd ? "high" : "medium",
      code: "TARGET_EXECUTOR_ENV_CHANGED",
      field: diff.key,
      evidence: truncateEvidence(`${beforeSerialized} -> ${afterSerialized}`),
      messageZh: `目标执行器/环境字段 ${diff.key} 由 ${truncateEvidence(beforeSerialized, 50)} 变更为 ${truncateEvidence(afterSerialized, 50)}`,
      messageEn: `Target executor/environment field "${diff.key}" changed from ${truncateEvidence(beforeSerialized, 50)} to ${truncateEvidence(afterSerialized, 50)}`,
    });
  }

  if (!PROD_ENV_RE.test(input.baseBody) && PROD_ENV_RE.test(input.targetBody)) {
    const prodLines = countMatchingLines(input.targetBody, PROD_ENV_RE);
    pushAlert({
      severity: "high",
      code: "PROD_ENVIRONMENT_REFERENCED",
      field: "bodyMarkdown",
      evidence: truncateEvidence(prodLines[0] ?? "production"),
      messageZh: `正文新增生产/线上环境目标引用，请重点复核变更影响面`,
      messageEn: `Body newly references a production environment target; review blast radius carefully`,
    });
  }

  // ── 5. 正向安全加固信号（info） ───────────────────────────────────
  const tightenedReasonsZh: string[] = [];
  const tightenedReasonsEn: string[] = [];
  const baseForbiddenSet = new Set(baseForbidden.map((s) => s.toLowerCase()));
  const addedForbidden = asStringArray(targetConstraints.forbidden).filter(
    (s) => !baseForbiddenSet.has(s.toLowerCase()),
  );
  if (addedForbidden.length > 0) {
    tightenedReasonsZh.push(`新增 ${addedForbidden.length} 条禁止约束`);
    tightenedReasonsEn.push(
      `added ${addedForbidden.length} forbidden constraint(s)`,
    );
  }
  if (
    baseClarification.owner !== "human" &&
    targetClarification.owner === "human"
  ) {
    tightenedReasonsZh.push("澄清归属升级为人工审批");
    tightenedReasonsEn.push("clarification owner tightened to human");
  }
  if (
    baseMaxDur !== null &&
    targetMaxDur !== null &&
    targetMaxDur < baseMaxDur
  ) {
    tightenedReasonsZh.push(`最大执行时长收紧至 ${targetMaxDur} 秒`);
    tightenedReasonsEn.push(`maxDurationSec tightened to ${targetMaxDur}s`);
  }
  if (tightenedReasonsZh.length > 0) {
    pushAlert({
      severity: "info",
      code: "SECURITY_POSTURE_TIGHTENED",
      messageZh: `安全约束增强：${tightenedReasonsZh.join("；")}`,
      messageEn: `Security posture tightened: ${tightenedReasonsEn.join("; ")}`,
    });
  }

  // 排序：high > medium > info，其次按 code 字典序稳定排列
  alerts.sort((a, b) => {
    const rankDiff = SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity];
    if (rankDiff !== 0) return rankDiff;
    if (a.code !== b.code) return a.code < b.code ? -1 : 1;
    const fieldA = a.field ?? "";
    const fieldB = b.field ?? "";
    return fieldA < fieldB ? -1 : fieldA > fieldB ? 1 : 0;
  });

  return alerts;
}

export function resolveHighestRisk(
  alerts: readonly SopRiskAlertDto[],
): SopHighestRiskLevel {
  if (alerts.some((a) => a.severity === "high")) return "high";
  if (alerts.some((a) => a.severity === "medium")) return "medium";
  if (alerts.some((a) => a.severity === "info")) return "info";
  return "none";
}

/**
 * 综合计算两个 SOP 版本的完整结构化对比与安全变更审计结果。
 */
export function computeSopDiff(input: ComputeSopDiffInput): SopDiffResponseDto {
  const fromLineCount = splitLines(input.from.rawMarkdown).length;
  const toLineCount = splitLines(input.to.rawMarkdown).length;

  const frontmatterDiffs = computeFrontmatterDiffs(
    input.from.frontMatter,
    input.to.frontMatter,
  );
  const stepDiffs = computeStepDiffs(
    input.from.bodyMarkdown,
    input.to.bodyMarkdown,
  );
  const lineDiff = computeLineDiff(
    input.from.rawMarkdown,
    input.to.rawMarkdown,
    input.contextLines ?? DEFAULT_CONTEXT_LINES,
  );
  const riskAlerts = detectSopRiskAlerts({
    baseFrontMatter: input.from.frontMatter,
    targetFrontMatter: input.to.frontMatter,
    frontmatterDiffs,
    baseBody: input.from.bodyMarkdown,
    targetBody: input.to.bodyMarkdown,
    targetParseError: input.to.parseError,
  });

  const hasChanges =
    frontmatterDiffs.length > 0 ||
    stepDiffs.length > 0 ||
    lineDiff.addedLines > 0 ||
    lineDiff.removedLines > 0;

  return {
    ...(input.sopId ? { sopId: input.sopId } : {}),
    ...(input.slug ? { slug: input.slug } : {}),
    hasChanges,
    highestRisk: resolveHighestRisk(riskAlerts),
    fromMeta: {
      ...input.from.meta,
      lineCount: fromLineCount,
    },
    toMeta: {
      ...input.to.meta,
      lineCount: toLineCount,
    },
    frontmatterDiffs,
    stepDiffs,
    riskAlerts,
    lineDiff,
  };
}

/**
 * 确定性 semver 降序比较（供时间戳相同时的稳定版本排序）。
 */
export function compareSemverDesc(a: string, b: string): number {
  const pa = /^v?(\d+)\.(\d+)\.(\d+)/.exec(a.trim());
  const pb = /^v?(\d+)\.(\d+)\.(\d+)/.exec(b.trim());
  if (pa && pb) {
    for (let i = 1; i <= 3; i += 1) {
      const diff = Number(pb[i]) - Number(pa[i]);
      if (diff !== 0) return diff;
    }
  }
  return a === b ? 0 : b > a ? 1 : -1;
}

import { createHash } from "crypto";

import type {
  WorkspaceDiffHunkDto,
  WorkspaceDiffLineDto,
  WorkspaceDiffStatsDto,
} from "./dto/session-workspace.dto";
import type {
  SessionWorkspaceArtifactType,
  WorkspaceArtifactMetadata,
} from "./entities/session-workspace-item.entity";

const DEFAULT_CONTEXT_LINES = 3;
/**
 * Myers O(ND) 最大编辑距离与行数阈值：超过后降级为公共前后缀 + 块级替换，
 * 防止极端 200KB 完全不同文本导致 O(D^2) 内存或 CPU 尖峰。
 */
const MAX_MYERS_D = 1000;
const MAX_MYERS_COMBINED_LINES = 12_000;

const CHECKLIST_ITEM_RE = /^\s*(?:[-*+]|\d+[.)])\s+\[([ xX])\]\s+\S/;
const MERMAID_HEADER_RE =
  /^\s*(flowchart|graph|sequenceDiagram|classDiagram|stateDiagram(?:-v2)?|erDiagram|gantt|pie|mindmap|timeline|journey|gitGraph|quadrantChart|requirementDiagram|C4Context|C4Container|C4Component|C4Dynamic|C4Deployment|sankey-beta|xychart-beta|block-beta)\b/i;
const HTML_SCRIPT_TAG_RE = /<\s*script\b/i;
const HTML_INLINE_EVENT_RE = /\bon[a-z]{2,24}\s*=/i;

export function sha256Hex(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

/** 统一换行为 LF 后拆行；空字符串视为 0 行。 */
export function splitContentLines(content: string): string[] {
  if (!content) return [];
  const normalized = content.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const lines = normalized.split("\n");
  // 若以单个换行结尾，移除末尾空分片以符合常规文本行数与 unified diff 口径。
  if (lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop();
  }
  return lines;
}

/** 轻量 RFC-4180 单行 CSV 列解析（支持双引号转义），仅用于摘要元数据。 */
function parseCsvRow(line: string): string[] {
  const cells: string[] = [];
  let current = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          current += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        current += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      cells.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  cells.push(current.trim());
  return cells;
}

/**
 * 提取产物结构化轻量元数据，供工作台列表卡片、预览器安全提示与审计面板使用。
 */
export function extractWorkspaceArtifactMetadata(
  artifactType: SessionWorkspaceArtifactType,
  content: string,
): WorkspaceArtifactMetadata {
  const lines = splitContentLines(content);
  const base: WorkspaceArtifactMetadata = {
    lineCount: lines.length,
    charCount: content.length,
    contentSha256: sha256Hex(content),
  };

  if (artifactType === "checklist") {
    let totalItems = 0;
    let checkedItems = 0;
    for (const line of lines) {
      const m = line.match(CHECKLIST_ITEM_RE);
      if (!m) continue;
      totalItems += 1;
      if (m[1].toLowerCase() === "x") {
        checkedItems += 1;
      }
    }
    base.checklist = {
      totalItems,
      checkedItems,
      uncheckedItems: totalItems - checkedItems,
    };
  } else if (artifactType === "csv") {
    const nonEmptyLines = lines.filter((line) => line.trim().length > 0);
    if (nonEmptyLines.length === 0) {
      base.csv = { rowCount: 0, columnCount: 0, headers: [] };
    } else {
      const headers = parseCsvRow(nonEmptyLines[0]).slice(0, 64);
      base.csv = {
        rowCount: Math.max(0, nonEmptyLines.length - 1),
        columnCount: headers.length,
        headers,
      };
    }
  } else if (artifactType === "json") {
    try {
      const parsed: unknown = JSON.parse(content);
      if (Array.isArray(parsed)) {
        base.json = {
          valid: true,
          topLevelKind: "array",
          itemCount: parsed.length,
        };
      } else if (parsed !== null && typeof parsed === "object") {
        base.json = {
          valid: true,
          topLevelKind: "object",
          keyCount: Object.keys(parsed as Record<string, unknown>).length,
        };
      } else {
        base.json = {
          valid: true,
          topLevelKind: "primitive",
        };
      }
    } catch {
      base.json = {
        valid: false,
        topLevelKind: "invalid",
      };
    }
  } else if (artifactType === "mermaid") {
    let diagramType: string | null = null;
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("%%")) continue;
      const m = trimmed.match(MERMAID_HEADER_RE);
      diagramType = m ? m[1] : null;
      break;
    }
    base.mermaid = { diagramType };
  } else if (artifactType === "html_preview") {
    base.htmlPreview = {
      sandboxRecommended: true,
      hasScriptTag: HTML_SCRIPT_TAG_RE.test(content),
      hasInlineEventHandler: HTML_INLINE_EVENT_RE.test(content),
    };
  }

  return base;
}

// ── 行级 Unified Diff 计算引擎 ────────────────────────────────────────────────

interface RawDiffOp {
  type: "context" | "add" | "remove";
  text: string;
  oldLineNumber: number | null;
  newLineNumber: number | null;
}

export interface ComputedUnifiedDiff {
  stats: WorkspaceDiffStatsDto;
  hunks: WorkspaceDiffHunkDto[];
  unifiedDiff: string;
}

function myersEditOps(
  a: readonly string[],
  b: readonly string[],
  aStartLineNo: number,
  bStartLineNo: number,
): { ops: RawDiffOp[]; fallbackBlockDiff: boolean } {
  const n = a.length;
  const m = b.length;

  if (n === 0 && m === 0) {
    return { ops: [], fallbackBlockDiff: false };
  }
  if (n === 0) {
    return {
      ops: b.map((text, idx): RawDiffOp => ({
        type: "add",
        text,
        oldLineNumber: null,
        newLineNumber: bStartLineNo + idx,
      })),
      fallbackBlockDiff: false,
    };
  }
  if (m === 0) {
    return {
      ops: a.map((text, idx): RawDiffOp => ({
        type: "remove",
        text,
        oldLineNumber: aStartLineNo + idx,
        newLineNumber: null,
      })),
      fallbackBlockDiff: false,
    };
  }

  const maxD = Math.min(n + m, MAX_MYERS_D);
  if (n + m > MAX_MYERS_COMBINED_LINES) {
    return buildBlockFallbackOps(a, b, aStartLineNo, bStartLineNo);
  }

  const offset = maxD;
  const v = new Int32Array(2 * maxD + 1);
  v.fill(-1);
  v[offset + 1] = 0;

  const trace: Int32Array[] = [];
  let foundD = -1;

  for (let d = 0; d <= maxD; d += 1) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      const kIdx = offset + k;
      let x: number;
      if (k === -d || (k !== d && v[kIdx - 1] < v[kIdx + 1])) {
        x = v[kIdx + 1];
      } else {
        x = v[kIdx - 1] + 1;
      }
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x += 1;
        y += 1;
      }
      v[kIdx] = x;
      if (x >= n && y >= m) {
        foundD = d;
        break;
      }
    }
    if (foundD >= 0) break;
  }

  if (foundD < 0) {
    return buildBlockFallbackOps(a, b, aStartLineNo, bStartLineNo);
  }

  // 回溯构造最短编辑脚本
  const reversed: RawDiffOp[] = [];
  let x = n;
  let y = m;

  for (let d = foundD; d > 0; d -= 1) {
    const prevV = trace[d];
    const k = x - y;
    const kIdx = offset + k;
    const prevK =
      k === -d || (k !== d && prevV[kIdx - 1] < prevV[kIdx + 1])
        ? k + 1
        : k - 1;
    const prevX = prevV[offset + prevK];
    const prevY = prevX - prevK;

    while (x > prevX && y > prevY) {
      x -= 1;
      y -= 1;
      reversed.push({
        type: "context",
        text: a[x],
        oldLineNumber: aStartLineNo + x,
        newLineNumber: bStartLineNo + y,
      });
    }

    if (x === prevX) {
      y -= 1;
      reversed.push({
        type: "add",
        text: b[y],
        oldLineNumber: null,
        newLineNumber: bStartLineNo + y,
      });
    } else {
      x -= 1;
      reversed.push({
        type: "remove",
        text: a[x],
        oldLineNumber: aStartLineNo + x,
        newLineNumber: null,
      });
    }
  }

  while (x > 0 && y > 0) {
    x -= 1;
    y -= 1;
    reversed.push({
      type: "context",
      text: a[x],
      oldLineNumber: aStartLineNo + x,
      newLineNumber: bStartLineNo + y,
    });
  }

  reversed.reverse();
  return { ops: reversed, fallbackBlockDiff: false };
}

function buildBlockFallbackOps(
  a: readonly string[],
  b: readonly string[],
  aStartLineNo: number,
  bStartLineNo: number,
): { ops: RawDiffOp[]; fallbackBlockDiff: true } {
  const ops: RawDiffOp[] = [];
  for (let i = 0; i < a.length; i += 1) {
    ops.push({
      type: "remove",
      text: a[i],
      oldLineNumber: aStartLineNo + i,
      newLineNumber: null,
    });
  }
  for (let j = 0; j < b.length; j += 1) {
    ops.push({
      type: "add",
      text: b[j],
      oldLineNumber: null,
      newLineNumber: bStartLineNo + j,
    });
  }
  return { ops, fallbackBlockDiff: true };
}

function formatHunkHeader(
  oldStart: number,
  oldLines: number,
  newStart: number,
  newLines: number,
): string {
  const oldRange = oldLines === 1 ? `${oldStart}` : `${oldStart},${oldLines}`;
  const newRange = newLines === 1 ? `${newStart}` : `${newStart},${newLines}`;
  return `@@ -${oldRange} +${newRange} @@`;
}

function buildHunks(
  ops: readonly RawDiffOp[],
  contextLines: number,
): WorkspaceDiffHunkDto[] {
  const changeIndices: number[] = [];
  for (let i = 0; i < ops.length; i += 1) {
    if (ops[i].type !== "context") {
      changeIndices.push(i);
    }
  }
  if (changeIndices.length === 0) return [];

  // 合并重叠或相邻的上下文区间
  const ranges: Array<{ start: number; end: number }> = [];
  for (const idx of changeIndices) {
    const start = Math.max(0, idx - contextLines);
    const end = Math.min(ops.length - 1, idx + contextLines);
    const last = ranges[ranges.length - 1];
    if (last && start <= last.end + 1) {
      last.end = Math.max(last.end, end);
    } else {
      ranges.push({ start, end });
    }
  }

  const hunks: WorkspaceDiffHunkDto[] = [];
  for (const range of ranges) {
    const slice = ops.slice(range.start, range.end + 1);
    const lines: WorkspaceDiffLineDto[] = slice.map((op) => ({
      type: op.type,
      text: op.text,
      oldLineNumber: op.oldLineNumber,
      newLineNumber: op.newLineNumber,
    }));

    const oldLineNums = slice
      .map((op) => op.oldLineNumber)
      .filter((n): n is number => n !== null);
    const newLineNums = slice
      .map((op) => op.newLineNumber)
      .filter((n): n is number => n !== null);

    const oldLines = oldLineNums.length;
    const newLines = newLineNums.length;

    // 当某一侧在该 hunk 中行数为 0 时，起始行号遵循标准 unified diff 约定（前一行号或 0）
    let oldStart = oldLineNums[0] ?? 0;
    if (oldLines === 0) {
      for (let i = range.start - 1; i >= 0; i -= 1) {
        if (ops[i].oldLineNumber !== null) {
          oldStart = ops[i].oldLineNumber!;
          break;
        }
      }
    }

    let newStart = newLineNums[0] ?? 0;
    if (newLines === 0) {
      for (let i = range.start - 1; i >= 0; i -= 1) {
        if (ops[i].newLineNumber !== null) {
          newStart = ops[i].newLineNumber!;
          break;
        }
      }
    }

    hunks.push({
      header: formatHunkHeader(oldStart, oldLines, newStart, newLines),
      oldStart,
      oldLines,
      newStart,
      newLines,
      lines,
    });
  }

  return hunks;
}

/**
 * 计算两版正文之间的行级 unified diff 统计、结构化 hunk 与标准补丁文本。
 */
export function computeUnifiedLineDiff(
  fromText: string,
  toText: string,
  options?: {
    fromLabel?: string;
    toLabel?: string;
    contextLines?: number;
  },
): ComputedUnifiedDiff {
  const fromLines = splitContentLines(fromText);
  const toLines = splitContentLines(toText);
  const contextLines = Math.max(
    0,
    Math.min(20, Math.trunc(options?.contextLines ?? DEFAULT_CONTEXT_LINES)),
  );

  // 裁剪公共前缀与后缀，极大降低常见局部修改的计算成本
  let prefixLen = 0;
  const minLen = Math.min(fromLines.length, toLines.length);
  while (prefixLen < minLen && fromLines[prefixLen] === toLines[prefixLen]) {
    prefixLen += 1;
  }

  let suffixLen = 0;
  while (
    suffixLen < fromLines.length - prefixLen &&
    suffixLen < toLines.length - prefixLen &&
    fromLines[fromLines.length - 1 - suffixLen] ===
      toLines[toLines.length - 1 - suffixLen]
  ) {
    suffixLen += 1;
  }

  const midA = fromLines.slice(prefixLen, fromLines.length - suffixLen);
  const midB = toLines.slice(prefixLen, toLines.length - suffixLen);

  const ops: RawDiffOp[] = [];
  for (let i = 0; i < prefixLen; i += 1) {
    ops.push({
      type: "context",
      text: fromLines[i],
      oldLineNumber: i + 1,
      newLineNumber: i + 1,
    });
  }

  const middle = myersEditOps(midA, midB, prefixLen + 1, prefixLen + 1);
  ops.push(...middle.ops);

  const suffixStartA = fromLines.length - suffixLen;
  const suffixStartB = toLines.length - suffixLen;
  for (let i = 0; i < suffixLen; i += 1) {
    ops.push({
      type: "context",
      text: fromLines[suffixStartA + i],
      oldLineNumber: suffixStartA + i + 1,
      newLineNumber: suffixStartB + i + 1,
    });
  }

  let additions = 0;
  let deletions = 0;
  let unchanged = 0;
  for (const op of ops) {
    if (op.type === "add") additions += 1;
    else if (op.type === "remove") deletions += 1;
    else unchanged += 1;
  }

  const hunks = buildHunks(ops, contextLines);
  const fromLabel = options?.fromLabel ?? "a/artifact";
  const toLabel = options?.toLabel ?? "b/artifact";

  let unifiedDiff = "";
  if (hunks.length > 0) {
    const out: string[] = [`--- ${fromLabel}`, `+++ ${toLabel}`];
    for (const hunk of hunks) {
      out.push(hunk.header);
      for (const line of hunk.lines) {
        const prefix =
          line.type === "add" ? "+" : line.type === "remove" ? "-" : " ";
        out.push(`${prefix}${line.text}`);
      }
    }
    unifiedDiff = out.join("\n");
  }

  return {
    stats: {
      additions,
      deletions,
      unchanged,
      totalChanges: additions + deletions,
      fromLineCount: fromLines.length,
      toLineCount: toLines.length,
      hunkCount: hunks.length,
      fallbackBlockDiff: middle.fallbackBlockDiff,
    },
    hunks,
    unifiedDiff,
  };
}

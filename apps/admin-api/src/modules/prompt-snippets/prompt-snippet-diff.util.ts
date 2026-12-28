import type { PromptSnippetVariable } from "./entities/prompt-snippet.entity";

export type PromptSnippetDiffLineKind = "context" | "add" | "remove";

export interface PromptSnippetDiffLine {
  kind: PromptSnippetDiffLineKind;
  content: string;
  oldLineNumber: number | null;
  newLineNumber: number | null;
}

export interface PromptSnippetVersionDiffSide {
  label: string;
  version: number | null;
  title: string;
  slashCommand: string | null;
  variables: PromptSnippetVariable[];
  createdAt: string | null;
}

export interface PromptSnippetVersionDiffStats {
  added: number;
  removed: number;
  unchanged: number;
}

export interface PromptSnippetVersionDiffResult {
  snippetId: string;
  compareTo: string;
  hasChanges: boolean;
  from: PromptSnippetVersionDiffSide;
  to: PromptSnippetVersionDiffSide;
  titleChanged: boolean;
  slashCommandChanged: boolean;
  variablesChanged: boolean;
  stats: PromptSnippetVersionDiffStats;
  lines: PromptSnippetDiffLine[];
  unifiedDiff: string;
}

/** 精确 LCS 矩阵单元上限（防止超大文本触发内存/CPU 峰值）。 */
const LCS_CELL_BUDGET = 250_000;

function splitNormalizedLines(text: string): string[] {
  if (!text) return [];
  return text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
}

function stableVariablesSignature(
  variables: readonly PromptSnippetVariable[],
): string {
  return JSON.stringify(
    variables.map((v) => ({
      name: v.name,
      label: v.label ?? null,
      defaultValue: v.defaultValue ?? null,
      required: Boolean(v.required),
      placeholder: v.placeholder ?? null,
      type: v.type ?? null,
      options: v.options ?? null,
      min: v.min ?? null,
      max: v.max ?? null,
      pattern: v.pattern ?? null,
    })),
  );
}

/**
 * 计算两段文本的逐行差异（优先精确 LCS；超预算时自动前后缀收口 + 块级退避，O(m+n) 保底）。
 */
export function computePromptLineDiff(
  fromText: string,
  toText: string,
): {
  lines: PromptSnippetDiffLine[];
  stats: PromptSnippetVersionDiffStats;
} {
  const a = splitNormalizedLines(fromText);
  const b = splitNormalizedLines(toText);

  // 先剥离公共前缀与公共后缀，显著缩小 DP 矩阵尺寸
  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) {
    prefix += 1;
  }

  let suffix = 0;
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const lines: PromptSnippetDiffLine[] = [];
  for (let i = 0; i < prefix; i += 1) {
    lines.push({
      kind: "context",
      content: a[i],
      oldLineNumber: i + 1,
      newLineNumber: i + 1,
    });
  }

  const midA = a.slice(prefix, a.length - suffix);
  const midB = b.slice(prefix, b.length - suffix);

  if (midA.length === 0) {
    for (let j = 0; j < midB.length; j += 1) {
      lines.push({
        kind: "add",
        content: midB[j],
        oldLineNumber: null,
        newLineNumber: prefix + j + 1,
      });
    }
  } else if (midB.length === 0) {
    for (let i = 0; i < midA.length; i += 1) {
      lines.push({
        kind: "remove",
        content: midA[i],
        oldLineNumber: prefix + i + 1,
        newLineNumber: null,
      });
    }
  } else if (midA.length * midB.length <= LCS_CELL_BUDGET) {
    const m = midA.length;
    const n = midB.length;
    const cols = n + 1;
    const dp = new Int32Array((m + 1) * cols);

    for (let i = m - 1; i >= 0; i -= 1) {
      const rowOffset = i * cols;
      const nextRowOffset = (i + 1) * cols;
      for (let j = n - 1; j >= 0; j -= 1) {
        if (midA[i] === midB[j]) {
          dp[rowOffset + j] = dp[nextRowOffset + j + 1] + 1;
        } else {
          const down = dp[nextRowOffset + j];
          const right = dp[rowOffset + j + 1];
          dp[rowOffset + j] = down >= right ? down : right;
        }
      }
    }

    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (midA[i] === midB[j]) {
        lines.push({
          kind: "context",
          content: midA[i],
          oldLineNumber: prefix + i + 1,
          newLineNumber: prefix + j + 1,
        });
        i += 1;
        j += 1;
      } else if (dp[(i + 1) * cols + j] >= dp[i * cols + j + 1]) {
        lines.push({
          kind: "remove",
          content: midA[i],
          oldLineNumber: prefix + i + 1,
          newLineNumber: null,
        });
        i += 1;
      } else {
        lines.push({
          kind: "add",
          content: midB[j],
          oldLineNumber: null,
          newLineNumber: prefix + j + 1,
        });
        j += 1;
      }
    }
    while (i < m) {
      lines.push({
        kind: "remove",
        content: midA[i],
        oldLineNumber: prefix + i + 1,
        newLineNumber: null,
      });
      i += 1;
    }
    while (j < n) {
      lines.push({
        kind: "add",
        content: midB[j],
        oldLineNumber: null,
        newLineNumber: prefix + j + 1,
      });
      j += 1;
    }
  } else {
    // 超预算退避：先列删除块再列新增块，保证线性耗时
    for (let i = 0; i < midA.length; i += 1) {
      lines.push({
        kind: "remove",
        content: midA[i],
        oldLineNumber: prefix + i + 1,
        newLineNumber: null,
      });
    }
    for (let j = 0; j < midB.length; j += 1) {
      lines.push({
        kind: "add",
        content: midB[j],
        oldLineNumber: null,
        newLineNumber: prefix + j + 1,
      });
    }
  }

  for (let k = 0; k < suffix; k += 1) {
    const oldIdx = a.length - suffix + k;
    const newIdx = b.length - suffix + k;
    lines.push({
      kind: "context",
      content: a[oldIdx],
      oldLineNumber: oldIdx + 1,
      newLineNumber: newIdx + 1,
    });
  }

  let added = 0;
  let removed = 0;
  let unchanged = 0;
  for (const line of lines) {
    if (line.kind === "add") added += 1;
    else if (line.kind === "remove") removed += 1;
    else unchanged += 1;
  }

  return { lines, stats: { added, removed, unchanged } };
}

export function buildVersionDiffResult(input: {
  snippetId: string;
  compareTo: string;
  from: PromptSnippetVersionDiffSide & { content: string };
  to: PromptSnippetVersionDiffSide & { content: string };
}): PromptSnippetVersionDiffResult {
  const { lines, stats } = computePromptLineDiff(
    input.from.content,
    input.to.content,
  );
  const titleChanged = input.from.title !== input.to.title;
  const slashCommandChanged =
    (input.from.slashCommand ?? null) !== (input.to.slashCommand ?? null);
  const variablesChanged =
    stableVariablesSignature(input.from.variables) !==
    stableVariablesSignature(input.to.variables);
  const hasChanges =
    stats.added > 0 ||
    stats.removed > 0 ||
    titleChanged ||
    slashCommandChanged ||
    variablesChanged;

  const unifiedLines = [
    `--- ${input.from.label}`,
    `+++ ${input.to.label}`,
    ...lines.map((line) => {
      const prefix =
        line.kind === "add" ? "+" : line.kind === "remove" ? "-" : " ";
      return `${prefix}${line.content}`;
    }),
  ];

  return {
    snippetId: input.snippetId,
    compareTo: input.compareTo,
    hasChanges,
    from: {
      label: input.from.label,
      version: input.from.version,
      title: input.from.title,
      slashCommand: input.from.slashCommand,
      variables: input.from.variables,
      createdAt: input.from.createdAt,
    },
    to: {
      label: input.to.label,
      version: input.to.version,
      title: input.to.title,
      slashCommand: input.to.slashCommand,
      variables: input.to.variables,
      createdAt: input.to.createdAt,
    },
    titleChanged,
    slashCommandChanged,
    variablesChanged,
    stats,
    lines,
    unifiedDiff: unifiedLines.join("\n"),
  };
}

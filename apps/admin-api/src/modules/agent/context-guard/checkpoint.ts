/**
 * W5-5：压缩 checkpoint 标记（纯函数、无 DB / 状态依赖）。
 *
 * ## 背景与存储口径
 *
 * `MultimodalMessage` 与 `agent_steps` 落库列都没有独立 metadata 字段，压缩摘要
 * 消息只能借 `content` 首行稳定定界标记机检身份，不新增 DB schema。
 *
 * 标记首行形态：
 * ```
 * [context-checkpoint digest=<8hex> constraints=<n>]
 * 约束索引：约束一；约束二
 *
 * <原始压缩摘要正文>
 * ```
 *
 * ## 二次压缩安全
 *
 * 重放或二次压缩时，先 `parseCheckpoint` 识别既有摘要消息：它是压缩产物，不是
 * 原始用户事实，不得再被当成普通对话条目叠加进新一轮摘要；`stripCheckpoint`
 * 可取回底层摘要正文用于合并 / 展示。
 */

/** 标记首行前缀（机检识别用，保持稳定，不要改名）。 */
export const CHECKPOINT_PREFIX = "[context-checkpoint";

/** 约束索引行前缀。 */
const CONSTRAINT_LINE_PREFIX = "约束索引：";

/** checkpoint 解析结果。 */
export interface CheckpointInfo {
  /** 是否为压缩 checkpoint 消息。 */
  isCheckpoint: boolean;
  /** 摘要正文的 FNV-1a 8 位摘要（对账句柄）；非 checkpoint 为空串。 */
  digest: string;
  /** 索引到的约束条目数。 */
  constraintCount: number;
  /** 约束条目原文（去重保序）。 */
  constraints: string[];
}

/** FNV-1a 32 位摘要，输出 8 位十六进制。 */
export function fnv1aHex(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

/** 从受保护消息里抽取关键约束条目（scope / 预算 / 在途任务 / 权限范围类行）。 */
export function extractConstraints(
  contents: readonly string[],
  maxEntries = 5,
  maxChars = 60,
): string[] {
  const keyword = /(约束|范围|scope|预算|任务|权限|角色|限制|禁止|允许)/i;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const text of contents) {
    for (const rawLine of String(text ?? "").split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || !keyword.test(line)) continue;
      const entry =
        line.length > maxChars ? `${line.slice(0, maxChars)}…` : line;
      if (seen.has(entry)) continue;
      seen.add(entry);
      out.push(entry);
      if (out.length >= maxEntries) return out;
    }
  }
  return out;
}

/** 生成带 checkpoint 标记的摘要正文。 */
export function buildCheckpointContent(
  digestText: string,
  constraints: readonly string[],
): string {
  const digest = fnv1aHex(digestText);
  const header = `${CHECKPOINT_PREFIX} digest=${digest} constraints=${constraints.length}]`;
  const lines = [header];
  if (constraints.length > 0) {
    lines.push(`${CONSTRAINT_LINE_PREFIX}${constraints.join("；")}`);
  }
  lines.push("");
  lines.push(digestText);
  return lines.join("\n");
}

/** 解析 checkpoint 消息内容；非 checkpoint 返回 `isCheckpoint: false`。 */
export function parseCheckpoint(content: string): CheckpointInfo {
  const text = String(content ?? "");
  const firstLine = text.split(/\r?\n/, 1)[0] ?? "";
  if (!firstLine.startsWith(CHECKPOINT_PREFIX)) {
    return {
      isCheckpoint: false,
      digest: "",
      constraintCount: 0,
      constraints: [],
    };
  }
  const digestMatch = firstLine.match(/digest=([0-9a-f]{8})/);
  const countMatch = firstLine.match(/constraints=(\d+)/);
  const constraintLine = text
    .split(/\r?\n/)
    .find((line) => line.startsWith(CONSTRAINT_LINE_PREFIX));
  const constraints = constraintLine
    ? constraintLine
        .slice(CONSTRAINT_LINE_PREFIX.length)
        .split("；")
        .filter(Boolean)
    : [];
  return {
    isCheckpoint: true,
    digest: digestMatch?.[1] ?? "",
    constraintCount: Number.parseInt(countMatch?.[1] ?? "0", 10),
    constraints,
  };
}

/** 判断一条消息内容是否为 checkpoint 摘要（便捷谓词）。 */
export function isCheckpointContent(content: string): boolean {
  return parseCheckpoint(content).isCheckpoint;
}

/** 取回 checkpoint 底层摘要正文（去掉首行标记与约束索引行）。 */
export function stripCheckpoint(content: string): string {
  const info = parseCheckpoint(content);
  if (!info.isCheckpoint) return String(content ?? "");
  const lines = String(content ?? "").split(/\r?\n/);
  const body = lines.filter((line, idx) => {
    if (idx === 0) return false;
    if (line.startsWith(CONSTRAINT_LINE_PREFIX)) return false;
    return true;
  });
  // 去掉头部空行后保留正文。
  while (body.length > 0 && body[0].trim() === "") body.shift();
  return body.join("\n");
}

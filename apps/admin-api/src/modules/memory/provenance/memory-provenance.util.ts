/**
 * Wave 21（w21-memory-provenance）· 记忆来源血缘的纯函数。
 *
 * 约定：origin 的「同一性」= memoryId + sessionId + messageSeq + sourceType +
 * sourceId 五元组（id / createdAt 不参与）。同一五元组只留一条；排序按
 * memoryId → sessionId → messageSeq（null 最前）→ sourceType → sourceId，
 * 保证不同调用方得到同一份规范形态。
 */

export interface MemoryOriginEntry {
  memoryId: string;
  sessionId: string;
  messageSeq?: number | null;
  sourceType: string;
  sourceId?: string | null;
}

/** origin 的稳定去重键（\u0000 分隔，避免字段内容含分隔符串键）。 */
export function originKey(entry: MemoryOriginEntry): string {
  const seq =
    entry.messageSeq === null || entry.messageSeq === undefined
      ? ""
      : String(entry.messageSeq);
  const sourceId =
    entry.sourceId === null || entry.sourceId === undefined
      ? ""
      : String(entry.sourceId);
  return [
    entry.memoryId,
    entry.sessionId,
    seq,
    entry.sourceType,
    sourceId,
  ].join("\u0000");
}

function textCompare(a: unknown, b: unknown): number {
  const left = a === null || a === undefined ? "" : String(a);
  const right = b === null || b === undefined ? "" : String(b);
  return left < right ? -1 : left > right ? 1 : 0;
}

function originCompare(a: MemoryOriginEntry, b: MemoryOriginEntry): number {
  const byMemory = textCompare(a.memoryId, b.memoryId);
  if (byMemory !== 0) return byMemory;
  const bySession = textCompare(a.sessionId, b.sessionId);
  if (bySession !== 0) return bySession;
  const seqA =
    a.messageSeq === null || a.messageSeq === undefined ? -1 : a.messageSeq;
  const seqB =
    b.messageSeq === null || b.messageSeq === undefined ? -1 : b.messageSeq;
  if (seqA !== seqB) return seqA - seqB;
  const bySourceType = textCompare(a.sourceType, b.sourceType);
  if (bySourceType !== 0) return bySourceType;
  return textCompare(a.sourceId, b.sourceId);
}

/**
 * 去重 + 排序：返回新数组（不修改入参）。重复的判定是 originKey 五元组；
 * 同键保留首次出现的对象。
 */
export function normalizeOrigins<T extends MemoryOriginEntry>(
  entries: readonly T[] | null | undefined,
): T[] {
  if (!entries) return [];
  const seen = new Set<string>();
  const unique: T[] = [];
  for (const entry of entries) {
    if (!entry) continue;
    const key = originKey(entry);
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(entry);
  }
  return unique.sort(originCompare);
}

/**
 * 按源会话命中：返回 `origins` 中 sessionId === 给定值 的所有 memoryId
 * （集合去重，便于直接做「可删 memory 清单」preview）。
 */
export function wouldForget(
  origins: readonly MemoryOriginEntry[] | null | undefined,
  sessionId: string,
): Set<string> {
  const matched = new Set<string>();
  for (const origin of normalizeOrigins(origins)) {
    if (origin.sessionId === sessionId) matched.add(origin.memoryId);
  }
  return matched;
}

/**
 * 合并两条记忆的 origins：并集去重（合并后存活的一侧原样继承双方的来源）。
 * 入参不被修改；返回规范排序后的新数组。
 */
export function mergeOriginSets<T extends MemoryOriginEntry>(
  a: readonly T[] | null | undefined,
  b: readonly T[] | null | undefined,
): T[] {
  return normalizeOrigins([...(a ?? []), ...(b ?? [])]);
}

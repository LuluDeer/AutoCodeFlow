/**
 * W5-5：同参重复成功调用 advisory 计数（纯函数 + 有界内存小类）。
 *
 * ## 语义口径
 *
 * - 计数键：`(sessionId, toolName, 参数摘要 digest)` 三者独立成键；换不同参数调用
 *   落在不同键上，互不干扰；不同会话互不干扰。
 * - 提醒只提醒、不阻断：advisory 与 doom-loop 熔断不同，命中阈值后仍允许执行，
 *   只向模型上下文追加一条「改变策略或总结结论」的提醒。
 * - 提醒节拍：每达到阈值的整数倍提醒一次（第 N、2N、3N… 次），避免刷屏；
 *   阈值 ≤ 0 时关闭，不计数也不提醒。
 *
 * ## 多副本 / 重启边界（内存态，不持久化）
 *
 * 计数只存在于本进程内存：多副本部署时各副本各自计数，不跨副本共享；进程重启
 * 后计数清零。这是 advisory（弱提醒）而非熔断闸门，不要求强一致；若后续需要跨
 * 副本精确口径，应落到 DB 台账，不要在本内存类里加分布式锁。
 */

/** 内存计数表的键上限：超出后按插入顺序淘汰最旧键，防止长会话把 Map 撑爆。 */
const MAX_KEYS = 1_000;

export interface AdvisoryRecord {
  /** 本键当前累计成功次数（含本次）；关闭阈值时为 0。 */
  count: number;
  /** 本次是否应追加 advisory 提醒。 */
  advise: boolean;
  /** 生效阈值（回显，便于日志与断言）。 */
  threshold: number;
}

/** 稳定字符串化：对象键排序、数组顺序保留；undefined / 函数退化成占位串。 */
function stableStringify(value: unknown, depth = 0): string {
  if (depth > 12) return '"<depth>"';
  if (value === null) return "null";
  switch (typeof value) {
    case "string":
      return JSON.stringify(value);
    case "number":
    case "boolean":
    case "bigint":
      return String(value);
    case "undefined":
      return '"<undefined>"';
    default:
      break;
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item, depth + 1)).join(",")}]`;
  }
  if (typeof value === "object") {
    const obj = value as Record<string, unknown>;
    return `{${Object.keys(obj)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k], depth + 1)}`)
      .join(",")}}`;
  }
  return '"<unsupported>"';
}

/** FNV-1a 32 位摘要，输出 8 位十六进制（对账句柄，不做密码学用途）。 */
export function argsDigest(args: unknown): string {
  const text = stableStringify(args);
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

/** 有界内存计数表。 */
export class RepeatAdvisoryTracker {
  private readonly counts = new Map<string, number>();

  constructor(private readonly maxKeys: number = MAX_KEYS) {}

  /**
   * 记一次成功调用，返回本次是否需要 advisory。
   *
   * @param sessionId 会话标识（会话隔离键的一部分）
   * @param toolName  工具名
   * @param args      本次调用参数（任意可结构化值）
   * @param threshold 提醒阈值；≤0 关闭
   */
  record(
    sessionId: string,
    toolName: string,
    args: unknown,
    threshold: number,
  ): AdvisoryRecord {
    if (!Number.isFinite(threshold) || threshold <= 0) {
      return { count: 0, advise: false, threshold };
    }
    const key = [sessionId, toolName, argsDigest(args)].join("\u0000");
    const next = (this.counts.get(key) ?? 0) + 1;
    this.counts.set(key, next);
    if (this.counts.size > this.maxKeys) this.evictOldest();
    return {
      count: next,
      advise: next % threshold === 0,
      threshold,
    };
  }

  /** 淘汰插入顺序最旧的一个键（Map 保持插入顺序）。 */
  private evictOldest(): void {
    const oldest = this.counts.keys().next().value;
    if (oldest !== undefined) this.counts.delete(oldest);
  }

  /** 测试 / 会话结束时清空计数（不影响其它会话）。 */
  reset(): void {
    this.counts.clear();
  }
}

/**
 * 失败 / 待审批 / 超时结果不计入成功重复计数。
 * 前缀与运行时既有工具失败 / 超时回灌文案保持一致。
 */
export function isEligibleAdvisoryResult(
  content: string,
  needsApproval?: boolean,
): boolean {
  if (needsApproval) return false;
  if (content.startsWith("【调用失败") || content.startsWith("【调用超时")) {
    return false;
  }
  return true;
}

/** 达到节拍时追加的 user 提醒正文（只提醒、不阻断）。 */
export function advisoryReminder(count: number): string {
  return `【重复调用提醒】相同工具与参数已成功重复 ${count} 次；请改变策略、换用其他工具或直接总结结论，不要以相同参数继续重试。`;
}

import { LogEntry, LogLevel } from './types';

/**
 * SDK-LOG-01（本轮审计）：`JSON.stringify` 对循环引用与 BigInt 会**抛错**
 * （TypeError: Converting circular structure to JSON / Do not know how to
 * serialize a BigInt）。logger 此前在拼 console 前缀时直接调用它，任何
 * `ctx.logger.info('x', circularObj)` 都会把 TypeError 抛回**用户任务代码**
 * 的调用点，把一条日志变成崩溃；而记录该崩溃的那条 entry 已入 ring，却永远
 * 打不出来。context.ts 的 stringifyError 早已用 try/catch 兜住同一风险
 * （注释直指 "circular structures etc."），logger 这边漏了。
 *
 * R254：BigInt 不再走「整段 String(meta)」降级——那会把所有字段丢成
 * `[object Object]`。replacer 把 BigInt 转成带 `n` 后缀的字符串（如
 * `9007199254740993n` → `"9007199254740993n"`），嵌套对象/数组都覆盖。
 * 循环引用先由 redactMeta 换成 `[Circular]`；其它无法序列化的异常仍保留
 * String(value) 兜底，日志行为不变、绝不抛错。
 */
function safeStringify(value: unknown): string {
  try {
    return (
      JSON.stringify(value, (_key: string, val: unknown) =>
        typeof val === 'bigint' ? `${val.toString()}n` : val,
      ) ?? String(value)
    );
  } catch {
    return String(value);
  }
}

/**
 * P3（安全）：meta 脱敏。
 *
 * 用户把 `process.env` 或 axios `AxiosError` 直接当 meta 传入时，
 * `config.headers.Authorization`、`*_TOKEN`、`DB_PASSWORD` 等会原样进入
 * 执行日志（stdout 随执行记录持久化，可被管理员/日志系统读取）。这里在
 * 序列化前递归复制并把敏感键的值替换成 `[REDACTED]`；只影响 console 输出，
 * `entry.meta` 仍保留调用方原对象（不改原对象，调用方后续读到的值不变）。
 *
 * 键名用**子串**大小写不敏感匹配：真实来源的键名常带前缀
 * （`AUTOFLOW_CALLBACK_TOKEN` / `GITHUB_TOKEN` / `DB_PASSWORD` / `X-Api-Key`），
 * 全等匹配会漏掉它们。深度上限 + WeakSet 同时兜住循环引用；WeakSet 在
 * 递归返回时删除，兄弟节点共享同一对象不会被误标为环。
 */
const SENSITIVE_META_KEY =
  /(authorization|token|password|secret|api[-_]?key|cookie)/i;
const MAX_META_DEPTH = 8;
const REDACTED = '[REDACTED]';
const MAX_DEPTH_MARKER = '[MaxDepth]';
const CIRCULAR_MARKER = '[Circular]';
/** R254：无法展开的 meta 节点（revoked Proxy / 抛错 getter 等）。 */
const UNSUPPORTED_MARKER = '[Unsupported]';

function redactMeta(
  value: unknown,
  depth = 0,
  seen = new WeakSet<object>(),
): unknown {
  if (value === null || typeof value !== 'object') return value;
  if (depth >= MAX_META_DEPTH) return MAX_DEPTH_MARKER;
  if (seen.has(value)) return CIRCULAR_MARKER;
  seen.add(value);
  try {
    // Date / AxiosError 等自带 toJSON：先按 JSON 语义展开（AxiosError 的
    // toJSON 会带出 message/config，config.headers 再走下面的脱敏）。
    //
    // 访问 `toJSON` 本身也可能抛错（对象用 `get toJSON() { throw … }` 定义
    // 访问器）：同样按「无法展开」处理，退回属性遍历，绝不让日志调用崩溃。
    let toJSON: unknown;
    try {
      toJSON = (value as { toJSON?: unknown }).toJSON;
    } catch {
      toJSON = undefined;
    }
    if (typeof toJSON === 'function') {
      try {
        return redactMeta(
          (toJSON as () => unknown).call(value),
          depth + 1,
          seen,
        );
      } catch {
        // toJSON 自身抛错时退回按属性遍历，绝不让一条日志变成崩溃。
        //
        // 注意：不能把抛错的 `toJSON` 函数原样复制进副本——safeStringify 的
        // JSON.stringify 会对副本**再次调用**它并再次抛错，整条日志退化成
        // `String(副本)` = "[object Object]"，脱敏结果与所有兄弟字段全部丢失。
        // 下面的遍历会跳过函数型 `toJSON`（函数本来也不会被 JSON 序列化）。
      }
    }
    if (Array.isArray(value)) {
      // R254：数组元素读取也可能抛错（元素 getter / 原型链 getter），而且
      // `.map` 一抛就会中断整个数组。改为逐元素兜底：坏元素记
      // `[Unsupported]`，兄弟元素照常输出。
      const out: unknown[] = new Array(value.length);
      for (let index = 0; index < value.length; index += 1) {
        try {
          out[index] = redactMeta(value[index], depth + 1, seen);
        } catch {
          out[index] = UNSUPPORTED_MARKER;
        }
      }
      return out;
    }
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value)) {
      let child: unknown;
      try {
        child = (value as Record<string, unknown>)[key];
      } catch {
        // 抛错的 getter：跳过该键。一条日志不能因为某个属性读不出来就崩溃。
        continue;
      }
      // 见上：抛错的 toJSON 若进入副本，会让后续 JSON.stringify 再次抛错。
      if (key === 'toJSON' && typeof child === 'function') continue;
      out[key] = SENSITIVE_META_KEY.test(key)
        ? REDACTED
        : redactMeta(child, depth + 1, seen);
    }
    return out;
  } catch {
    // R254：顶层兜底——revoked Proxy 的 `Array.isArray` / `Object.keys`
    // （以及被篡改的 ownKeys 等）都可能直接抛 TypeError。日志是排障的最后
    // 一条观测通道，任何「为了打日志反而把异常抛回用户任务代码」都必须
    // 收敛成可见标记，而不是崩溃。
    return UNSUPPORTED_MARKER;
  } finally {
    seen.delete(value);
  }
}

/**
 * Lightweight structured logger for task execution.
 *
 * Writes every entry to the appropriate `console.*` method and
 * retains an in-memory copy that can be flushed at task completion.
 *
 * PK-24: the in-memory buffer is a bounded ring — long-running tasks
 * (executor allows fixed_rate schedules of 1..86400s) emitting high-frequency
 * `ctx.logger.info` calls used to grow the buffer without limit. At most
 * {@link TaskLogger.MAX_ENTRIES} entries are retained (oldest evicted
 * first); every evicted entry increments {@link TaskLogger.droppedCount}
 * so the truncation stays observable instead of silent.
 */
export class TaskLogger {
  /** Ring-buffer cap on retained entries (PK-24). */
  public static readonly MAX_ENTRIES = 1000;

  private readonly entries: LogEntry[] = [];
  private dropped = 0;
  /** 上一次「ring 溢出」告警时的 dropped 值（每再丢 1000 条告警一次）。 */
  private droppedWarnedAt = 0;

  // ------------------------------------------------------------------ helpers
  private log(
    level: LogLevel,
    message: string,
    meta?: Record<string, unknown>,
  ): void {
    const entry: LogEntry = {
      timestamp: new Date().toISOString(),
      level,
      message,
      ...(meta !== undefined ? { meta } : {}),
    };

    this.entries.push(entry);
    // PK-24: evict the oldest entry once the ring is full — memory stays
    // bounded and the loss is counted, never silent.
    while (this.entries.length > TaskLogger.MAX_ENTRIES) {
      this.entries.shift();
      this.dropped += 1;
    }
    // SDK-DX-04：`TaskResult.logsDropped` 全仓没有消费方（executor 读的是
    // 子进程 stdout，不读脚本返回值）——把「ring 溢出」改成**就地可见**：
    // 每再丢 1000 条往 stderr 写一行。这条会随执行日志一起被上报，管理员
    // 能看到「内存环形缓冲丢了多少」，而不是一个没人读的字段。
    // 直接 console.warn 而不是 this.log：后者会再进 ring，形成自我驱逐。
    if (this.dropped === 1 || this.dropped >= this.droppedWarnedAt + 1000) {
      this.droppedWarnedAt = this.dropped;
      // eslint-disable-next-line no-console -- 唯一能到达执行日志的通道
      console.warn(
        `[autocodeflow-sdk] in-memory log ring dropped ${this.dropped} earliest ` +
          `entries (only the last ${TaskLogger.MAX_ENTRIES} are kept in ` +
          `TaskResult.logs; the full stdout/stderr output is unaffected)`,
      );
    }

    const prefix = `[${entry.timestamp}] [${level.toUpperCase()}]`;
    const suffix = meta ? ` ${safeStringify(redactMeta(meta))}` : '';
    const formatted = `${prefix} ${message}${suffix}`;

    switch (level) {
      case 'debug':
        console.debug(formatted);
        break;
      case 'info':
        console.info(formatted);
        break;
      case 'warn':
        console.warn(formatted);
        break;
      case 'error':
        console.error(formatted);
        break;
    }
  }

  // ------------------------------------------------------------------ public API

  /** Emit a debug-level message. */
  debug(message: string, meta?: Record<string, unknown>): void {
    this.log('debug', message, meta);
  }

  /** Emit an info-level message. */
  info(message: string, meta?: Record<string, unknown>): void {
    this.log('info', message, meta);
  }

  /** Emit a warning-level message. */
  warn(message: string, meta?: Record<string, unknown>): void {
    this.log('warn', message, meta);
  }

  /** Emit an error-level message. */
  error(message: string, meta?: Record<string, unknown>): void {
    this.log('error', message, meta);
  }

  /**
   * Return a shallow copy of the retained log entries (at most
   * {@link TaskLogger.MAX_ENTRIES}, oldest first).
   *
   * PK-24: this is a bounded ring, not the full history — entries evicted
   * by the cap are NOT included here. Use {@link TaskLogger.droppedCount}
   * to know how many were lost (a `logsDropped` hint is attached to the
   * TaskResult by the context when it flushes these logs).
   * The original array is not modified by the caller.
   */
  getLogs(): LogEntry[] {
    return [...this.entries];
  }

  /** Number of log entries evicted by the ring-buffer cap (PK-24). */
  get droppedCount(): number {
    return this.dropped;
  }

  /** Discard all collected entries (useful between sub-steps in a long task). */
  clear(): void {
    this.entries.length = 0;
    // PK-24: explicit clear is a deliberate discard, not ring overflow —
    // the dropped counter tracks capacity overflow only.
  }
}

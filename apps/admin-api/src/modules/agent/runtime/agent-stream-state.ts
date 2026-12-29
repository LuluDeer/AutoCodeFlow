/**
 * R16：会话事件流的进程内状态容器（有界会话表 + 活跃流快照）。
 * 从 agent-event-stream.service.ts 抽出以控制主服务体量（size-caps 900 非注释行阈值）；
 * 主服务仍 re-export 这些符号，既有外部 import 不变。
 */
import type { AgentDeltaFrame } from "./agent-event-stream.service";

/**
 * 进程内会话级缓存的默认会话数上限（accumulator / terminalKinds 共用默认值）。
 *
 * 512 与订阅者队列上限（DEFAULT_QUEUE_LIMIT）同量级：一个进程同时照看的会话不可能
 * 长期显著超过这个数量级，而历史会话又必须能被回收（审计 C8：裸 Map 无淘汰点
 * ⇒ 5.8 KB/会话永久滞留，1 万会话 ≈ 57 MB）。
 */
export const AGENT_STREAM_SESSION_CACHE_LIMIT = 512;

/** 超过该窗口未再写入的会话，快照的 `active` 判定为 false。 */
const SNAPSHOT_ACTIVE_WINDOW_MS = 60_000;

/**
 * 有界会话表：按**最近写入序**淘汰最旧的键。
 *
 * 为什么不用裸 Map：会话键只增不减 ⇒ 进程内内存随历史会话数线性增长，且没有任何
 * 淘汰点（C8 的根因）。为什么淘汰「最久未写入」而不是「最早插入」：活跃会话每一帧
 * 都会 `set` 一次，位置随之移到队尾，这样真正在跑的会话不会被一批新会话按首次
 * 插入顺序挤掉——Map 对已存在键的 `set` 不改顺序，所以先 `delete` 再 `set`。
 *
 * `protect` 是给调用方的否决权（本服务用它保住有本地 SSE 订阅者的直播会话）：
 * 被保护的键不参与淘汰，宁可暂时超出上限，也不让 mid-stream 刷新断内容。
 */
export class BoundedSessionMap<V> {
  private readonly entries = new Map<string, V>();

  constructor(
    private readonly limit: number = AGENT_STREAM_SESSION_CACHE_LIMIT,
    private readonly protect: (key: string) => boolean = () => false,
  ) {}

  get size(): number {
    return this.entries.size;
  }

  has(key: string): boolean {
    return this.entries.has(key);
  }

  get(key: string): V | undefined {
    return this.entries.get(key);
  }

  set(key: string, value: V): void {
    // delete + set：Map 对已存在键的 set 不改变遍历顺序，先删再插才能把键移到队尾。
    this.entries.delete(key);
    this.entries.set(key, value);
    this.evictOverflow();
  }

  delete(key: string): boolean {
    return this.entries.delete(key);
  }

  clear(): void {
    this.entries.clear();
  }

  /** 从最旧的键开始淘汰到上限；全被 protect 拦下时自然停在表尾（不空转）。 */
  private evictOverflow(): void {
    if (this.entries.size <= this.limit) return;
    for (const key of this.entries.keys()) {
      if (this.entries.size <= this.limit) return;
      if (this.protect(key)) continue;
      this.entries.delete(key);
    }
  }
}

/** 活跃流快照：token/reasoning/phase 按会话聚合，供 mid-stream 刷新续传。 */
export class ActiveStreamAccumulator {
  private readonly entries: BoundedSessionMap<{
    tokens: string[];
    reasoning: string[];
    phase: string | null;
    lastSeq: number;
    updatedAt: number;
  }>;

  constructor(
    limit: number = AGENT_STREAM_SESSION_CACHE_LIMIT,
    protect: (key: string) => boolean = () => false,
  ) {
    this.entries = new BoundedSessionMap(limit, protect);
  }

  /** 当前滞留的会话数（有界性的对外可观测口径）。 */
  get size(): number {
    return this.entries.size;
  }

  /** 记录一帧；token/reasoning 片段有上限，防止长会话把内存吃光。 */
  append(sessionId: string, frame: AgentDeltaFrame, seq?: number): void {
    const entry = this.entries.get(sessionId) ?? {
      tokens: [],
      reasoning: [],
      phase: null,
      lastSeq: 0,
      updatedAt: 0,
    };
    if (frame.type === "token_delta") {
      entry.tokens.push(frame.text);
      if (entry.tokens.length > 256) entry.tokens.shift();
    } else if (frame.type === "reasoning_delta") {
      entry.reasoning.push(frame.text);
      if (entry.reasoning.length > 256) entry.reasoning.shift();
    } else if (frame.type === "phase_changed") {
      entry.phase = frame.phase;
    }
    if (seq !== undefined) entry.lastSeq = Math.max(entry.lastSeq, seq);
    entry.updatedAt = Date.now();
    this.entries.set(sessionId, entry);
  }

  /** 刷新续传快照：mid-stream 刷新时一次拿到完整片段、阶段与位置，不闪断。 */
  snapshot(sessionId: string): {
    content: string;
    reasoning: string;
    phase: string | null;
    lastSeq: number;
    active: boolean;
  } | null {
    const entry = this.entries.get(sessionId);
    if (!entry) return null;
    return {
      content: entry.tokens.join(""),
      reasoning: entry.reasoning.join(""),
      phase: entry.phase,
      lastSeq: entry.lastSeq,
      active: Date.now() - entry.updatedAt < SNAPSHOT_ACTIVE_WINDOW_MS,
    };
  }

  clear(sessionId: string): void {
    this.entries.delete(sessionId);
  }

  /** 模块销毁用：一次性丢掉所有会话的内存快照。 */
  clearAll(): void {
    this.entries.clear();
  }
}

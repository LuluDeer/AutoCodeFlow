/**
 * R16 净室借鉴：**固定能力壁** —— 只有主进程显式声明的固定 sink 才能消费明文。
 *
 * renderer 永远拿不到明文，也不能指定任意目标（origin / 回调）；它只能挑选
 * 一个已声明 sink 的 id，真正「拿明文去用」的 deliver 回调注册在主进程里。
 * origin 按 URL.origin **精确全等**校验（不允许带路径/查询/片段）。
 */
import { VaultError } from "./types";

export interface SinkDeliveryContext {
  useId: string;
  requestId: string;
  actor: string;
  sessionId: string;
  /** 精确 origin（scheme://host[:port]），与声明时逐字一致。 */
  origin: string;
}

export interface DeclaredSink {
  id: string;
  /** 精确 origin；必须是 URL.origin 的规范形式（不带路径/查询/片段）。 */
  origin: string;
  label: string;
  /** 只有主进程模块注册的回调会收到明文；renderer 不可能传入它。 */
  deliver(secret: string, ctx: SinkDeliveryContext): void | Promise<void>;
}

export interface SinkView {
  id: string;
  origin: string;
  label: string;
}

const SINK_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;

/** 归一为精确 origin；非 http/https 或非规范形式返回 null。 */
export function normalizeExactOrigin(raw: string): string | null {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 256) return null;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
  if (parsed.origin !== raw) return null;
  return parsed.origin;
}

export class SinkRegistry {
  private readonly sinks = new Map<string, DeclaredSink>();

  declare(sink: DeclaredSink): void {
    if (typeof sink !== "object" || sink === null) throw new VaultError("sink_invalid");
    if (!SINK_ID_PATTERN.test(sink.id)) throw new VaultError("sink_invalid_id");
    const origin = normalizeExactOrigin(sink.origin);
    if (origin === null) throw new VaultError("sink_invalid_origin");
    if (typeof sink.deliver !== "function") throw new VaultError("sink_invalid");
    if (this.sinks.has(sink.id)) throw new VaultError("sink_duplicate");
    this.sinks.set(sink.id, { ...sink, origin, label: String(sink.label ?? sink.id).slice(0, 128) });
  }

  get(id: string): DeclaredSink {
    const sink = this.sinks.get(id);
    if (!sink) throw new VaultError("sink_not_declared");
    return sink;
  }

  has(id: string): boolean {
    return this.sinks.has(id);
  }

  list(): SinkView[] {
    return [...this.sinks.values()]
      .map((s) => ({ id: s.id, origin: s.origin, label: s.label }))
      .sort((a, b) => a.id.localeCompare(b.id));
  }
}

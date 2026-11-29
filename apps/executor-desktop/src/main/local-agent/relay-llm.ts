/**
 * C-RELAY：连接中台后，本地会话直接解锁中台 LLM（无需本地配 provider）。
 *
 * 默认复用 `main/agent/collab-client.ts` 的 CollabClient.llmRelay（机器 token +
 * address 双标识，admin-api 的 /api/agent-collab/llm）。fetchImpl 仅用于
 * selftest/特殊宿主注入：CollabClient 的注入面是 http/https 模块而非 fetch，
 * 注入时走同一协议与同一信封解包，不改变请求形状。
 */
import type { LlmClient } from '../agent/runtime';
import {
  CollabClient,
  type LlmRelayMessage,
  type LlmRelayResponse,
} from '../agent/collab-client';

export interface RelayFetchResponseLike {
  ok: boolean;
  status: number;
  text(): Promise<string>;
}

export type RelayFetchImpl = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal },
) => Promise<RelayFetchResponseLike>;

export interface RelayLlmDeps {
  adminApiUrl: string;
  executorToken: string;
  address: string;
  workDir: string;
  fetchImpl?: RelayFetchImpl;
}

export const RELAY_MODEL_LITERAL = '__relay__';

function required(deps: RelayLlmDeps, key: keyof RelayLlmDeps): string {
  const value = deps?.[key];
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`中台 relay 未连接：缺少 ${key}`);
  }
  return value.trim();
}

/** 缺参数直接抛（不是返回降级 client），避免"连了中台却静默用空模型"。 */
export function createRelayLlmFactory(deps: RelayLlmDeps): (model: string) => LlmClient {
  const adminApiUrl = required(deps, 'adminApiUrl');
  const executorToken = required(deps, 'executorToken');
  const address = required(deps, 'address');
  required(deps, 'workDir'); // 身份链的一部分，缺了也视为未连接
  const baseUrl = adminApiUrl.replace(/\/+$/, '');
  const client = new CollabClient({ baseUrl, token: executorToken });

  const viaFetch = async (messages: LlmRelayMessage[]): Promise<LlmRelayResponse> => {
    const fetchImpl = deps.fetchImpl!;
    const response = await fetchImpl(`${baseUrl}/api/agent-collab/llm`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${executorToken}`,
      },
      body: JSON.stringify({ address, messages }),
    });
    const raw = await response.text();
    if (!response.ok) {
      return { ok: false, content: '', error: `llm relay failed (status=${response.status})` };
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return { ok: false, content: '', error: 'relay 响应非法 JSON' };
    }
    const payload = parsed && typeof parsed === 'object' && 'data' in parsed
      ? (parsed as { data: unknown }).data
      : parsed;
    if (!payload || typeof payload !== 'object') {
      return { ok: false, content: '', error: 'relay 响应非法 JSON' };
    }
    const data = payload as Record<string, unknown>;
    const content = typeof data.content === 'string' ? data.content : '';
    const error = typeof data.error === 'string' && data.error ? data.error : undefined;
    if (error) return { ok: false, content, error };
    return { ok: true, content };
  };

  // model 参数刻意忽略：连接中台即解锁，具体模型由中台 provider 决定。
  return (_model: string): LlmClient => ({
    chat: async (input) => {
      const messages = input.messages.map((m) => ({
        role: m.role,
        content: m.content,
      })) as LlmRelayMessage[];
      let res: LlmRelayResponse;
      try {
        res = deps.fetchImpl
          ? await viaFetch(messages)
          : await client.llmRelay(address, { messages });
      } catch (err) {
        return { ok: false, content: '', error: err instanceof Error ? err.message : String(err) };
      }
      if (!res.ok) {
        return { ok: false, content: '', error: res.error ?? 'llm relay failed' };
      }
      if (!res.content.trim()) {
        return { ok: false, content: '', error: res.error ?? '中台 relay 未返回内容' };
      }
      return { ok: true, content: res.content, ...(res.error ? { error: res.error } : {}) };
    },
  });
}

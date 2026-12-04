/**
 * C-RELAY：连接中台后，本地会话直接解锁中台 LLM（无需本地配 provider）。
 *
 * 请求统一走 /api/agent-collab/llm：机器 token + address 双标识；显式模型会作为
 * `model` 字段透传，`__relay__` 仍代表「由中台 provider 决定」。fetchImpl 仅用于
 * selftest/特殊宿主注入，未注入时用宿主全局 fetch。
 */
import type { LlmClient } from '../agent/runtime';
import type {
  LlmRelayMessage,
  LlmRelayResponse,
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
  const fetchImpl: RelayFetchImpl = deps.fetchImpl ?? ((url, init) => {
    const globalFetch = (globalThis as unknown as {
      fetch?: (input: string, opts: unknown) => Promise<RelayFetchResponseLike>;
    }).fetch;
    if (typeof globalFetch !== 'function') {
      return Promise.reject(new Error('relay 请求失败：fetch 不可用'));
    }
    return globalFetch(url, init);
  });

  const viaFetch = async (messages: LlmRelayMessage[], model: string): Promise<LlmRelayResponse> => {
    const body: Record<string, unknown> = { address, messages };
    const selected = typeof model === 'string' ? model.trim() : '';
    // `__relay__` = 中台默认模型；其余值必须透传，不能再静默忽略用户选择。
    if (selected && selected !== RELAY_MODEL_LITERAL) body.model = selected;
    const response = await fetchImpl(`${baseUrl}/api/agent-collab/llm`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${executorToken}`,
      },
      body: JSON.stringify(body),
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

  return (model: string): LlmClient => ({
    chat: async (input) => {
      const messages = input.messages.map((m) => ({
        role: m.role,
        content: m.content,
      })) as LlmRelayMessage[];
      let res: LlmRelayResponse;
      try {
        res = await viaFetch(messages, model);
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

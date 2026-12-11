/**
 * 「工作台 → 设置页 → 本地模型分区」深链的接收端（ConfigPage 只调用一行）。
 *
 * 为什么要独立成 hook：ConfigPage 是 size-caps 基线文件，effect 体每加一行都要
 * 挤占棘轮预算；更重要的是「事件可能比挂载早」这件事有独立时序语义，值得单独
 * 断言（见 local-model-form.selftest.mjs 的 pending 标记真值表）。
 */
import { useEffect, useRef, useState } from 'react';
import {
  LOCAL_MODEL_CONFIG_EVENT, consumeLocalModelConfigRequested,
  CONNECTION_CONFIG_EVENT, consumeConnectionConfigRequested,
  CONFIG_SECTION_EVENT, consumeConfigSectionRequested,
  localAutodetectText, type ConfigDeepLinkSection, type LocalProbeResult,
} from './local-model-form';

/**
 * FV-04：区分「工作台/首启 → 接入模型」深链与普通分区跳转。
 * 与 local-model-form 的 pending 标记同构，但独立 key：工作台标记只在
 * controller.openConfig() 里打，配置页保存后据此显示「返回工作台并继续」。
 */
const WORKBENCH_MODEL_PENDING_KEY = '__acfLocalModelFromWorkbench';

export function markLocalModelWorkbenchRequested(target: Record<string, unknown>): void {
  target[WORKBENCH_MODEL_PENDING_KEY] = true;
}

export function consumeLocalModelWorkbenchRequested(target: Record<string, unknown>): boolean {
  if (target[WORKBENCH_MODEL_PENDING_KEY] !== true) return false;
  delete target[WORKBENCH_MODEL_PENDING_KEY];
  return true;
}

export function useLocalModelDeepLink(onOpen: () => void): boolean {
  const [fromWorkbench, setFromWorkbench] = useState(false);
  useEffect(() => {
    const target = window as unknown as Record<string, unknown>;
    const open = (): void => {
      setFromWorkbench(consumeLocalModelWorkbenchRequested(target));
      onOpen();
    };
    const onEvent = (): void => {
      consumeLocalModelConfigRequested(target);
      open();
    };
    window.addEventListener(LOCAL_MODEL_CONFIG_EVENT, onEvent);
    // 先 dispatch 后挂载的场景：controller 已打标，挂载时补跳一次。
    if (consumeLocalModelConfigRequested(target)) open();
    return () => window.removeEventListener(LOCAL_MODEL_CONFIG_EVENT, onEvent);
  }, [onOpen]);
  return fromWorkbench;
}

// ── FV-07：探测候选的对话/向量能力判定（renderer 侧与 main/provider.ts 同规则）──
// 渲染层不能 import main，故保留一份等价判据；两处由各自 selftest 钉住同样的样本。
export type ProbeCandidateCapability = 'chat' | 'embedding';

const EMBEDDING_OR_RERANK = /(?:^|[^a-z0-9])(?:embed(?:ding)?|rerank|bge[-_.]|nomic[-_.]?embed|mxbai[-_.]?embed|snowflake[-_.]?arctic[-_.]?embed|jina[-_.]?embed(?:dings?)?|voyage[-_.]?embed|minilm|sentence[-_.]?transformers|e5[-_.]|gte[-_.]|instructor|xlm[-_.]?roberta|paraphrase[-_.]?multilingual)/i;

export function probeCandidateCapability(model: unknown): ProbeCandidateCapability {
  const text = typeof model === 'string' ? model : '';
  return EMBEDDING_OR_RERANK.test(text) ? 'embedding' : 'chat';
}

export interface ProbeCandidateLike {
  model: string;
  capability?: ProbeCandidateCapability;
}

/** 默认只把 chat 候选交给「使用」；embedding/rerank 单独归组仅作标注。 */
export function splitProbeCandidates<T extends ProbeCandidateLike>(
  items: readonly T[],
): { chat: T[]; embedding: T[] } {
  const chat: T[] = [];
  const embedding: T[] = [];
  for (const item of items) {
    if ((item.capability ?? probeCandidateCapability(item.model)) === 'chat') chat.push(item);
    else embedding.push(item);
  }
  return { chat, embedding };
}

export const PROBE_CAPABILITY_TEXT = {
  zh: {
    embeddingOnly: '仅向量',
    vectorSummary: (n: number): string => `仅向量模型（${n} 个，不可用于对话）`,
    noChat: '没有可用聊天模型（只探测到向量/重排模型），请手动填写一个可对话的模型名。',
  },
  en: {
    embeddingOnly: 'Embedding only',
    vectorSummary: (n: number): string => `Embedding-only models (${n}, not usable for chat)`,
    noChat: 'No chat-capable model found (only embedding/rerank models were detected). Enter a chat model manually.',
  },
} as const;

/** 中台操作台的「去配置平台地址」→ config 的连接与身份分区。 */
export function useConnectionDeepLink(onOpen: () => void): void {
  useEffect(() => {
    const target = window as unknown as Record<string, unknown>;
    const onEvent = (): void => {
      consumeConnectionConfigRequested(target);
      onOpen();
    };
    window.addEventListener(CONNECTION_CONFIG_EVENT, onEvent);
    if (consumeConnectionConfigRequested(target)) onOpen();
    return () => window.removeEventListener(CONNECTION_CONFIG_EVENT, onEvent);
  }, [onOpen]);
}

/** 「历史页 → 相关设置」：带分区 id 的通用深链，早到事件由 pending 标记补跳。 */
export function useConfigSectionDeepLink(onOpen: (section: ConfigDeepLinkSection) => void): void {
  useEffect(() => {
    const target = window as unknown as Record<string, unknown>;
    const onEvent = (event: Event): void => {
      const detail = (event as CustomEvent<ConfigDeepLinkSection>).detail;
      const section = consumeConfigSectionRequested(target) ?? detail;
      if (section === 'python' || section === 'network') onOpen(section);
    };
    window.addEventListener(CONFIG_SECTION_EVENT, onEvent);
    const pending = consumeConfigSectionRequested(target);
    if (pending) onOpen(pending);
    return () => window.removeEventListener(CONFIG_SECTION_EVENT, onEvent);
  }, [onOpen]);
}

/**
 * 首次进配置页且确实没有 provider 时自动探测一次：失败只给提示，不阻塞手动配置。
 * 回调放 ref ⇒ effect 只随 ready/empty 重建，探测中的 state 刷新不会重触发；
 * ran 门闩保证「一次」（用户仍可用页面上的「自动探测」按钮再跑）。
 */
export function useLocalModelAutoProbe({ ready, empty, locale, onProbe, onHint }: {
  ready: boolean;
  empty: boolean;
  locale: 'zh' | 'en';
  onProbe: () => Promise<LocalProbeResult>;
  onHint: (text: string | null) => void;
}): void {
  const ran = useRef(false);
  const cb = useRef({ onProbe, onHint, locale });
  cb.current = { onProbe, onHint, locale };
  useEffect(() => {
    if (!ready || !empty || ran.current) return;
    ran.current = true;
    const text = localAutodetectText(cb.current.locale);
    void cb.current.onProbe().then(
      (result) => cb.current.onHint(result.candidates.length > 0
        ? `${text.autoScan}：${result.candidates.length}`
        : text.autoNone),
      () => cb.current.onHint(text.autoNone),
    );
  }, [ready, empty]);
}

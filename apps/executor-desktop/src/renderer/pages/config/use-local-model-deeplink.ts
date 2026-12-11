/**
 * 「工作台 → 设置页 → 本地模型分区」深链的接收端（ConfigPage 只调用一行）。
 *
 * 为什么要独立成 hook：ConfigPage 是 size-caps 基线文件，effect 体每加一行都要
 * 挤占棘轮预算；更重要的是「事件可能比挂载早」这件事有独立时序语义，值得单独
 * 断言（见 local-model-form.selftest.mjs 的 pending 标记真值表）。
 */
import { useEffect, useRef } from 'react';
import {
  LOCAL_MODEL_CONFIG_EVENT, consumeLocalModelConfigRequested,
  CONNECTION_CONFIG_EVENT, consumeConnectionConfigRequested,
  CONFIG_SECTION_EVENT, consumeConfigSectionRequested,
  localAutodetectText, type ConfigDeepLinkSection, type LocalProbeResult,
} from './local-model-form';

export function useLocalModelDeepLink(onOpen: () => void): void {
  useEffect(() => {
    const target = window as unknown as Record<string, unknown>;
    const onEvent = (): void => {
      consumeLocalModelConfigRequested(target);
      onOpen();
    };
    window.addEventListener(LOCAL_MODEL_CONFIG_EVENT, onEvent);
    // 先 dispatch 后挂载的场景：controller 已打标，挂载时补跳一次。
    if (consumeLocalModelConfigRequested(target)) onOpen();
    return () => window.removeEventListener(LOCAL_MODEL_CONFIG_EVENT, onEvent);
  }, [onOpen]);
}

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

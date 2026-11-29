/**
 * 「工作台 → 设置页 → 本地模型分区」深链的接收端（ConfigPage 只调用一行）。
 *
 * 为什么要独立成 hook：ConfigPage 是 size-caps 基线文件，effect 体每加一行都要
 * 挤占棘轮预算；更重要的是「事件可能比挂载早」这件事有独立时序语义，值得单独
 * 断言（见 local-model-form.selftest.mjs 的 pending 标记真值表）。
 */
import { useEffect } from 'react';
import {
  LOCAL_MODEL_CONFIG_EVENT, consumeLocalModelConfigRequested,
  CONNECTION_CONFIG_EVENT, consumeConnectionConfigRequested,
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

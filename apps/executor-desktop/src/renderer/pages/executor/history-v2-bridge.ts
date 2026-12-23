/**
 * 历史 V2 页的 Electron 桥投影与错误文案。
 * 只读 window.electronAPI，不新增通道；供页面与深链 hook 共用。
 */
import type { HistoryBridge } from './history-v2-data';

export function historyV2Bridge(): HistoryBridge {
  if (typeof window === 'undefined' || !window.electronAPI) return {};
  const api = window.electronAPI as unknown as Record<string, unknown>;
  const pick = <T extends (...args: never[]) => unknown>(name: string): T | undefined =>
    typeof api[name] === 'function' ? api[name] as T : undefined;
  return {
    getHistory: pick('getHistory'),
    getHistoryBefore: pick('getHistoryBefore'),
    readLog: pick('readLog'),
    revealExecLog: pick('revealExecLog'),
    onHistoryChanged: pick('onHistoryChanged'),
    clearHistory: pick('clearHistory'),
    writeClipboardText: pick('writeClipboardText'),
  };
}

export function historyV2ErrorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

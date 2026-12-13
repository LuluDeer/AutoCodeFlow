/**
 * EN-03：工作台 rail 列表/模型加载失败的**纯文案映射**。
 *
 * 输入只取「有没有失败」两个布尔语义，输出本地工作台文案键；原始 IPC 错误
 * （可能是 preload 的 local_agent_failed 兜底码）绝不进入渲染文本。SessionRail
 * 持有渲染与重试按钮，本文件只做可单测的 key 选择。
 */
export type RailLoadErrorKey =
  | 'localWb4.rail.loadFailed'
  | 'localWb4.rail.providerLoadFailed'
  | 'localWb4.rail.loadFailedBoth';

/** 两路失败都为空 → null（不渲染错误卡）；同时失败 → 合并成一张卡。 */
export function railLoadErrorKeyOf(
  listError: unknown,
  providerError: unknown,
): RailLoadErrorKey | null {
  const listFailed = Boolean(listError);
  const providerFailed = Boolean(providerError);
  if (listFailed && providerFailed) return 'localWb4.rail.loadFailedBoth';
  if (listFailed) return 'localWb4.rail.loadFailed';
  if (providerFailed) return 'localWb4.rail.providerLoadFailed';
  return null;
}

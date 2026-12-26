/**
 * W42 DESK-4：混合模型（企业中继 vs 本机直连）路由判定。
 *
 * 渲染层选择值约定（见 renderer/local-agent/model-picker-groups.ts）：
 *   - `__relay__`                        → 企业中继默认路由（不指定模型名）
 *   - `__relay_model__|<provider/model>` → 企业中继的明确模型（保留前缀的调用方）
 *   - `providerId` / `providerId/modelName` → 本机已配置 provider 直连
 *   - 其他字符串（如控制台剥离前缀后的 `provider/model`）→ 先按本机解析，
 *     解析不到且中台 relay 已连接时回落中继透传（保持旧行为）。
 *
 * 本文件是纯函数、零 IO：service.ts 的 llmFor 只做一次判定 + 分支。
 */
import { RELAY_MODEL_LITERAL } from './relay-llm';

export const RELAY_MODEL_SELECTION_PREFIX = '__relay_model__|';

/**
 * 把调用方传入的 model 归一成「中继要发送的模型名」；返回 null 表示这不是
 * 明确的中继选择（应尝试本机 provider）。
 */
export function relaySelectionModel(raw: unknown): string | null {
  const model = typeof raw === 'string' ? raw.trim() : '';
  if (!model) return null;
  if (model === RELAY_MODEL_LITERAL) return RELAY_MODEL_LITERAL;
  if (model.startsWith(RELAY_MODEL_SELECTION_PREFIX)) {
    const explicit = model.slice(RELAY_MODEL_SELECTION_PREFIX.length).trim();
    return explicit || RELAY_MODEL_LITERAL;
  }
  return null;
}

/** 中继未连接且用户明确选择中继时的错误文案（与旧 llmFor 完全一致）。 */
export function relayNotConnectedMessage(missing: ReadonlyArray<string>): string {
  return `中台 relay 未连接：缺少 ${missing.join('/')}`;
}
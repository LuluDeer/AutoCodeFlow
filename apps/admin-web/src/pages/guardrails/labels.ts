/**
 * W7-3 护栏枚举展示映射（唯一事实源）。
 *
 * 页面 / 抽屉 / 预览 / 命中记录共用同一份 i18n key 与颜色映射，避免各文件
 * 内联枚举映射漂移。所有 key 都是 `guardrails.*` 下的字面量，与词条文件一致。
 */
import type {
  GuardrailDirection,
  GuardrailResultAction,
  GuardrailRuleType,
} from './types';

export const DIRECTION_LABEL_KEYS: Record<GuardrailDirection, string> = {
  input: 'guardrails.direction.input',
  output: 'guardrails.direction.output',
  both: 'guardrails.direction.both',
};

export const ACTION_LABEL_KEYS: Record<GuardrailResultAction, string> = {
  block: 'guardrails.action.block',
  redact: 'guardrails.action.redact',
  flag: 'guardrails.action.flag',
  allow: 'guardrails.action.allow',
};

export const ACTION_COLORS: Record<GuardrailResultAction, string> = {
  block: 'red',
  redact: 'orange',
  flag: 'blue',
  allow: 'green',
};

export const DIRECTION_COLORS: Record<GuardrailDirection, string> = {
  input: 'geekblue',
  output: 'purple',
  both: 'default',
};

export const RULE_TYPE_LABEL_KEYS: Record<GuardrailRuleType, string> = {
  keyword: 'guardrails.ruleType.keyword',
  regex: 'guardrails.ruleType.regex',
  pii: 'guardrails.ruleType.pii',
  secret: 'guardrails.ruleType.secret',
};

/** pii / secret 使用内置正则展开，不需要填写 pattern。 */
export function isBuiltinRuleType(type: GuardrailRuleType): boolean {
  return type === 'pii' || type === 'secret';
}

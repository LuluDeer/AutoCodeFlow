/**
 * 能力注册表页的**选项表 / 标签映射 / 小工具** —— 从 `CapabilitiesPage` 外提。
 *
 * 为什么单独成文件：`CapabilitiesPage` 的非注释行在
 * `scripts/source-size-baseline.json` 之外（阈值 900），本轮实测 905 已越线；
 * 这块内容是**零状态、零副作用**的纯函数与常量表（选项表、决策标签、JSON
 * 预检、默认 key 选择），与页面渲染树、请求编排完全无关。外提后页面只保留
 * 组件与业务动作，是等价搬移：每个函数的入参、返回类型、i18n key、文案与
 * `—` 占位符逐字未变。
 *
 * 唯一带副作用的是 `parseOptionalObject` 的失败分支（`message.error`）——
 * 它依赖 `utils/toast` 与 `i18n` 实例，两处 import 随函数一起搬过来，行为不变。
 */
import { useEffect, useState } from 'react';
import {
  parseJsonObject,
  type Capability,
  type CapabilityGuidance,
  type CapabilityKind,
  type CapabilityScopeMode,
  type CapabilitySourceType,
  type CapabilityVisibility,
} from '../../api/capabilities';
import { message } from '../../utils/toast';
import i18n from '../../i18n';

export type Translate = import('i18next').TFunction;

/** 选项/映射表的文案在渲染期由组件 hook 的 t 构造，语言切换即时生效。 */
export const kindOptions = (t: Translate): Array<{ value: CapabilityKind; label: string }> => [
  { value: 'skill', label: t('capabilities.kind.skill') },
  { value: 'mcp', label: t('capabilities.kind.mcp') },
  { value: 'agent', label: t('capabilities.kind.agent') },
  { value: 'provider', label: t('capabilities.kind.provider') },
  { value: 'template', label: t('capabilities.kind.template') },
];
export const visibilityOptions = (t: Translate): Array<{ value: CapabilityVisibility; label: string }> => [
  { value: 'global', label: t('capabilities.visibility.global') },
  { value: 'project', label: t('capabilities.visibility.project') },
  { value: 'private', label: t('capabilities.visibility.private') },
];
export const modeOptions = (t: Translate): Array<{ value: CapabilityScopeMode; label: string }> => [
  { value: 'managed', label: t('capabilities.scope.managed') },
  { value: 'supervised', label: t('capabilities.scope.supervised') },
  { value: 'self_service', label: t('capabilities.scope.selfService') },
];
export const guidanceOptions = (t: Translate): Array<{ value: CapabilityGuidance; label: string }> => [
  { value: 'L1', label: t('capabilities.guidance.l1') },
  { value: 'L2', label: t('capabilities.guidance.l2') },
  { value: 'L3', label: t('capabilities.guidance.l3') },
];
/**
 * N25：选项 value 由 CapabilitySourceType 约束；八源闭包由后端 source-policy
 * 单一事实源派生，主控统一回填前端派生类型前，新源值用类型断言保持本切片可编译。
 */
export const sourceOptions = (t: Translate): Array<{ value: CapabilitySourceType; label: string }> => [
  { value: 'builtin', label: t('capabilities.source.builtin') },
  { value: 'registry', label: t('capabilities.source.registry') },
  { value: 'git', label: t('capabilities.source.git') },
  { value: 'folder', label: t('capabilities.source.folder') },
  { value: 'npm' as CapabilitySourceType, label: t('capabilities.source.npm') },
  { value: 'github' as CapabilitySourceType, label: t('capabilities.source.github') },
  { value: 'server' as CapabilitySourceType, label: t('capabilities.source.server') },
  { value: 'mcp:' as CapabilitySourceType, label: t('capabilities.source.mcp') },
];
export const DECISION_LABEL_KEYS: Record<string, string> = {
  allow: 'capabilities.decision.allow',
  ask: 'capabilities.decision.ask',
  deny: 'capabilities.decision.deny',
};
export const decisionLabel = (t: Translate, decision: string): string => {
  const key = DECISION_LABEL_KEYS[decision];
  return key ? t(key) : decision;
};

/** 表格里的受约束枚举统一走同文件选项表，未知值仍原样露出便于排查。 */
export function optionLabel(options: ReadonlyArray<{ value: string; label: string }>, value: string | undefined | null): string {
  return value ? options.find((option) => option.value === value)?.label ?? value : '—';
}
export const DECISION_COLOR: Record<string, string> = {
  allow: 'green',
  ask: 'orange',
  deny: 'red',
};

export interface CapabilityFormValues {
  key: string;
  kind: CapabilityKind;
  label: string;
  description?: string;
  version?: string;
  visibility: CapabilityVisibility;
  scopeMode: CapabilityScopeMode;
  guidance: CapabilityGuidance;
  sourceType: CapabilitySourceType;
  sourceRef?: string;
  manifestText: string;
  /** R31 治理字段：空串 = 未声明（新建省略；编辑时提交 null 清空）。 */
  owner?: string;
  backer?: string;
  versionPin?: string;
  attestationText?: string;
}

type OptionalObjectResult =
  | { ok: true; value: Record<string, unknown> | null }
  | { ok: false };

/** 空串 = 不提供该下层；否则先做 JSON.parse 预检，失败只报错不发请求。 */
export function parseOptionalObject(text: string, label: string): OptionalObjectResult {
  const trimmed = text.trim();
  if (!trimmed) return { ok: true, value: null };
  try {
    return { ok: true, value: parseJsonObject(trimmed, label) };
  } catch {
    message.error(i18n.t('capabilities.parse.invalidJson', { label }));
    return { ok: false };
  }
}

export function formatValue(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value === undefined) return '—';
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

/** 列表到手后给可视化区各选一个默认 key，用户可改选。 */
export function useDefaultCapabilityKey(capabilities: Capability[]) {
  const [key, setKey] = useState('');
  useEffect(() => {
    // 当前 key 被删（或列表刚清空）必须重置，否则 resolve/dump 仍指向幽灵 key。
    if (capabilities.length === 0) { if (key) setKey(''); return; }
    if (!capabilities.some((cap) => cap.key === key)) setKey(capabilities[0].key);
  }, [capabilities, key]);
  return [key, setKey] as const;
}

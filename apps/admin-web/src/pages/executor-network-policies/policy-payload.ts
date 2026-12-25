/**
 * W16-6 策略表单值 → API 载荷的纯转换（与后端 resolveEffectivePolicy 同口径）。
 */
import type {
  ExecutorNetworkPolicyView,
  UpsertExecutorNetworkPolicyPayload,
} from './types';

export type FieldMode = 'inherit' | 'clear' | 'custom';

export interface PolicyFormValues {
  proxyMode: FieldMode;
  proxyUrl: string;
  noProxyMode: FieldMode;
  noProxy: string;
  caMode: FieldMode;
  caCert: string;
  allowMode: FieldMode;
  allowHosts: string[];
  denyPrivateNetwork: boolean;
  enabled: boolean;
}

export function initialPolicyFormValues(
  row?: ExecutorNetworkPolicyView | null,
  scope: 'global' | 'executor' = row?.scope ?? 'executor',
): PolicyFormValues {
  if (scope === 'global') {
    return {
      proxyMode: 'custom',
      proxyUrl: row?.proxyUrl ?? '',
      noProxyMode: 'custom',
      noProxy: row?.noProxy ?? '',
      caMode: 'custom',
      caCert: '',
      allowMode: 'custom',
      allowHosts: row?.allowHosts ? [...row.allowHosts] : [],
      denyPrivateNetwork: row?.denyPrivateNetwork ?? true,
      enabled: row?.enabled ?? true,
    };
  }
  return {
    proxyMode: row ? (row.proxyUrl ? 'custom' : 'clear') : 'inherit',
    proxyUrl: row?.proxyUrl ?? '',
    noProxyMode: row ? (row.noProxy ? 'custom' : 'clear') : 'inherit',
    noProxy: row?.noProxy ?? '',
    caMode: row ? (row.caCertConfigured ? 'custom' : 'clear') : 'inherit',
    caCert: '',
    allowMode: row ? 'custom' : 'inherit',
    allowHosts: row?.allowHosts ? [...row.allowHosts] : [],
    denyPrivateNetwork: row?.denyPrivateNetwork ?? true,
    enabled: row?.enabled ?? true,
  };
}

function resolveTextField(
  mode: FieldMode,
  value: string,
  keepWhenCustomEmpty = false,
): { present: boolean; value: string | null } {
  if (mode === 'inherit') return { present: false, value: null };
  const trimmed = value.trim();
  if (mode === 'clear') return { present: true, value: null };
  if (!trimmed) {
    // 证书读面不回显：custom 留空表示保留现有证书（省略键），清空需显式选 clear。
    return keepWhenCustomEmpty
      ? { present: false, value: null }
      : { present: true, value: null };
  }
  return { present: true, value: trimmed };
}

/**
 * 构造 PUT 载荷。
 *
 * global 层不存在上层基线：留空字段直接发 null 清空；
 * executor 层支持 inherit（省略字段，继承 global）/ clear（null，不继承）/ custom。
 */
export function buildUpsertPayload(
  scope: 'global' | 'executor',
  values: PolicyFormValues,
): UpsertExecutorNetworkPolicyPayload {
  // global 层没有「继承」选项（表单不渲染 mode 选择器，值可能为 undefined）⇒ 一律按 custom。
  const effectiveMode = (mode: FieldMode | undefined): FieldMode =>
    scope === 'global' ? (mode === 'clear' ? 'clear' : 'custom') : (mode ?? 'inherit');
  const payload: UpsertExecutorNetworkPolicyPayload = {};

  const proxy = resolveTextField(
    effectiveMode(values.proxyMode),
    values.proxyUrl,
  );
  if (proxy.present) payload.proxyUrl = proxy.value;

  const noProxy = resolveTextField(
    effectiveMode(values.noProxyMode),
    values.noProxy,
  );
  if (noProxy.present) payload.noProxy = noProxy.value;

  const ca = resolveTextField(
    effectiveMode(values.caMode),
    values.caCert,
    true,
  );
  if (ca.present) payload.caCert = ca.value;

  if (effectiveMode(values.allowMode) === 'clear') {
    payload.allowHosts = [];
  } else if (effectiveMode(values.allowMode) === 'custom') {
    payload.allowHosts = values.allowHosts.map((h) => h.trim()).filter(Boolean);
  }

  payload.denyPrivateNetwork = values.denyPrivateNetwork;
  payload.enabled = values.enabled;
  return payload;
}

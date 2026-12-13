/**
 * CF-09：右栏「当前生效」卡的条目按**当前分区**生成（纯函数）。
 *
 * 背景：网络地址页与连接页共用同一份四项（平台地址 / 对外地址 / 最大并发 /
 * Agent 档位），网络页看不到本页真正在编辑的监听地址 0.0.0.0、监听端口 8002
 * 与回连模式——标题「当前生效」和内容脱节。
 *
 * 口径：
 *  · connection：保持原四项（不回归）；
 *  · network：监听地址 / 监听端口 / 回连模式 / 平台地址，值一律取**已保存**
 *    基线 `savedForm`（与连接页原口径一致：反映生效值，不是未保存草稿）；
 *  · 监听地址留空时按执行器子进程的默认值显示 0.0.0.0（主进程 BIND 回落口径）；
 *  · 零依赖（fallback 由调用方注入），可由 selftest 直接 `await import` 执行。
 */

export type EffectiveSection = 'connection' | 'network';

export interface EffectiveItem {
  /** 稳定 key（probe 用 data-cfgx-effective 断言，不依赖序号）。 */
  key: string;
  labelKey: string;
  value: string;
  /** 值走 i18n（如回连模式的「已开启/关闭」）；缺省时直接显示 value。 */
  valueKey?: string;
}

export interface EffectiveSummaryInput {
  section: EffectiveSection;
  saved: Record<string, unknown>;
  /** 已本地化的 Agent 档位文案（页面用 AGENT_VALUE_LABEL_KEYS + t 求得）。 */
  agentLabel: string;
  portFallback: number;
  concurrencyFallback: number;
}

/** 与 number-input 的 displayNumber 同口径：NaN/null/脏字符串回落默认值。 */
function intOr(value: unknown, fallback: number): number {
  const n = typeof value === 'number' ? value : Number.parseInt(String(value ?? ''), 10);
  return Number.isFinite(n) ? n : fallback;
}

export function effectiveSummaryOf(input: EffectiveSummaryInput): EffectiveItem[] {
  const { saved } = input;
  if (input.section === 'network') {
    const pull = saved.pullMode === true;
    return [
      // 留空 = 子进程 BIND 回落 0.0.0.0（网络页失焦也会强制回填），显示层同口径。
      { key: 'host', labelKey: 'cfg.net.hostLabel', value: String(saved.executorHost || '0.0.0.0') },
      { key: 'port', labelKey: 'cfg.net.portLabel', value: String(intOr(saved.executorPort, input.portFallback)) },
      {
        key: 'pull',
        labelKey: 'cfg.net.pullToggleLabel',
        value: pull ? 'on' : 'off',
        valueKey: pull ? 'wizard.finish.pullOn' : 'wizard.finish.pullOff',
      },
      { key: 'platform', labelKey: 'cfgx.effective.platform', value: String(saved.adminApiUrl || '—') },
    ];
  }
  return [
    { key: 'platform', labelKey: 'cfgx.effective.platform', value: String(saved.adminApiUrl || '—') },
    { key: 'public', labelKey: 'cfgx.effective.public', value: String(saved.executorAddressPublic || '—') },
    {
      key: 'concurrency',
      labelKey: 'cfgx.effective.concurrency',
      value: String(intOr(saved.maxConcurrentTasks, input.concurrencyFallback)),
    },
    {
      key: 'agent',
      labelKey: 'cfgx.effective.agent',
      value: input.agentLabel,
    },
  ];
}

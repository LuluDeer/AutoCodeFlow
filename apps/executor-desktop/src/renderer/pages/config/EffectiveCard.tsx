/**
 * CF-09：右栏「当前生效」卡（按分区生成的内容 + 连接测试状态）。
 *
 * 从 ConfigPage 外提的理由：这张卡在连接/网络两个分区复用，条目生成已由
 * `effective-summary.ts` 纯函数承担；把 JSX 一并放在这里，页面只留两个调用点，
 * 不再为「同一张卡复制两份/条件分支」撑大主函数（体量棘轮只减不增）。
 */
import React from 'react';
import Icon from '../../components/Icon';
import { effectiveSummaryOf, type EffectiveSection } from './effective-summary';

type Translate = (key: string, ...args: (string | number | boolean)[]) => string;

export interface EffectiveCardProps {
  section: EffectiveSection;
  saved: Record<string, unknown>;
  /** 已本地化的 Agent 档位文案（连接页第四项）。 */
  agentLabel: string;
  /** Agent 档位的 raw-enum 节点由页面提供（可见文本双语、原枚举退到 data-*）。 */
  agentRawNode: React.ReactNode;
  portFallback: number;
  concurrencyFallback: number;
  /** 当前连接测试结果（null = 未测试 / 结果被 FR-04 排除）。 */
  effectiveResult: { ok: boolean; message: string } | null;
  testLatency: number | null;
  isDirty: boolean;
  restartDirty: boolean;
  t: Translate;
}

export default function EffectiveCard({
  section,
  saved,
  agentLabel,
  agentRawNode,
  portFallback,
  concurrencyFallback,
  effectiveResult,
  testLatency,
  isDirty,
  restartDirty,
  t,
}: EffectiveCardProps) {
  const items = effectiveSummaryOf({
    section,
    saved,
    agentLabel,
    portFallback,
    concurrencyFallback,
  });
  return (
    <div className="cfgx-effective" data-cfgx-effective-section={section}>
      <div className="cfgx-effective-title">
        <Icon name="activity" className="icon-xs" /> {t('cfgx.effective.title')}
      </div>
      <div className={`cfgx-effective-status ${effectiveResult ? (effectiveResult.ok ? 'is-ok' : 'is-fail') : 'is-idle'}`} role="status">
        <Icon name={effectiveResult ? (effectiveResult.ok ? 'check' : 'close') : 'clock'} className="icon-xs" />
        <span>
          {effectiveResult
            ? (effectiveResult.ok ? t('cfgx.status.connected') : t('cfgx.status.failed'))
            : t('cfgx.status.untested')}
        </span>
        {effectiveResult?.ok && testLatency !== null && (
          <span className="cfgx-effective-latency">{t('cfgx.status.latency', testLatency)}</span>
        )}
      </div>
      {effectiveResult && !effectiveResult.ok && effectiveResult.message && (
        <div className="cfgx-effective-msg">{effectiveResult.message}</div>
      )}
      <dl className="cfgx-effective-list">
        {items.map((item) => (
          <div className="cfgx-effective-item" key={item.key} data-cfgx-effective={item.key}>
            <dt>{t(item.labelKey)}</dt>
            {section === 'connection' && item.key === 'agent' ? agentRawNode : (
              <dd>{item.valueKey ? t(item.valueKey) : item.value}</dd>
            )}
          </div>
        ))}
      </dl>
      {isDirty && restartDirty && (
        <div className="cfgx-effective-restart">
          <Icon name="warning" className="icon-xs" /> {t('cfgx.effective.restart')}
        </div>
      )}
    </div>
  );
}

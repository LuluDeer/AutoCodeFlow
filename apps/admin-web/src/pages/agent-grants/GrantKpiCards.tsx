/**
 * R311 · 免审授权盘点 KPI 卡组。
 *
 * 卡组同时是策略态筛选入口：
 * - 「生效授权」= 回到全部（激活态 = 当前无 state）；
 * - 「策略一致」/「策略已失效」= 切换对应策略态；再点同卡取消回全部（toggle）；
 * - 「24h 内到期」后端没有这个过滤维度，保持纯读数，不渲染成按钮。
 *
 * 可点卡是真正的 `<button type="button">`（键盘 Tab + Enter/Space 可用），激活态除
 * 边框/底色差异外还带 `aria-pressed`，不只靠颜色区分。
 */
import { type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import type { AgentGrantInventorySummary } from '../../api/agent';
import { type PolicyState } from './shared';

type CardKind = 'all' | PolicyState | 'readonly';

interface GrantKpiCardsProps {
  summary: AgentGrantInventorySummary | undefined;
  policyState: PolicyState | undefined;
  onSelect: (next: PolicyState | undefined) => void;
}

export default function GrantKpiCards({ summary, policyState, onSelect }: GrantKpiCardsProps) {
  const { t } = useTranslation();
  const cards: Array<{ key: string; label: string; value: number; kind: CardKind }> = [
    { key: 'total', label: t('agents.grantInventory.card.total'), value: summary?.total ?? 0, kind: 'all' },
    { key: 'current', label: t('agents.grantInventory.card.current'), value: summary?.current ?? 0, kind: 'current' },
    { key: 'stale', label: t('agents.grantInventory.card.stale'), value: summary?.stale ?? 0, kind: 'stale' },
    { key: 'expiringSoon', label: t('agents.grantInventory.card.expiringSoon'), value: summary?.expiringSoon ?? 0, kind: 'readonly' },
  ];

  return (
    <div className="cx-grid" style={{ marginTop: 12 }}>
      {cards.map((card) => {
        const { kind } = card;
        const active = kind === 'all'
          ? policyState === undefined
          : kind === 'readonly'
            ? false
            : policyState === kind;
        const cardStyle: CSSProperties | undefined = kind === 'readonly'
          ? undefined
          : active
            ? { borderColor: 'var(--color-info-border)', background: 'var(--color-info-bg)' }
            : { cursor: 'pointer' };
        // 原生 <button> 会吃到 UA 默认按钮样式（居中、字体/颜色不继承），与右侧 div 卡
        // 视觉不齐：这里强制左对齐、字体/颜色/宽度继承，内边距与 div 卡共用 `.cx-kpi`。
        const buttonStyle: CSSProperties = {
          ...(cardStyle ?? {}),
          textAlign: 'left',
          font: 'inherit',
          color: 'inherit',
          width: '100%',
        };
        const inner = (
          <>
            <div className="cx-kpi-label"><span>{card.label}</span></div>
            <div className="cx-kpi-value"><span className="ui09-kpi-stat">{card.value}</span></div>
          </>
        );
        if (kind === 'readonly') {
          return <div key={card.key} className="cx-kpi cx-col-3" style={cardStyle}>{inner}</div>;
        }
        const handleClick = () => {
          if (kind === 'all') { onSelect(undefined); return; }
          onSelect(policyState === kind ? undefined : kind);
        };
        return (
          <button
            key={card.key}
            type="button"
            className="cx-kpi cx-col-3"
            style={buttonStyle}
            aria-pressed={active}
            onClick={handleClick}
          >
            {inner}
          </button>
        );
      })}
    </div>
  );
}

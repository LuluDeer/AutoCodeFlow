/**
 * R12 · 375 收件箱分组卡（页面外提）。
 *
 * 桌面单小节可直接使用小节标题；小屏（≤768）把卡头变成可点折叠开关。
 *
 * 为什么外提：`InboxPage` 的默认导出是 `check:size-caps` 的度量单元（300 行），
 * 折叠开关 + 卡头计数若留在页面里会把组件体推过红线。外提的是纯版式，
 * 展开状态仍由页面持有（筛选后「第一组」会变，状态不能藏在卡片内部）。
 */
import type { ReactNode } from 'react';
import { DownOutlined, RightOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import type { InboxGroupKey } from '../../components/inbox/InboxGroups';

export interface InboxGroupCardProps {
  group: { key: InboxGroupKey; labelKey: string };
  hidden: boolean;
  standalone: boolean;
  /** 搜索/筛选后可见行数；有告警或已在单节内展示时省去组级计数。 */
  itemCount: number | null;
  /** 小屏形态：显示折叠开关。桌面端恒 false，DOM 与改动前一致。 */
  mobile: boolean;
  expanded: boolean;
  onToggle: () => void;
  children: ReactNode;
}

export default function InboxGroupCard({
  group,
  hidden,
  standalone,
  itemCount,
  mobile,
  expanded,
  onToggle,
  children,
}: InboxGroupCardProps) {
  const { t } = useTranslation();
  const title = group.key === 'signals' ? t('inbox.group.diagnostics')
    : group.key === 'needsInput' ? t('inbox.group.coordination') : t(group.labelKey);
  if (!mobile) {
    return (
      <section hidden={hidden} className="cx-card qp-group" data-testid={`inbox-group-${group.key}`}>
        {!standalone && (
          <div className="cx-card-head">
            <h2 className="cx-card-title">{title}</h2>
          </div>
        )}
        <div className="cx-card-body qp-group-body">{children}</div>
      </section>
    );
  }
  return (
    <section hidden={hidden} className="cx-card qp-group qp-group--collapsible" data-testid={`inbox-group-${group.key}`}>
      <div className="cx-card-head qp-group-head">
        <button
          type="button"
          className="qp-group-toggle"
          aria-expanded={expanded}
          aria-controls={`inbox-group-body-${group.key}`}
          aria-label={`${expanded ? t('inbox.group.collapse') : t('inbox.group.expand')} ${title}`}
          data-testid={`inbox-group-toggle-${group.key}`}
          onClick={onToggle}
        >
          <span className="qp-group-chevron" aria-hidden>
            {expanded ? <DownOutlined /> : <RightOutlined />}
          </span>
          <span className="cx-card-title">{title}</span>
          {itemCount !== null && itemCount > 0 && (
            <span className="qp-count" data-testid={`inbox-group-count-${group.key}`}>
              {t('inbox.count.total', { n: itemCount })}
            </span>
          )}
        </button>
      </div>
      {expanded && (
        <div id={`inbox-group-body-${group.key}`} className="cx-card-body qp-group-body">
          {children}
        </div>
      )}
    </section>
  );
}

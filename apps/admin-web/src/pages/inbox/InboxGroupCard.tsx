/**
 * R12 · 375 收件箱分组卡（页面外提）。
 *
 * 桌面端保持原版式：`cx-card` 分组卡 + 卡头标题 + 全部小节一次渲染；
 * 小屏（≤768）把卡头变成可点折叠开关：**默认只展开第一组**，其余组折叠。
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
  /** 本组当前可见条数（搜索/筛选后的行数，不是服务端总数）。 */
  itemCount: number;
  /** 小屏形态：显示折叠开关。桌面端恒 false，DOM 与改动前一致。 */
  mobile: boolean;
  expanded: boolean;
  onToggle: () => void;
  children: ReactNode;
}

export default function InboxGroupCard({
  group,
  itemCount,
  mobile,
  expanded,
  onToggle,
  children,
}: InboxGroupCardProps) {
  const { t } = useTranslation();
  if (!mobile) {
    return (
      <section className="cx-card qp-group" data-testid={`inbox-group-${group.key}`}>
        <div className="cx-card-head">
          <div>
            <h2 className="cx-card-title">{t(group.labelKey)}</h2>
          </div>
        </div>
        <div className="cx-card-body qp-group-body">{children}</div>
      </section>
    );
  }
  return (
    <section className="cx-card qp-group qp-group--collapsible" data-testid={`inbox-group-${group.key}`}>
      <div className="cx-card-head qp-group-head">
        <button
          type="button"
          className="qp-group-toggle"
          aria-expanded={expanded}
          aria-controls={`inbox-group-body-${group.key}`}
          aria-label={`${expanded ? t('inbox.group.collapse') : t('inbox.group.expand')} ${t(group.labelKey)}`}
          data-testid={`inbox-group-toggle-${group.key}`}
          onClick={onToggle}
        >
          <span className="qp-group-chevron" aria-hidden>
            {expanded ? <DownOutlined /> : <RightOutlined />}
          </span>
          <span className="cx-card-title">{t(group.labelKey)}</span>
          <span className="qp-count" data-testid={`inbox-group-count-${group.key}`}>
            {t('inbox.count.total', { n: itemCount })}
          </span>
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

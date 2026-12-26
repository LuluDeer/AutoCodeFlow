import { Skeleton as AntSkeleton, Card } from 'antd';
import '../styles/ux-skeleton-empty.css';

export type SkeletonVariant = 'table' | 'cards' | 'detail' | 'timeline';

/**
 * UI-08 首屏骨架判据（共享纯函数）：初次加载（请求在途、无数据、未出错）→ 骨架；
 * 翻页/刷新已有数据、请求出错、筛选无匹配等场景不走骨架（由各页空态/错误态承接）。
 * 与各列表页内既有同名判据同口径，供新页面直接复用，避免再散落一份布尔表达式。
 */
export function shouldShowPageSkeleton(loading: boolean, error: unknown, count: number): boolean {
  return loading && count === 0 && !error;
}

export interface PageSkeletonProps {
  /** 形态：table=列表页 / cards=卡片网格 / detail=详情双栏 / timeline=工作台对话时间线 */
  variant?: SkeletonVariant;
  /** 行数/卡片数/轮次数（默认 table 5 行、cards 4 张、detail 4 段、timeline 3 轮） */
  rows?: number;
  style?: React.CSSProperties;
  className?: string;
}

const TABLE_PRIMARY_WIDTHS = ['72%', '54%', '80%', '62%', '48%', '76%'] as const;
const TABLE_PILL_WIDTHS = ['64px', '52px', '72px', '58px', '68px'] as const;
const TABLE_META_WIDTHS = ['78%', '64%', '86%', '70%', '58%'] as const;
const DETAIL_LINE_WIDTHS = ['92%', '78%', '86%', '64%', '82%', '56%'] as const;
const USER_BUBBLE_WIDTHS = [
  ['84%', '56%'],
  ['72%', '44%'],
] as const;

function TableSkeleton({ count, style, className }: { count: number; style?: React.CSSProperties; className?: string }) {
  return (
    <div
      data-testid="page-skeleton"
      data-variant="table"
      aria-busy="true"
      className={['acf-page-skel', 'acf-page-skel--table', className].filter(Boolean).join(' ')}
      style={style}
    >
      <div className="acf-skel-table">
        <div className="acf-skel-table__head" aria-hidden="true">
          <span className="acf-skel-bar acf-skel-bar--sm acf-motion-shimmer" style={{ width: '38%' }} />
          <span className="acf-skel-bar acf-skel-bar--sm acf-motion-shimmer" style={{ width: '54px' }} />
          <span className="acf-skel-bar acf-skel-bar--sm acf-motion-shimmer acf-skel-table__cell--hide-sm" style={{ width: '68px' }} />
          <span className="acf-skel-bar acf-skel-bar--sm acf-motion-shimmer acf-skel-table__cell--hide-sm" style={{ width: '44px', marginLeft: 'auto' }} />
        </div>
        {Array.from({ length: count }, (_, i) => (
          <div key={i} className="acf-skel-table__row">
            <div className="acf-skel-table__primary">
              <AntSkeleton
                active
                title={false}
                paragraph={{ rows: 1, width: TABLE_PRIMARY_WIDTHS[i % TABLE_PRIMARY_WIDTHS.length] }}
              />
            </div>
            <div className="acf-skel-table__cell" aria-hidden="true">
              <span
                className="acf-skel-pill acf-motion-shimmer"
                style={{ width: TABLE_PILL_WIDTHS[i % TABLE_PILL_WIDTHS.length] }}
              />
            </div>
            <div className="acf-skel-table__cell acf-skel-table__cell--hide-sm" aria-hidden="true">
              <span
                className="acf-skel-bar acf-motion-shimmer"
                style={{ width: TABLE_META_WIDTHS[i % TABLE_META_WIDTHS.length] }}
              />
            </div>
            <div className="acf-skel-table__cell acf-skel-table__cell--end acf-skel-table__cell--hide-sm" aria-hidden="true">
              <span className="acf-skel-bar acf-skel-bar--action acf-motion-shimmer" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function CardsSkeleton({ count, style, className }: { count: number; style?: React.CSSProperties; className?: string }) {
  return (
    <div
      data-testid="page-skeleton"
      data-variant="cards"
      aria-busy="true"
      className={['acf-page-skel', 'acf-page-skel--cards', 'acf-skel-cards', className].filter(Boolean).join(' ')}
      style={style}
    >
      {Array.from({ length: count }, (_, i) => (
        <Card key={i} className="acf-skel-card" styles={{ body: { padding: 16 } }}>
          <div className="acf-skel-card__head" aria-hidden="true">
            <span className="acf-skel-circle acf-motion-shimmer" style={{ width: 28, height: 28 }} />
            <span
              className="acf-skel-pill acf-motion-shimmer"
              style={{ width: TABLE_PILL_WIDTHS[i % TABLE_PILL_WIDTHS.length] }}
            />
          </div>
          <AntSkeleton active paragraph={{ rows: 2 }} />
          <div className="acf-skel-card__foot" aria-hidden="true">
            <span className="acf-skel-bar acf-skel-bar--sm acf-motion-shimmer" style={{ width: '42%' }} />
            <span className="acf-skel-bar acf-skel-bar--sm acf-motion-shimmer" style={{ width: '26%' }} />
          </div>
        </Card>
      ))}
    </div>
  );
}

function DetailSkeleton({ count, style, className }: { count: number; style?: React.CSSProperties; className?: string }) {
  return (
    <div
      data-testid="page-skeleton"
      data-variant="detail"
      aria-busy="true"
      className={['acf-page-skel', 'acf-page-skel--detail', 'acf-skel-detail', className].filter(Boolean).join(' ')}
      style={style}
    >
      <div className="acf-skel-detail__head" aria-hidden="true">
        <div className="acf-skel-detail__title-group">
          <span className="acf-skel-bar acf-skel-bar--sm acf-motion-shimmer" style={{ width: '120px' }} />
          <span className="acf-skel-bar acf-skel-bar--lg acf-motion-shimmer" style={{ width: '58%' }} />
          <div className="acf-skel-detail__meta">
            <span className="acf-skel-pill acf-motion-shimmer" style={{ width: '76px' }} />
            <span className="acf-skel-pill acf-motion-shimmer" style={{ width: '98px' }} />
            <span className="acf-skel-pill acf-motion-shimmer" style={{ width: '84px' }} />
            <span className="acf-skel-pill acf-motion-shimmer" style={{ width: '112px' }} />
          </div>
        </div>
        <div className="acf-skel-detail__actions">
          <span className="acf-skel-bar acf-skel-bar--btn acf-motion-shimmer" style={{ width: '84px' }} />
          <span className="acf-skel-bar acf-skel-bar--btn acf-motion-shimmer" style={{ width: '96px' }} />
        </div>
      </div>

      <div className="acf-skel-detail__grid" aria-hidden="true">
        <div className="acf-skel-detail__panel">
          <span className="acf-skel-bar acf-skel-bar--md acf-motion-shimmer" style={{ width: '32%' }} />
          {Array.from({ length: count }, (_, i) => (
            <span
              key={i}
              className="acf-skel-bar acf-motion-shimmer"
              style={{ width: DETAIL_LINE_WIDTHS[i % DETAIL_LINE_WIDTHS.length] }}
            />
          ))}
          <div className="acf-skel-detail__code">
            <span className="acf-skel-bar acf-skel-bar--sm acf-motion-shimmer" style={{ width: '72%' }} />
            <span className="acf-skel-bar acf-skel-bar--sm acf-motion-shimmer" style={{ width: '88%' }} />
            <span className="acf-skel-bar acf-skel-bar--sm acf-motion-shimmer" style={{ width: '54%' }} />
          </div>
        </div>

        <div className="acf-skel-detail__panel">
          <span className="acf-skel-bar acf-skel-bar--md acf-motion-shimmer" style={{ width: '44%' }} />
          {Array.from({ length: 3 }, (_, i) => (
            <div key={i} className="acf-skel-detail__kv">
              <span className="acf-skel-bar acf-skel-bar--sm acf-motion-shimmer" style={{ width: '34%' }} />
              <span className="acf-skel-bar acf-skel-bar--sm acf-motion-shimmer" style={{ width: i % 2 === 0 ? '42%' : '52%' }} />
            </div>
          ))}
          <span className="acf-skel-bar acf-skel-bar--sm acf-motion-shimmer" style={{ width: '68%', marginTop: 4 }} />
        </div>
      </div>
    </div>
  );
}

function TimelineSkeleton({ count, style, className }: { count: number; style?: React.CSSProperties; className?: string }) {
  return (
    <div
      data-testid="page-skeleton"
      data-variant="timeline"
      aria-busy="true"
      className={['acf-page-skel', 'acf-page-skel--timeline', 'acf-skel-timeline', className].filter(Boolean).join(' ')}
      style={style}
    >
      {Array.from({ length: count }, (_, i) => {
        const isUserTurn = count > 1 && i % 2 === 0;
        if (isUserTurn) {
          const widths = USER_BUBBLE_WIDTHS[(i / 2) % USER_BUBBLE_WIDTHS.length];
          return (
            <div key={i} className="acf-skel-turn acf-skel-turn--user" aria-hidden="true">
              <div className="acf-skel-bubble--user">
                <span className="acf-skel-bar acf-motion-shimmer" style={{ width: widths[0] }} />
                <span className="acf-skel-bar acf-skel-bar--sm acf-motion-shimmer" style={{ width: widths[1] }} />
              </div>
            </div>
          );
        }
        return (
          <div key={i} className="acf-skel-turn acf-skel-turn--assistant" aria-hidden="true">
            <span className="acf-skel-circle acf-skel-turn__avatar acf-motion-shimmer" />
            <div className="acf-skel-turn__content">
              <div className="acf-skel-turn__lines">
                <span className="acf-skel-bar acf-skel-bar--md acf-motion-shimmer" style={{ width: '78%' }} />
                <span className="acf-skel-bar acf-motion-shimmer" style={{ width: '92%' }} />
                <span className="acf-skel-bar acf-motion-shimmer" style={{ width: '61%' }} />
              </div>
              <div className="acf-skel-tool-fold">
                <div className="acf-skel-tool-fold__head">
                  <div className="acf-skel-tool-fold__lead">
                    <span className="acf-skel-circle acf-motion-shimmer" style={{ width: 10, height: 10 }} />
                    <span className="acf-skel-bar acf-skel-bar--sm acf-motion-shimmer" style={{ width: '44%' }} />
                  </div>
                  <span className="acf-skel-pill acf-motion-shimmer" style={{ width: '52px', height: 18 }} />
                </div>
                <div className="acf-skel-tool-fold__lines">
                  <span className="acf-skel-bar acf-skel-bar--sm acf-motion-shimmer" style={{ width: '84%' }} />
                  <span className="acf-skel-bar acf-skel-bar--sm acf-motion-shimmer" style={{ width: '58%' }} />
                </div>
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

/**
 * UI-08 + UX-OPT-7 同构加载态标准骨架屏：
 * 覆盖 table（仿表头+错落多列）、cards（2-3 列网格）、detail（标题+元信息+双栏）、
 * timeline（工作台对话气泡+工具折行占位）四种与真实布局同构的形态。
 */
export default function PageSkeleton({ variant = 'table', rows, style, className }: PageSkeletonProps) {
  if (variant === 'cards') {
    return <CardsSkeleton count={rows ?? 4} style={style} className={className} />;
  }
  if (variant === 'detail') {
    return <DetailSkeleton count={rows ?? 4} style={style} className={className} />;
  }
  if (variant === 'timeline') {
    return <TimelineSkeleton count={rows ?? 3} style={style} className={className} />;
  }
  return <TableSkeleton count={rows ?? 5} style={style} className={className} />;
}

/**
 * 能力用量看板 · 移动端卡片列表（MOBILE-CARD-01，≤768px 结构级降级）。
 *
 * 桌面两张 Table 在 390px 真栈下：按能力表实测 497px > 内容宽 364px，
 * 「拦截 / 用量占比」两列被横向裁掉，「激活次数」表头被挤成竖排。CSS 无法把
 * Table 变成卡片，故由页面按 `useIsMobile()` 做结构级切换，本组件承载移动形态：
 *
 *   · 按能力：一张 `Card size="small"` 一个能力——标识（mono）+ 次数 +
 *     成功 / 失败 / 拦截三态 Tag + 用量占比 Progress（口径与桌面列逐字一致）；
 *   · 按项目：一张卡片一个项目——projectId（mono）或「未归属项目」+ 次数。
 *
 * 只消费父页面已取到的 `data`，不自己发请求；空数组在各自区块内显示空态，
 * 避免把「这一类没有数据」误读成整页无激活记录。
 */
import type { ReactNode } from 'react';
import { Card, Progress, Tag } from 'antd';
import { useTranslation } from 'react-i18next';
import type {
  ActivationProjectStat,
  ActivationStats,
  ActivationStatsEntry,
} from '../../api/capability-activation';

interface ActivationStatsMobileCardsProps {
  data: ActivationStats;
}

/** 卡片内两行信息的公共排版：主标识在左，数值在右且不换行。 */
function countLine(label: string, count: number, main: ReactNode) {
  return (
    <div
      style={{
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'baseline',
        gap: 8,
      }}
    >
      <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>
        {main}
      </span>
      <span style={{ flex: 'none', whiteSpace: 'nowrap' }}>
        <span className="sys-muted" style={{ fontSize: 12, marginRight: 4 }}>
          {label}
        </span>
        <span className="sys-mono" style={{ fontWeight: 600 }}>{count}</span>
      </span>
    </div>
  );
}

function CapabilityCard({
  entry,
  total,
}: {
  entry: ActivationStatsEntry;
  total: number;
}) {
  const { t } = useTranslation();
  const percent = total ? Math.round((entry.count / total) * 100) : 0;

  return (
    <Card size="small" data-testid={`activation-mobile-capability-${entry.capabilityKey}`}>
      {countLine(
        t('activation.col.count'),
        entry.count,
        <span className="sys-mono" style={{ fontWeight: 600 }}>{entry.capabilityKey}</span>,
      )}
      <div style={{ marginTop: 6, display: 'flex', flexWrap: 'wrap', gap: 4 }}>
        <Tag color="success" style={{ marginInlineEnd: 0 }}>
          {t('activation.success.count', { count: entry.success })}
        </Tag>
        <Tag color="error" style={{ marginInlineEnd: 0 }}>
          {t('activation.failure.count', { count: entry.failure })}
        </Tag>
        <Tag color="warning" style={{ marginInlineEnd: 0 }}>
          {t('activation.blocked.count', { count: entry.blocked })}
        </Tag>
      </div>
      <Progress percent={percent} size="small" style={{ marginBottom: 0 }} />
    </Card>
  );
}

function ProjectCard({ stat }: { stat: ActivationProjectStat }) {
  const { t } = useTranslation();

  return (
    <Card
      size="small"
      data-testid={`activation-mobile-project-${stat.projectId ?? 'unassigned'}`}
    >
      {countLine(
        t('activation.col.count'),
        stat.count,
        stat.projectId ? (
          <span className="sys-mono" style={{ fontWeight: 600 }}>{stat.projectId}</span>
        ) : (
          <span>{t('activation.unassigned')}</span>
        ),
      )}
    </Card>
  );
}

export default function ActivationStatsMobileCards({
  data,
}: ActivationStatsMobileCardsProps) {
  const { t } = useTranslation();

  return (
    <div
      data-testid="activation-mobile-cards"
      style={{ display: 'flex', flexDirection: 'column', gap: 12 }}
    >
      <section className="cx-card" data-testid="activation-mobile-capabilities">
        <div className="cx-card-head">
          <div>
            <h2 className="cx-card-title">{t('activation.byCapability')}</h2>
          </div>
        </div>
        <div
          style={{ padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: 8 }}
        >
          {data.byCapability.length === 0 ? (
            <div className="cx-empty" data-testid="activation-mobile-capabilities-empty">
              <p className="cx-empty-title">{t('activation.empty')}</p>
            </div>
          ) : (
            data.byCapability.map((entry) => (
              <CapabilityCard key={entry.capabilityKey} entry={entry} total={data.total} />
            ))
          )}
        </div>
      </section>

      <section className="cx-card" data-testid="activation-mobile-projects">
        <div className="cx-card-head">
          <div>
            <h2 className="cx-card-title">{t('activation.byProject')}</h2>
          </div>
        </div>
        <div
          style={{ padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: 8 }}
        >
          {data.byProject.length === 0 ? (
            <div className="cx-empty" data-testid="activation-mobile-projects-empty">
              <p className="cx-empty-title">{t('activation.empty')}</p>
            </div>
          ) : (
            data.byProject.map((stat) => (
              <ProjectCard key={stat.projectId ?? 'unassigned'} stat={stat} />
            ))
          )}
        </div>
      </section>
    </div>
  );
}

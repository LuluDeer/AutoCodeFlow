/**
 * 值守职责重叠预警展示面板（嵌入 CharterFormModal）。
 *
 * 消费 `POST /employee-duty/check-overlap` 返回的按 score 排序候选列表，
 * 仅作预警提示，不硬拦截有意设置的双活冗余配置。
 */
import { Alert, Space, Tag, Typography } from 'antd';
import { WarningOutlined, CheckCircleOutlined } from '@ant-design/icons';
import { useDutyHardeningCopy } from './duty-hardening-copy';
import type { CheckDutyOverlapResponse, DutyOverlapMatch } from './types';

interface DutyOverlapAlertProps {
  result: CheckDutyOverlapResponse | null;
}

const { Text } = Typography;

function toPct(value: number): number {
  return Math.round(Math.max(0, Math.min(1, value)) * 100);
}

function OverlapCandidateCard({
  item,
  rank,
}: {
  item: DutyOverlapMatch;
  rank: number;
}) {
  const copy = useDutyHardeningCopy();
  const scorePct = toPct(item.score);
  const tokenPct = toPct(item.tokenJaccard);
  const bigramPct = toPct(item.bigramJaccard);

  return (
    <div className="acf-duty-overlap-card" data-testid={`duty-overlap-item-${item.charterId}`}>
      <div className="acf-duty-overlap-card-head">
        <Space size={6} wrap>
          <Tag color={scorePct >= 65 ? 'error' : 'warning'}>
            #{rank} · {copy.overlapScoreLabel(scorePct)}
          </Tag>
          <Text strong>{item.charterName}</Text>
          {item.scopeOverlap && <Tag color="orange">{copy.overlapScopeMatch}</Tag>}
          {!item.enabled && <Tag>{copy.overlapDisabledTag}</Tag>}
        </Space>
        <span className="acf-duty-overlap-meta">
          {copy.overlapJaccardMeta(tokenPct, bigramPct)}
        </span>
      </div>
      <div style={{ marginTop: 6 }}>
        <Space size={4} wrap>
          <Text type="secondary" style={{ fontSize: 12 }}>
            {item.scopeType}
            {item.scopeRef ? ` · ${item.scopeRef}` : ''}
          </Text>
          {item.matchedKeywords.length > 0 && (
            <>
              <Text type="secondary" style={{ fontSize: 12 }}>
                | {copy.overlapKeywordsLabel}:
              </Text>
              {item.matchedKeywords.slice(0, 8).map((kw) => (
                <Tag key={kw} color="gold" style={{ marginInlineEnd: 0 }}>
                  {kw}
                </Tag>
              ))}
            </>
          )}
        </Space>
      </div>
      {item.reasons.length > 0 && (
        <div style={{ marginTop: 4 }}>
          <Text type="secondary" style={{ fontSize: 12 }}>
            {item.reasons.join(' · ')}
          </Text>
        </div>
      )}
    </div>
  );
}

export default function DutyOverlapAlert({ result }: DutyOverlapAlertProps) {
  const copy = useDutyHardeningCopy();
  if (!result) return null;

  if (!result.hasOverlap || result.candidates.length === 0) {
    return (
      <div className="acf-duty-overlap-panel" data-testid="duty-overlap-clear">
        <Alert
          type="success"
          showIcon
          icon={<CheckCircleOutlined />}
          title={copy.overlapClearTitle}
          description={copy.overlapClearDesc(toPct(result.threshold))}
        />
      </div>
    );
  }

  return (
    <div className="acf-duty-overlap-panel" data-testid="duty-overlap-warning">
      <Alert
        type="warning"
        showIcon
        icon={<WarningOutlined />}
        title={copy.overlapWarnTitle(result.candidates.length)}
        description={
          <div>
            <Text type="secondary" style={{ fontSize: 12 }}>
              {copy.overlapWarnAdvisory}
            </Text>
            <div className="acf-duty-overlap-list">
              {result.candidates.map((item, idx) => (
                <OverlapCandidateCard key={item.charterId} item={item} rank={idx + 1} />
              ))}
            </div>
          </div>
        }
      />
    </div>
  );
}

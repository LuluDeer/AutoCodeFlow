import { Alert, Collapse, Space, Tag, Typography } from 'antd';
import {
  CheckCircleOutlined,
  ExclamationCircleOutlined,
  WarningOutlined,
} from '@ant-design/icons';

import { formatDateTime } from '../../utils/timeFormat';
import type { EnvPromotionCopy } from './locales';
import {
  AssetTypeTag,
  EnvRoutePill,
  RiskLevelPill,
  Sha256Badge,
} from './PromotionBadges';
import type {
  FieldDiffEntry,
  ItemPreflightReport,
  MissingDependencyWarning,
  PreflightReport,
  PromotionItemAction,
} from './types';
import { formatDiffValue } from './utils';

const { Text } = Typography;

interface PreflightReportViewProps {
  report: PreflightReport;
  copy: EnvPromotionCopy;
  testId?: string;
}

const ACTION_TAG_COLOR: Record<PromotionItemAction, string> = {
  create: 'green',
  update: 'blue',
  unchanged: 'default',
};

const DIFF_KIND_COLOR: Record<FieldDiffEntry['kind'], string> = {
  added: 'green',
  removed: 'red',
  changed: 'orange',
};

function renderDiffKindLabel(kind: FieldDiffEntry['kind'], copy: EnvPromotionCopy): string {
  if (kind === 'added') return copy.preflight.diffAdded;
  if (kind === 'removed') return copy.preflight.diffRemoved;
  return copy.preflight.diffChanged;
}

function renderMissingDependencyCard(
  dep: MissingDependencyWarning,
  index: number,
  copy: EnvPromotionCopy,
) {
  const isError = dep.severity === 'error';
  return (
    <div
      key={`${dep.kind}-${dep.ref}-${dep.requiredBy}-${index}`}
      className={`acf-promo-dep-card acf-promo-dep-card--${dep.severity}`}
    >
      <Space wrap size={6} align="center">
        <Tag color={isError ? 'error' : 'warning'} style={{ marginInlineEnd: 0 }}>
          {isError ? copy.preflight.blockingTag : copy.preflight.warningTag}
        </Tag>
        <Tag style={{ marginInlineEnd: 0 }}>
          {copy.dependencyKind[dep.kind] ?? dep.kind}
        </Tag>
        <Text code style={{ fontSize: 12 }}>
          {dep.ref}
        </Text>
        <Text type="secondary" style={{ fontSize: 12 }}>
          {copy.preflight.requiredByLabel}: {dep.requiredBy}
        </Text>
      </Space>
      <Text style={{ fontSize: 12 }}>{dep.message}</Text>
    </div>
  );
}

function renderItemDiffBody(item: ItemPreflightReport, copy: EnvPromotionCopy) {
  return (
    <Space orientation="vertical" size="small" style={{ width: '100%' }}>
      <Space wrap size="small">
        <Text type="secondary" style={{ fontSize: 12 }}>
          naturalKey: <Text code>{item.naturalKey}</Text>
        </Text>
        {item.matchedTargetId ? (
          <Text type="secondary" style={{ fontSize: 12 }}>
            {copy.preflight.matchedTargetLabel}: <Text code>{item.matchedTargetId}</Text>
          </Text>
        ) : (
          <Text type="secondary" style={{ fontSize: 12 }}>
            {copy.preflight.newAssetLabel}
          </Text>
        )}
      </Space>

      {item.riskReasons.length > 0 ? (
        <Space wrap size={4}>
          {item.riskReasons.map((reason, idx) => (
            <Tag key={idx} color={item.riskLevel === 'high' ? 'error' : 'warning'}>
              {reason}
            </Tag>
          ))}
        </Space>
      ) : null}

      {item.missingDependencies.length > 0 ? (
        <Space orientation="vertical" size={6} style={{ width: '100%' }}>
          {item.missingDependencies.map((dep, idx) =>
            renderMissingDependencyCard(dep, idx, copy),
          )}
        </Space>
      ) : null}

      {item.fieldDiffs.length === 0 ? (
        <Text type="secondary" style={{ fontSize: 12 }}>
          {copy.preflight.noFieldChanges}
        </Text>
      ) : (
        <div className="acf-promo-table-scroll">
          <table className="acf-promo-diff-table">
            <thead>
              <tr>
                <th style={{ width: '24%' }}>{copy.preflight.fieldPathCol}</th>
                <th style={{ width: '12%' }}>{copy.preflight.changeKindCol}</th>
                <th style={{ width: '32%' }}>{copy.preflight.beforeCol}</th>
                <th style={{ width: '32%' }}>{copy.preflight.afterCol}</th>
              </tr>
            </thead>
            <tbody>
              {item.fieldDiffs.map((diff, idx) => (
                <tr key={`${diff.path}-${idx}`}>
                  <td className="acf-promo-diff-path">{diff.path}</td>
                  <td>
                    <Tag color={DIFF_KIND_COLOR[diff.kind]} style={{ marginInlineEnd: 0 }}>
                      {renderDiffKindLabel(diff.kind, copy)}
                    </Tag>
                  </td>
                  <td>
                    <pre className="acf-promo-diff-val acf-promo-diff-val--before">
                      {formatDiffValue(diff.before)}
                    </pre>
                  </td>
                  <td>
                    <pre className="acf-promo-diff-val acf-promo-diff-val--after">
                      {formatDiffValue(diff.after)}
                    </pre>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Space>
  );
}

export default function PreflightReportView({
  report,
  copy,
  testId = 'env-promotion-preflight-report',
}: PreflightReportViewProps) {
  const { summary } = report;

  const collapseItems = report.items.map((item, idx) => ({
    key: `${item.assetType}:${item.sourceId}:${idx}`,
    label: (
      <Space wrap size={6} align="center">
        <AssetTypeTag assetType={item.assetType} copy={copy} />
        <Tag color={ACTION_TAG_COLOR[item.action]} style={{ marginInlineEnd: 0 }}>
          {copy.itemAction[item.action]}
        </Tag>
        <Text strong>{item.displayName}</Text>
        <Text type="secondary" style={{ fontSize: 12 }}>
          ({item.changedFieldCount} {copy.preflight.summaryFieldDiffs})
        </Text>
        {item.missingDependencies.length > 0 ? (
          <Tag
            color={
              item.missingDependencies.some((d) => d.severity === 'error')
                ? 'error'
                : 'warning'
            }
            icon={<WarningOutlined />}
            style={{ marginInlineEnd: 0 }}
          >
            {item.missingDependencies.length}
          </Tag>
        ) : null}
        <RiskLevelPill riskLevel={item.riskLevel} copy={copy} />
      </Space>
    ),
    children: renderItemDiffBody(item, copy),
  }));

  const defaultActiveKeys = report.items
    .map((item, idx) =>
      item.changedFieldCount > 0 || item.missingDependencies.length > 0
        ? `${item.assetType}:${item.sourceId}:${idx}`
        : null,
    )
    .filter((k): k is string => k !== null)
    .slice(0, 4);

  return (
    <Space orientation="vertical" size="middle" style={{ width: '100%' }} data-testid={testId}>
      {/* SHA-256 Integrity Status Banner */}
      <Alert
        type={report.integrityValid ? 'success' : 'error'}
        showIcon
        icon={
          report.integrityValid ? <CheckCircleOutlined /> : <ExclamationCircleOutlined />
        }
        title={
          report.integrityValid
            ? copy.preflight.integrityOkTitle
            : copy.preflight.integrityFailTitle
        }
        description={
          report.integrityValid ? (
            <Space wrap size="small" align="center">
              <Sha256Badge
                hash={report.contentHash}
                integrityValid={report.integrityValid}
                copy={copy}
              />
              <Text type="secondary" style={{ fontSize: 12 }}>
                {copy.preflight.checkedAtLabel}: {formatDateTime(report.checkedAt)}
              </Text>
            </Space>
          ) : (
            copy.preflight.integrityFailDesc
          )
        }
      />

      {/* Route + Risk Tier Strip */}
      <div className="acf-promo-preflight-header">
        <EnvRoutePill
          sourceEnv={report.sourceEnv}
          targetEnv={report.targetEnv}
          copy={copy}
        />
        <Space wrap size="small" align="center">
          <Text type="secondary" style={{ fontSize: 12 }}>
            {copy.preflight.riskTierLabel}:
          </Text>
          <RiskLevelPill riskLevel={report.riskLevel} copy={copy} />
        </Space>
      </div>

      {/* Risk Reasons */}
      {report.riskReasons.length > 0 ? (
        <Alert
          type={report.riskLevel === 'high' ? 'error' : 'warning'}
          showIcon
          title={copy.preflight.riskReasonsTitle}
          description={
            <ul style={{ margin: 0, paddingLeft: 18 }}>
              {report.riskReasons.map((reason, idx) => (
                <li key={idx} style={{ fontSize: 12 }}>
                  {reason}
                </li>
              ))}
            </ul>
          }
        />
      ) : null}

      {/* Summary Metric Strip */}
      <div className="acf-promo-stat-grid">
        <div className="acf-promo-stat-box">
          <div className="acf-promo-stat-label">{copy.preflight.summaryToCreate}</div>
          <div className="acf-promo-stat-val">{summary.toCreate}</div>
        </div>
        <div className="acf-promo-stat-box">
          <div className="acf-promo-stat-label">{copy.preflight.summaryToUpdate}</div>
          <div className="acf-promo-stat-val">{summary.toUpdate}</div>
        </div>
        <div className="acf-promo-stat-box">
          <div className="acf-promo-stat-label">{copy.preflight.summaryUnchanged}</div>
          <div className="acf-promo-stat-val">{summary.unchanged}</div>
        </div>
        <div className="acf-promo-stat-box">
          <div className="acf-promo-stat-label">{copy.preflight.summaryFieldDiffs}</div>
          <div className="acf-promo-stat-val">{summary.totalFieldDiffs}</div>
        </div>
        <div className="acf-promo-stat-box">
          <div className="acf-promo-stat-label">{copy.preflight.summaryMissingDeps}</div>
          <div className="acf-promo-stat-val">{summary.missingDependencyCount}</div>
        </div>
        <div className="acf-promo-stat-box">
          <div className="acf-promo-stat-label">{copy.preflight.summaryBlockingErrors}</div>
          <div className="acf-promo-stat-val">{summary.blockingErrorCount}</div>
        </div>
      </div>

      {/* Missing Dependencies Section */}
      <Space orientation="vertical" size="small" style={{ width: '100%' }}>
        <Text strong>{copy.preflight.missingDepsTitle}</Text>
        {report.missingDependencies.length === 0 ? (
          <Alert type="success" showIcon title={copy.preflight.missingDepsEmpty} />
        ) : (
          <Space orientation="vertical" size={6} style={{ width: '100%' }}>
            {report.missingDependencies.map((dep, idx) =>
              renderMissingDependencyCard(dep, idx, copy),
            )}
          </Space>
        )}
      </Space>

      {/* Per-Asset Structural Diff Accordion */}
      <Space orientation="vertical" size="small" style={{ width: '100%' }}>
        <Text strong>
          {copy.preflight.itemsDiffTitle} ({report.items.length})
        </Text>
        <Collapse size="small" defaultActiveKey={defaultActiveKeys} items={collapseItems} />
      </Space>
    </Space>
  );
}

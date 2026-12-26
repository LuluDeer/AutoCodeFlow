import { Button, Space, Tag, Tooltip } from 'antd';
import {
  ArrowRightOutlined,
  CheckCircleOutlined,
  ClockCircleOutlined,
  CloseCircleOutlined,
  CopyOutlined,
  ExclamationCircleOutlined,
  FileTextOutlined,
  RollbackOutlined,
  SafetyCertificateOutlined,
  TeamOutlined,
  WarningOutlined,
} from '@ant-design/icons';

import { copyText } from '../../utils/clipboard';
import { message } from '../../utils/toast';
import type { EnvPromotionCopy } from './locales';
import type {
  PromotionAssetType,
  PromotionBundleStatus,
  PromotionEnvironment,
  PromotionRiskLevel,
} from './types';
import { shortSha256 } from './utils';

export function EnvPill({
  env,
  copy,
}: {
  env: PromotionEnvironment;
  copy: EnvPromotionCopy;
}) {
  return (
    <span className={`acf-promo-env-pill acf-promo-env-pill--${env}`}>
      <span className="acf-promo-env-dot" aria-hidden="true" />
      <span>{copy.env[env]}</span>
    </span>
  );
}

export function EnvRoutePill({
  sourceEnv,
  targetEnv,
  copy,
}: {
  sourceEnv: PromotionEnvironment;
  targetEnv: PromotionEnvironment;
  copy: EnvPromotionCopy;
}) {
  return (
    <span className="acf-promo-route">
      <EnvPill env={sourceEnv} copy={copy} />
      <ArrowRightOutlined className="acf-promo-route-arrow" aria-hidden="true" />
      <EnvPill env={targetEnv} copy={copy} />
    </span>
  );
}

export function BundleStatusTag({
  status,
  copy,
}: {
  status: PromotionBundleStatus;
  copy: EnvPromotionCopy;
}) {
  switch (status) {
    case 'draft':
      return (
        <Tag icon={<FileTextOutlined />} style={{ marginInlineEnd: 0 }}>
          {copy.status.draft}
        </Tag>
      );
    case 'pending_approval':
      return (
        <Tag color="warning" icon={<ClockCircleOutlined />} style={{ marginInlineEnd: 0 }}>
          {copy.status.pending_approval}
        </Tag>
      );
    case 'approved':
      return (
        <Tag color="processing" icon={<SafetyCertificateOutlined />} style={{ marginInlineEnd: 0 }}>
          {copy.status.approved}
        </Tag>
      );
    case 'applied':
      return (
        <Tag color="success" icon={<CheckCircleOutlined />} style={{ marginInlineEnd: 0 }}>
          {copy.status.applied}
        </Tag>
      );
    case 'rolled_back':
      return (
        <Tag color="purple" icon={<RollbackOutlined />} style={{ marginInlineEnd: 0 }}>
          {copy.status.rolled_back}
        </Tag>
      );
    case 'rejected':
      return (
        <Tag color="error" icon={<CloseCircleOutlined />} style={{ marginInlineEnd: 0 }}>
          {copy.status.rejected}
        </Tag>
      );
  }
}

export function RiskLevelPill({
  riskLevel,
  copy,
}: {
  riskLevel: PromotionRiskLevel;
  copy: EnvPromotionCopy;
}) {
  const icon =
    riskLevel === 'high' ? (
      <ExclamationCircleOutlined />
    ) : riskLevel === 'medium' ? (
      <WarningOutlined />
    ) : (
      <CheckCircleOutlined />
    );
  return (
    <span className={`acf-promo-risk-pill acf-promo-risk-pill--${riskLevel}`}>
      {icon}
      <span>{copy.risk[riskLevel]}</span>
    </span>
  );
}

const ASSET_TYPE_COLOR: Record<PromotionAssetType, string> = {
  task: 'blue',
  sop: 'cyan',
  employee_version: 'purple',
  orchestration_graph: 'geekblue',
};

export function AssetTypeTag({
  assetType,
  copy,
}: {
  assetType: PromotionAssetType;
  copy: EnvPromotionCopy;
}) {
  return (
    <Tag color={ASSET_TYPE_COLOR[assetType]} style={{ marginInlineEnd: 0 }}>
      {copy.assetType[assetType]}
    </Tag>
  );
}

export function DualControlBadge({
  requireDualControl,
  copy,
}: {
  requireDualControl: boolean;
  copy: EnvPromotionCopy;
}) {
  if (!requireDualControl) {
    return (
      <Tag style={{ marginInlineEnd: 0, fontSize: 11 }}>{copy.badges.singleControl}</Tag>
    );
  }
  return (
    <Tooltip title={copy.badges.dualControlTooltip}>
      <span className="acf-promo-dual-badge">
        <TeamOutlined aria-hidden="true" />
        <span>{copy.badges.dualControl}</span>
      </span>
    </Tooltip>
  );
}

export function Sha256Badge({
  hash,
  integrityValid,
  copy,
  full = false,
}: {
  hash: string;
  integrityValid?: boolean;
  copy: EnvPromotionCopy;
  full?: boolean;
}) {
  const handleCopy = async () => {
    const ok = await copyText(hash);
    if (ok) message.success(copy.toast.copiedSha256);
    else message.error(copy.toast.copyFailed);
  };

  const stateClass =
    integrityValid === true
      ? ' acf-promo-sha-chip--valid'
      : integrityValid === false
        ? ' acf-promo-sha-chip--invalid'
        : '';

  const statusIcon =
    integrityValid === true ? (
      <CheckCircleOutlined aria-hidden="true" />
    ) : integrityValid === false ? (
      <CloseCircleOutlined aria-hidden="true" />
    ) : (
      <SafetyCertificateOutlined aria-hidden="true" />
    );

  const tooltipText =
    integrityValid === true
      ? `${copy.badges.integrityValid}: ${hash}`
      : integrityValid === false
        ? `${copy.badges.integrityInvalid}: ${hash}`
        : hash;

  return (
    <Space size={4} align="center">
      <Tooltip title={tooltipText}>
        <span className={`acf-promo-sha-chip${stateClass}`}>
          {statusIcon}
          <span>{full ? hash : shortSha256(hash)}</span>
        </span>
      </Tooltip>
      <Tooltip title={copy.actions.copySha256}>
        <Button
          type="text"
          size="small"
          icon={<CopyOutlined />}
          aria-label={copy.actions.copySha256}
          onClick={() => void handleCopy()}
        />
      </Tooltip>
    </Space>
  );
}

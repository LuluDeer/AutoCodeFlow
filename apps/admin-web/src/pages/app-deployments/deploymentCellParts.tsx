import { useState } from 'react';
import type { ReactNode } from 'react';
import { Link, useInRouterContext } from 'react-router-dom';
import { Button, Space, Typography } from 'antd';
import { CopyOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { message } from '../../utils/toast';
import { copyText } from '../../utils/clipboard';
import { isAdminOnlyRoute } from '../../routes/route-registry';
import type { AppDeployment } from '../../api/applications';
import { deploymentFailureHint, FAILURE_HINT_T } from './deploymentFailureHint';

const { Text } = Typography;
export const STATUS_CONFIG = (t: (k: string) => string): Record<string, { color: string; label: string }> => ({
  running: { color: 'green', label: t('appDeploy.status.running') },
  stopped: { color: 'default', label: t('appDeploy.status.stopped') },
  deploying: { color: 'blue', label: t('appDeploy.status.deploying') },
  failed: { color: 'red', label: t('appDeploy.status.failed') },
  pending: { color: 'orange', label: t('appDeploy.status.pending') },
  upgrading: { color: 'cyan', label: t('appDeploy.status.upgrading') },
});

/** DEP-04: 审批状态展示配置（null=非审批路径不渲染） */
export const APPROVAL_CONFIG = (t: (k: string) => string): Record<string, { color: string; label: string }> => ({
  pending_approval: { color: 'gold', label: t('appDeploy.approval.pending') },
  approved: { color: 'green', label: t('appDeploy.approval.approved') },
  rejected: { color: 'red', label: t('appDeploy.approval.rejected') },
  cancelled: { color: 'default', label: t('appDeploy.approval.cancelled') },
});
/** P1-9：灰度发布阶段展示配置（与后端 RolloutState 枚举对齐）。 */
export const ROLLOUT_CONFIG: Record<string, { color: string; label: (t: (k: string) => string) => string }> = {
  pending: { color: 'blue', label: (t) => t('appDeploy.rollout.state.pending') },
  probing: { color: 'orange', label: (t) => t('appDeploy.rollout.state.probing') },
  promoted: { color: 'green', label: (t) => t('appDeploy.rollout.state.promoted') },
  failed: { color: 'red', label: (t) => t('appDeploy.rollout.state.failed') },
  rolled_back: { color: 'volcano', label: (t) => t('appDeploy.rollout.state.rolledBack') },
};

/**
 * P1-8（UX-AUDIT-2026-09-21）：失败详情可展开 + 一键复制。
 *
 * 旧实现用单行 ellipsis tooltip 渲染 statusMessage；而 executor-node 非 0 退出现在
 * 会把 app.log 尾部（最长 ~2000 字符堆栈）一并上报。单行省略等于把根因藏进
 * tooltip——用户必须 hover 才能看到，且无法复制去排查。这里改为：默认折叠前
 * ~180 字符，可展开多行，旁附复制按钮（clipboard 不可用时静默）。
 */
export function DeployStatusMessage({ text }: { text: string }) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const COLLAPSED_LEN = 180;
  const long = text.length > COLLAPSED_LEN;
  const shown = long && !expanded ? `${text.slice(0, COLLAPSED_LEN)}...` : text;
  const onCopy = async () => {
    // D-P1-2：copyText 返回是否**真正**复制成功（非安全上下文降级 execCommand），
    // 成功才报成功，失败明确报错——不再静默吞掉 clipboard 拒绝。
    const ok = await copyText(text);
    if (ok) message.success(t('appDeploy.statusMessage.copied'));
    else message.error(t('common.copyFailed'));
  };
  return (
    <div style={{ minWidth: 0 }}>
      <Text
        type="secondary"
        style={{ fontSize: 11, display: 'block', whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}
      >
        {shown}
      </Text>
      <Space size={2} style={{ marginTop: 2 }}>
        {long && (
          <Button
            type="link"
            size="small"
            style={{ fontSize: 11, padding: 0, height: 'auto' }}
            onClick={() => setExpanded((v) => !v)}
          >
            {expanded ? t('appDeploy.statusMessage.collapse') : t('appDeploy.statusMessage.expand')}
          </Button>
        )}
        <Button
          type="text"
          size="small"
          icon={<CopyOutlined />}
          style={{ fontSize: 11, padding: 0 }}
          onClick={() => void onCopy()}
        >
          {t('appDeploy.statusMessage.copy')}
        </Button>
      </Space>
    </div>
  );
}


/** 无 Router 上下文的既有单测里降级为普通 <a>，真页面内始终渲染 react-router <Link>。 */
export function DeploymentDiagnosisLink({ to, children }: { to: string; children: ReactNode }) {
  const inRouter = useInRouterContext();
  return inRouter
    ? <Link to={to} style={{ fontSize: 11 }}>{children}</Link>
    : <a href={to} style={{ fontSize: 11 }}>{children}</a>;
}

/**
 * 失败行诊断出口：可操作提示 + 按角色/路由门槛放行的直达链接。
 * 不改 DeployStatusMessage 的展开/复制行为，也不把链接藏进 ellipsis tooltip。
 */
export function DeploymentFailureDiagnosis({ row, isAdmin }: { row: AppDeployment; isAdmin: boolean }) {
  const { t } = useTranslation();
  const hint = deploymentFailureHint(row.statusMessage);
  // /executors/:id 与 /executors 在 route-registry 中 adminOnly=false（用户可深链），
  // 但列表兜底入口仅给 ADMIN；/executor-network-policies 是 ADMIN-only，绝不向 USER 渲染。
  const hasDetailLink = Boolean(row.executorId) && !isAdminOnlyRoute('/executors/:id');
  const hasListLink = !hasDetailLink && isAdmin && !isAdminOnlyRoute('/executors');
  const hasEgressLink = hint.kind === 'egress' && isAdmin;
  return (
    <div data-testid={`app-deploy-failure-diagnosis-${row.id}`} style={{ marginTop: 4 }}>
      <Text
        type="secondary"
        style={{ fontSize: 11, display: 'block', whiteSpace: 'normal', wordBreak: 'break-word' }}
      >
        {FAILURE_HINT_T(t)[hint.kind]}
      </Text>
      {(hasDetailLink || hasListLink || hasEgressLink) && (
        <Space size={8} wrap style={{ marginTop: 2 }}>
          {hasDetailLink && (
            <DeploymentDiagnosisLink to={`/executors/${row.executorId}`}>
              {t('appDeploy.failureHint.link.viewExecutor')}
            </DeploymentDiagnosisLink>
          )}
          {hasListLink && (
            <DeploymentDiagnosisLink to="/executors">
              {t('appDeploy.failureHint.link.checkExecutors')}
            </DeploymentDiagnosisLink>
          )}
          {hasEgressLink && (
            <DeploymentDiagnosisLink to="/executor-network-policies">
              {t('appDeploy.failureHint.link.egressPolicy')}
            </DeploymentDiagnosisLink>
          )}
        </Space>
      )}
    </div>
  );
}

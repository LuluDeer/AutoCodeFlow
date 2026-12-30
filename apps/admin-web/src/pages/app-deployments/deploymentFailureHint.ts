/** 部署失败诊断归类（保守口径：宁可 generic 也不误判用户排查方向）。 */
export type DeploymentFailureKind = 'ssrf' | 'capacity' | 'offline' | 'timeout' | 'egress' | 'generic';

export interface DeploymentFailureHint {
  kind: DeploymentFailureKind;
  i18nKey: string;
}

/**
 * 从后端 statusMessage 识别常见失败原因；大小写与中英文文案均兼容。
 *
 * 匹配模式只取后端稳定错误码 / 固定文案片段（见 admin-api 错误码表与
 * executor-node 出网探测），不凭泛化的 "failed"/"error" 猜测；未知或空文案
 * 一律回退 generic，避免把真实原因误导到无关的诊断入口。
 */
export function deploymentFailureHint(statusMessage?: string | null): DeploymentFailureHint {
  const msg = (statusMessage ?? '').toLowerCase();
  const kind: DeploymentFailureKind = !msg.trim()
    ? 'generic'
    : /ssrf_host_denied|ssrf_resolved_to_blocked_address|在拒绝名单内|on the deny list|私有\/回环\/链路本地|private\/loopback\/link-local|executor_allow_private_network/.test(msg)
      ? 'ssrf'
      : /不在(执行器)?出网白名单|拒绝探测受限网络地址|拒绝探测云元数据地址|not in.*(egress|outbound).*allowlist/.test(msg)
        ? 'egress'
        : /no_executor_capacity_available|所有在线执行器都已达到最大并发容量|maximum concurrent capacity/.test(msg)
          ? 'capacity'
          : /stale_timeout|部署超时（无心跳）|部署超时\(无心跳\)|部署卡在 pending|deployment stuck in pending|deployment timed out|无心跳|no heartbeat/.test(msg)
            ? 'timeout'
            : /no_available_executor_for_selection|没有可用的在线执行器|no online executor is available|推送部署命令到执行器均失败|\[stop not delivered\]|执行器离线/.test(msg)
              ? 'offline'
              : 'generic';
  return { kind, i18nKey: `appDeploy.failureHint.${kind}` };
}

/** 静态键表：按 deploymentFailureHint().kind 取提示文案，保持 i18n 缺键守卫可静态校验。 */
export const FAILURE_HINT_T = (t: (k: string) => string): Record<DeploymentFailureKind, string> => ({
  ssrf: t('appDeploy.failureHint.ssrf'),
  capacity: t('appDeploy.failureHint.capacity'),
  offline: t('appDeploy.failureHint.offline'),
  timeout: t('appDeploy.failureHint.timeout'),
  egress: t('appDeploy.failureHint.egress'),
  generic: t('appDeploy.failureHint.generic'),
});

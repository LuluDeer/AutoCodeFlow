import type { TFunction } from 'i18next';
import { applicationsApi } from '../../api/applications';
import type { AppDeployment } from '../../api/applications';
import { shortExecutorRowId } from '../../utils/executorRowId';
import { message } from '../../utils/toast';
import { showApiError } from '../../utils/error';

export interface RolloutCoverage {
  running: number;
  scheduled: number;
  stopped: number;
  inFlight: number;
}

/** 按部署行状态分组如实计数（外提自 AppDeploymentPage，行为不变）。 */
export function computeRolloutCoverage(deployments: AppDeployment[]): RolloutCoverage {
  const running = deployments.filter((d) => d.status === 'running');
  return {
    running: running.filter((d) => d.runMode !== 'scheduled').length,
    scheduled: running.filter((d) => d.runMode === 'scheduled').length,
    stopped: deployments.filter((d) => d.status === 'stopped').length,
    inFlight: deployments.filter((d) =>
      d.status === 'pending' || d.status === 'deploying' || d.status === 'upgrading',
    ).length,
  };
}

export interface RunUpgradeAllDeps {
  t: TFunction;
  applicationId: string;
  coverageStats: RolloutCoverage;
  rolloutIncludeStopped: boolean;
  setUpgradingAll: (v: boolean) => void;
  scheduleDelayedRefresh: (ms: number) => void;
  setRolloutModalOpen: (v: boolean) => void;
}

/** 升级所有（含灰度/包含已停止/跳过明细）——外提自 AppDeploymentPage，行为不变。 */
export async function runUpgradeAll(
  deps: RunUpgradeAllDeps,
  strategy: 'full' | 'canary',
): Promise<void> {
  const { t, applicationId, coverageStats, rolloutIncludeStopped, setUpgradingAll, scheduleDelayedRefresh, setRolloutModalOpen } = deps;

  const upgrade = async (strategy: 'full' | 'canary') => {
    // 前置判断按分组覆盖面：运行 + 仅部署为默认覆盖；stopped 仅在 full 策略
    // 且勾选后纳入（canary 不扩——健康探测需要活进程）。
    const includeStopped = strategy === 'full' && rolloutIncludeStopped;
    const covered =
      coverageStats.running +
      coverageStats.scheduled +
      (includeStopped ? coverageStats.stopped : 0);
    if (covered === 0) {
      // 旧实现只看 runningCount===0：stopped-only / 全在途场景下这句提示撒谎。
      // 改为如实摆出各组计数并指引用户（勾选包含已停止 / 等在途完成）。
      message.warning(
        t('appDeploy.msg.nothingToUpgrade', {
          stopped: coverageStats.stopped,
          inFlight: coverageStats.inFlight,
        }),
        8,
      );
      return;
    }
    setUpgradingAll(true);
    try {
      // P1-9：后端 upgrade-all 早已支持 body.rollout，前端此前从不传——灰度发布无入口。
      const result = await applicationsApi.upgradeAll(
        applicationId,
        strategy === 'canary' ? { strategy: 'canary', percentage: 20 } : undefined,
        includeStopped || undefined,
      );
      // A-8：灰度被互斥拒绝（同应用已有在途批次等）时后端返回 200 + ok:false +
      // rollout.blockedReason——旧实现不看 ok 恒报 success，用户以为灰度已启动。
      // 按 ok 分支如实提示，blockedReason 拼进文案（后端原因带行数/持有者信息）。
      if (result.ok === false) {
        message.warning(
          t('appDeploy.msg.upgradeAllBlocked', { reason: result.rollout?.blockedReason ?? '' }),
          8,
        );
      } else {
        message.success(t('appDeploy.msg.upgradeAllDone', { succeeded: result.succeeded, total: result.total }));
        // R2 §4.4：skipped 非空（在途行被服务端跳过）时如实列明细——不能让
        // success 文案掩盖「这几台没被升级」。
        const skipped = result.skipped ?? [];
        if (skipped.length > 0) {
          // 字面量 t() 分支（skipReasonText 同款风格）——不落动态键基线。
          const detail = skipped
            .map((s) =>
              s.reason === 'awaiting_approval'
                ? `${shortExecutorRowId(s.deploymentId)} ${t('appDeploy.skipReason.awaitingApproval')}`
                : `${shortExecutorRowId(s.deploymentId)} ${t('appDeploy.skipReason.inFlight', { status: s.status })}`,
            )
            .join(t('common.listSep.semicolon'));
          message.warning(
            t('appDeploy.msg.upgradeAllSkipped', { count: skipped.length, detail }),
            8,
          );
        } else if (!includeStopped && (result.coverage?.stopped ?? 0) > 0) {
          // 未勾选包含已停止且确实存在 stopped 设备——明示它们不在本次覆盖内。
          message.info(
            t('appDeploy.msg.upgradeAllStoppedHint', { count: result.coverage?.stopped ?? 0 }),
          );
        }
      }
      scheduleDelayedRefresh(2000);
      setRolloutModalOpen(false);
    } catch (err: unknown) {
      showApiError(err, t('appDeploy.msg.upgradeAllFail'));
    } finally {
      setUpgradingAll(false);
    }
  };

  await upgrade(strategy);
}

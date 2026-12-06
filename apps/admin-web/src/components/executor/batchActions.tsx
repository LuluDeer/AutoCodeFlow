/**
 * B-13：批量操作 confirm 流程的公共实现——从 BatchActionBar 抽出。
 *
 * 消费方两处，语义必须逐字节一致：
 *  - 批量操作条（BatchActionBar）：勾选多台后经操作条按钮触发；
 *  - 卡片视图快捷按钮（ExecutorCardGrid 的 onReloadConfig/onRotateToken）：
 *    此前仅 setSelectedRowKeys([ex.id]) 弹批量条（要多跳一步再点一次），
 *    现直接以单台集合走同一 confirm 流程，保持「单按钮直达」语义。
 *
 * 抽取原则：confirm 弹窗内容、pushable 过滤（ARCH-33 pull 判据）、runBatch
 * 执行、逐台/汇总反馈全部收敛在此；调用方仅注入 loading 开关（onStart/
 * onSettle）、rotate 结果弹窗回调（onTokenSummary）与完成回调（onDone）。
 */
import { Alert, Tag, Typography } from 'antd';
import { Modal as confirmModal } from '../../utils/modal';
import { message } from '../../utils/toast';
import type { Executor } from '../../api/executors';
import { executorsApi } from '../../api/executors';
import { getErrMsg, showApiError } from '../../utils/error';
// Round14-C：失败可操作性判据（与 api/client.ts 的瞬时可重试集同口径）。
import { withFailureAction } from '../../utils/failure-action';
// ARCH-33（ADR-016）：pull 控制面可用性判据（UI-18 判据的修订版）
import { isControlPlaneUnavailable } from '../../utils/control-plane';
import '../../i18n';

const { Text } = Typography;

type TFunc = import('i18next').TFunction;


export interface BatchOutcome {
  executor: Executor;
  ok: boolean;
  /** rotate 成功时的明文 token（Modal 一次性展示） */
  token?: string;
  /** pull v2 热更返回 {queued:true}：命令只是入队，不等于「已推送/已应用」 */
  queued?: boolean;
  error?: string;
}

export interface BatchSummary {
  total: number;
  succeeded: number;
  failed: number;
  /** 成功台里属于「入队」的台数（与单台详情页 res.queued 同口径） */
  queued: number;
  outcomes: BatchOutcome[];
}

/**
 * 并行执行单台操作并收集逐台结果（allSettled：单台失败不中断其余）。
 *
 * `fallbackFor`（Round14-C，可选）：把「这一台的兜底文案」从**静态串**升级为
 * **按失败形态求值**的函数。为什么需要它：`fallbackMsg` 只在 getErrMsg 取不到
 * 后端文案时生效，而那种情形恰恰是「用户只看到裸『操作失败』」——他既不知道
 * 是网络抖动（可以再点一次）还是权限/状态问题（再点多少次都一样）。传了它，
 * 兜底就能带上「可重试 / 需先处理根因」的下一步。
 *
 * 保持向后兼容：不传 ⇒ 行为与之前逐位一致（既有 6 个调用点与全部用例不动）。
 */
export async function runBatch(
  executors: Executor[],
  action: (ex: Executor) => Promise<{ token?: string; queued?: boolean } | null | undefined>,
  fallbackMsg?: string,
  fallbackFor?: (err: unknown) => string,
): Promise<BatchSummary> {
  const settled = await Promise.allSettled(
    executors.map(async (ex) => {
      const res = await action(ex);
      return { executor: ex, ok: true, token: res?.token, queued: res?.queued === true } as BatchOutcome;
    }),
  );
  const outcomes: BatchOutcome[] = settled.map((r, i) =>
    r.status === 'fulfilled'
      ? r.value
      : {
          executor: executors[i],
          ok: false,
          error: getErrMsg(r.reason, fallbackFor ? fallbackFor(r.reason) : fallbackMsg),
        },
  );
  return {
    total: executors.length,
    succeeded: outcomes.filter((o) => o.ok).length,
    failed: outcomes.filter((o) => !o.ok).length,
    queued: outcomes.filter((o) => o.ok && o.queued).length,
    outcomes,
  };
}

/** 汇总反馈：全成功/全失败/部分失败（部分失败逐台 error，成功台不重复打扰） */
export function reportBatchSummary(summary: BatchSummary, okText: string, t: TFunc): void {
  if (summary.failed === 0) {
    message.success(t('batchAction.finish.success', { action: okText, ok: summary.succeeded, total: summary.total }));
  } else if (summary.succeeded === 0) {
    message.error(t('batchAction.finish.fail', { action: okText, error: summary.outcomes.find((o) => !o.ok)?.error ?? t('batchAction.allFail') }));
  } else {
    message.warning(t('batchAction.finish.partial', { action: okText, ok: summary.succeeded, fail: summary.failed }));
    summary.outcomes.filter((o) => !o.ok).forEach((o) => {
      message.error(t('batchAction.partFailItem', { name: o.executor.appName, error: o.error }));
    });
  }
}

/**
 * 批量热更专用汇总：pull v2 的 `{queued:true}` 是「入队」而非「已推送」。
 * 单机详情页按 res.queued 分支，这里对同一字段做等价拆分；失败台仍逐台报错。
 */
export function reportReloadSummary(summary: BatchSummary, t: TFunc): void {
  const actionText = t('batchAction.batchReload');
  const pushed = summary.succeeded - summary.queued;
  if (summary.queued > 0) {
    // 入队台数 = queued:true 的台数，绝不并进「已推送/已应用」。
    message.success(t('execList.batchReloadQueued', {
      queued: summary.queued, pushed, total: summary.total,
    }));
  }
  if (summary.failed === 0) {
    if (summary.queued === 0) {
      message.success(t('batchAction.finish.success', { action: actionText, ok: pushed, total: summary.total }));
    }
    return;
  }
  if (summary.succeeded === 0) {
    message.error(t('batchAction.finish.fail', {
      action: actionText, error: summary.outcomes.find((o) => !o.ok)?.error ?? t('batchAction.allFail'),
    }));
    return;
  }
  message.warning(t('batchAction.finish.partial', { action: actionText, ok: pushed, fail: summary.failed }));
  summary.outcomes.filter((o) => !o.ok).forEach((o) => {
    message.error(t('batchAction.partFailItem', { name: o.executor.appName, error: o.error }));
  });
}

export interface BatchConfirmParams {
  /** 本轮操作的目标集合（reload 调用方传在线台；rotate 传全部选中台） */
  executors: Executor[];
  t: TFunc;
  /** 确认后、请求前（批量条置 loading） */
  onStart?: () => void;
  /** 本轮结束（成功/失败都调）——批量条解除 loading */
  onSettle?: () => void;
  /** rotate 有成功台时回调（summary 含明文 token，结果弹窗一次性展示） */
  onTokenSummary?: (summary: BatchSummary) => void;
  /**
   * 汇总反馈完成后回调（批量条据此收口选中集）。
   *
   * 入参为**本轮失败台的 id**，与任务批量 reportBatch 的 failedIds 同口径：
   *  - 全失败/部分失败 ⇒ 调用方把选中集收敛为这些 id，用户可直接重试失败台，
   *    不会把已生效的成功台再跑一遍（rotate 尤其重要：重复轮换会作废旧 token）；
   *  - 全成功 ⇒ 传 []，调用方清空选择（与旧行为一致）。
   * 可选参数：旧调用方 `() => void` 无需改动，Web 批量条透传亦兼容。
   */
  onDone?: (failedIds?: string[]) => void;
}

/** 本轮失败台 id（runBatch 的 outcomes 逐台保留 executor，失败项不漏） */
function failedExecutorIds(summary: BatchSummary): string[] {
  return summary.outcomes.filter((o) => !o.ok).map((o) => o.executor.id);
}

/**
 * 批量/单台配置热更新 confirm——空配置体推送（执行器按服务端默认配置
 * reload），在线台才可执行；pull 且协议 <2 的执行器剔除（静默忽略 commands
 * 字段比失败更危险，见 ARCH-33 注释）。
 */
export function confirmBatchReloadConfig(params: BatchConfirmParams): void {
  const { executors, t, onStart, onSettle, onDone } = params;
  if (executors.length === 0) {
    message.warning(t('batchAction.noneOnline'));
    return;
  }
  // UI-18 → ARCH-33（ADR-016）修订：判据是「pull **且** 协议 < 2」——
  // v2 之前的 pull 执行器会静默忽略 commands 字段，必须剔除。
  const pushable = executors.filter((ex) => !isControlPlaneUnavailable(ex));
  const skippedPull = executors.length - pushable.length;
  if (pushable.length === 0) {
    message.warning(t('batchAction.reloadPullOnly'));
    return;
  }
  confirmModal.confirm({
    title: t('batchAction.reloadConfirmTitle', { count: pushable.length }),
    content: skippedPull > 0
      ? `${t('batchAction.reloadConfirmContent')} ${t('batchAction.reloadSkipPull', { count: skippedPull })}`
      : t('batchAction.reloadConfirmContent'),
    okText: t('batchAction.confirmPush'),
    cancelText: t('batchAction.cancel'),
    onOk: async () => {
      onStart?.();
      try {
        const summary = await runBatch(
          pushable,
          (ex) => executorsApi.reloadConfig(ex.id, {}),
          t('batchAction.operateFail'),
        );
        // pull v2 的 queued:true 不再被 fulfilled 一律报成功（与单机同口径）。
        reportReloadSummary(summary, t);
        onDone?.(failedExecutorIds(summary));
      } catch (err) {
        showApiError(err, t('batchAction.reloadFail'));
      } finally {
        onSettle?.();
      }
    },
  });
}

/**
 * 批量 Token 轮换 confirm——高危二次确认，列出受影响执行器并明示
 * 「执行器将短暂重新注册」；确认后并行执行，成功台的明文 token 经
 * onTokenSummary 一次性展示（结果弹窗由调用方持有）。
 */
export function confirmBatchRotateToken(params: BatchConfirmParams): void {
  const { executors, t, onStart, onSettle, onTokenSummary, onDone } = params;
  if (executors.length === 0) return;
  confirmModal.confirm({
    title: t('batchAction.rotateConfirmTitle', { count: executors.length }),
    width: 560,
    content: (
      <div>
        <Alert
          type="warning"
          showIcon
          title={t('batchAction.highrisk.title')}
          description={t('batchAction.highrisk.desc')}
          style={{ marginBottom: 12 }}
        />
        <div style={{ maxHeight: 200, overflowY: 'auto' }}>
          {executors.map((ex) => (
            <div key={ex.id} style={{ padding: '2px 0' }}>
              <Text strong>{ex.appName}</Text>{' '}
              <Text type="secondary" style={{ fontSize: 12 }}>{ex.address}</Text>{' '}
              {ex.status !== 'online' && <Tag color="orange">{t('batchAction.offline')}</Tag>}
            </div>
          ))}
        </div>
      </div>
    ),
    okText: t('batchAction.confirmRotate'),
    okButtonProps: { danger: true },
    cancelText: t('batchAction.cancel'),
    onOk: async () => {
      onStart?.();
      try {
        const summary = await runBatch(
          executors,
          (ex) => executorsApi.rotateToken(ex.id),
          t('batchAction.operateFail'),
          // Round14-C：兜底按失败形态给下一步（与 execPkg 推送共用同一判据）。
          (err) => withFailureAction(err, t('batchAction.operateFail')),
        );
        if (summary.succeeded > 0) {
          // 新 token 一次性展示（关闭后不再显示——与单台轮换同语义）
          onTokenSummary?.(summary);
        }
        reportBatchSummary(summary, t('batchAction.batchRotate'), t);
        onDone?.(failedExecutorIds(summary));
      } catch (err) {
        // Round14-C：此前是裸「批量 Token 轮换失败」。这条路只在汇总/回调自身
        // 抛错时可达（runBatch 用 allSettled，逐台失败不进异常），但兜底文案
        // 同样要给下一步——否则用户面对的就是一句没有动作的「失败」。
        showApiError(err, withFailureAction(err, t('batchAction.rotateFail')));
      } finally {
        onSettle?.();
      }
    },
  });
}

/**
 * 批量删除执行器记录（2026-10-23 新增）。
 *
 * 为什么需要：离线执行器只增不减——`DELETE /executors/:id` 早就有，但入口只
 * 在**详情页**（一次一台）。实测 demo 库积了 21 台历史残留，清理要么点 21 次，
 * 要么直接改库。这里补上多选批量清理。
 *
 * 三条安全约束（与单台删除同口径，不因批量而放松）：
 *  1. **只允许删离线台**：在线台的记录被删后仍在跑任务、会以同一 address 重新
 *     注册成新行，删除只是把「谁在跑」的历史抹掉。调用方传 offline 集合，
 *     本函数再过滤一次（防御，不信任调用点）。
 *  2. 二次确认里**逐台列出**，并把「删除后需重新注册」写进正文。
 *  3. 逐台结果汇总（runBatch allSettled）——部分失败不掩盖成功台。
 */
export function confirmBatchRemoveExecutors(params: BatchConfirmParams): void {
  const { executors, t, onStart, onSettle, onDone } = params;
  const offline = executors.filter((ex) => ex.status !== 'online');
  if (offline.length === 0) {
    message.warning(t('batchAction.removeNoneOffline'));
    return;
  }
  const skippedOnline = executors.length - offline.length;
  confirmModal.confirm({
    title: t('batchAction.removeConfirmTitle', { count: offline.length }),
    width: 560,
    content: (
      <div>
        <Alert
          type="warning"
          showIcon
          title={t('batchAction.removeHighrisk.title')}
          description={
            skippedOnline > 0
              ? `${t('batchAction.removeHighrisk.desc')} ${t('batchAction.removeSkipOnline', { count: skippedOnline })}`
              : t('batchAction.removeHighrisk.desc')
          }
          style={{ marginBottom: 12 }}
        />
        <div style={{ maxHeight: 200, overflowY: 'auto' }}>
          {offline.map((ex) => (
            <div key={ex.id} style={{ padding: '2px 0' }}>
              <Text strong>{ex.appName}</Text>{' '}
              <Text type="secondary" style={{ fontSize: 12 }}>{ex.address}</Text>
            </div>
          ))}
        </div>
      </div>
    ),
    okText: t('batchAction.confirmRemove'),
    okButtonProps: { danger: true },
    cancelText: t('batchAction.cancel'),
    onOk: async () => {
      onStart?.();
      try {
        const summary = await runBatch(
          offline,
          async (ex) => {
            await executorsApi.remove(ex.id);
            return {};
          },
          t('batchAction.operateFail'),
        );
        reportBatchSummary(summary, t('batchAction.batchRemoveOk'), t);
        onDone?.(failedExecutorIds(summary));
      } catch (err) {
        showApiError(err, t('batchAction.removeFail'));
      } finally {
        onSettle?.();
      }
    },
  });
}

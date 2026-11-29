/**
 * ExecutionFailureReason 枚举 → i18n 展示标签的**读面唯一事实源**。
 *
 * 历史上三处各写一份映射：
 *  - ExecutionDetailPage 的 FAILURE_REASON_MAP（含 color/hint，最富）；
 *  - DashboardPage「最近失败」Tag（原先直接渲染裸枚举并截断 12 字符，
 *    `interpreter_unavailable` 显示成 `interpreter_…`）；
 *  - ExecutionCompare 对比表（原先走通用格式化器，同样露裸枚举）。
 *
 * Dashboard / Compare 只需要纯文本标签，统一收敛到本文件；扩枚举时改这一处
 * 即可（ExecutionDetailPage 的富映射仍独立，因为它还承载颜色与处置提示）。
 *
 * 未知值回退**原始 token**（不显示"未知原因"）：宁可露出 `some_new_reason`
 * 让排障者能搜到，也不要把可诊断信息抹掉——与 ExecutionDetailPage 同策。
 * 仅在 Tag 很窄的调用方需要截断时，对回退 token 做长度截断（已知分类永远
 * 走完整标签，不再出现 `interpreter_…` 这种两个失败无法区分的情况）。
 */

/** admin-api 的 ExecutionFailureReason 全集（task-execution.entity.ts）。
 *  `stale_recovered` 是 admin 内部值（执行器不上报），但执行记录里会出现，
 *  读面必须能展示；`unknown` 是兜底分类。 */
export const FAILURE_REASON_T_KEYS: Record<string, string> = {
  package_fetch_failed: 'execDetail.failure.packageFetchFailed',
  git_fetch_failed: 'execDetail.failure.gitFetchFailed',
  dependency_install_failed: 'execDetail.failure.dependencyInstallFailed',
  runtime_missing: 'execDetail.failure.runtimeMissing',
  // EXP-01（本轮体验审查）：沙箱配置不可用（bwrap 缺失 / 用户命名空间被禁）。
  // 与 runtime_missing 同属「环境/配置」族，但处置动作不同（装 bubblewrap
  // 或取消 TASK_SANDBOX），故独立标签而非并入前者。
  sandbox_unavailable: 'execDetail.failure.sandboxUnavailable',
  interpreter_unavailable: 'execDetail.failure.interpreterUnavailable',
  script_error: 'execDetail.failure.scriptError',
  timeout: 'execDetail.failure.timeout',
  executor_offline: 'execDetail.failure.executorOffline',
  executor_restart: 'execDetail.failure.executorRestart',
  stale_recovered: 'execDetail.failure.staleRecovered',
  killed: 'execDetail.failure.killed',
  unknown: 'execDetail.failure.unknown',
  // P0-4 / P0-8（UX-AUDIT-2026-09-21）：两条 admin 内部失败原因此前落 UNKNOWN，
  // 用户只能看到「未知原因：去查看执行日志定位根因」。而两者都是 100% 已知、
  // 且处置方向完全不同的场景——补标签是让它们可行动的前提。
  application_missing: 'execDetail.failure.applicationMissing',
  never_dispatched: 'execDetail.failure.neverDispatched',
};

/** 未知 token 的截断宽度（与历史 Dashboard Tag 宽度一致；仅作用于回退分支）。 */
export const UNKNOWN_REASON_TRUNCATE = 12;

/** 单条失败分类的展示文本：有标签用标签，未知值回退（过长则截断）原始 token。
 *  空值（null/undefined/''）交由调用方按自己的占位规则处理（通常显示 '-'）。 */
export function failureReasonLabel(
  reason: string | null | undefined,
  t: (key: string) => string,
): string {
  if (reason === null || reason === undefined || reason === '') return '';
  const key = FAILURE_REASON_T_KEYS[reason];
  if (key) return t(key);
  return reason.length > UNKNOWN_REASON_TRUNCATE
    ? `${reason.slice(0, UNKNOWN_REASON_TRUNCATE)}…`
    : reason;
}

/** 失败诊断 Tag 的语义色（与分类标签共用同一份键集；未知值走 default）。 */
export const FAILURE_REASON_COLORS: Record<string, string> = {
  package_fetch_failed: 'volcano',
  git_fetch_failed: 'volcano',
  dependency_install_failed: 'orange',
  runtime_missing: 'orange',
  sandbox_unavailable: 'orange',
  interpreter_unavailable: 'orange',
  script_error: 'red',
  timeout: 'orange',
  executor_offline: 'red',
  executor_restart: 'red',
  stale_recovered: 'orange',
  killed: 'volcano',
  cancelled: 'default',
  unknown: 'default',
  application_missing: 'volcano',
  never_dispatched: 'orange',
};

/** 获取分类颜色；新枚举未同步时保留 default，界面仍可诊断。 */
export function failureReasonColor(reason: string | null | undefined): string {
  return reason ? FAILURE_REASON_COLORS[reason] ?? 'default' : 'default';
}

/**
 * 人类可读原因文案键（diagfail.* 新 locale 片）。
 * 与标签键分开：标签回答「哪一类」，这里回答「发生了什么」。
 * `cancelled` 是 status 哨兵（后端无 failureReason），故一并登记。
 */
export const FAILURE_REASON_DIAGNOSIS_T_KEYS: Record<string, string> = {
  package_fetch_failed: 'diagfail.reason.packageFetchFailed',
  git_fetch_failed: 'diagfail.reason.gitFetchFailed',
  dependency_install_failed: 'diagfail.reason.dependencyInstallFailed',
  runtime_missing: 'diagfail.reason.runtimeMissing',
  sandbox_unavailable: 'diagfail.reason.sandboxUnavailable',
  interpreter_unavailable: 'diagfail.reason.interpreterUnavailable',
  script_error: 'diagfail.reason.scriptError',
  timeout: 'diagfail.reason.timeout',
  executor_offline: 'diagfail.reason.executorOffline',
  executor_restart: 'diagfail.reason.executorRestart',
  stale_recovered: 'diagfail.reason.staleRecovered',
  killed: 'diagfail.reason.killed',
  cancelled: 'diagfail.reason.cancelled',
  unknown: 'diagfail.reason.unknown',
  application_missing: 'diagfail.reason.applicationMissing',
  never_dispatched: 'diagfail.reason.neverDispatched',
};

/** 人类可读原因；未登记 token 统一走 unknown 说明，原始码由调用方单独保留。 */
export function failureReasonExplanation(
  reason: string | null | undefined,
  t: (key: string) => string,
): string {
  const key = reason
    ? FAILURE_REASON_DIAGNOSIS_T_KEYS[reason] ?? FAILURE_REASON_DIAGNOSIS_T_KEYS.unknown
    : FAILURE_REASON_DIAGNOSIS_T_KEYS.unknown;
  return t(key);
}

export interface FailureDiagnosisCopyInput {
  errorCode: string;
  categoryLabel: string;
  reasonText: string;
  actionText: string;
  taskId: string;
  execId: string;
  timeText: string;
  aiAnalysis?: string | null;
}

/** 一键复制的纯文本载荷：错误码、原因、任务 id、时间四项恒定出现。 */
export function buildFailureDiagnosisText(
  input: FailureDiagnosisCopyInput,
  t: (key: string) => string,
): string {
  const lines = [
    `${t('diagfail.errorCodeLabel')}: ${input.errorCode}`,
    `${t('diagfail.categoryLabel')}: ${input.categoryLabel}`,
    `${t('diagfail.reasonLabel')}: ${input.reasonText}`,
    `${t('diagfail.actionLabel')}: ${input.actionText}`,
    `${t('diagfail.taskIdLabel')}: ${input.taskId}`,
    `${t('diagfail.executionIdLabel')}: ${input.execId}`,
    `${t('diagfail.timeLabel')}: ${input.timeText}`,
  ];
  if (input.aiAnalysis && input.aiAnalysis.trim() !== '') {
    lines.push(`${t('diagfail.aiTitle')}: ${input.aiAnalysis.trim()}`);
  }
  return lines.join('\n');
}

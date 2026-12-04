/**
 * 执行详情页的**失败诊断口径计算** —— 从 `ExecutionDetailPage` 外提。
 *
 * 为什么单独成文件：`ExecutionDetailPage` 在 `scripts/source-size-baseline.json`
 * 里是**逐文件棘轮**，本轮实测非注释行 701 越线（上限 677）。页首诊断卡外提后
 * 行数降了，但**分支数没少**（几乎全在这段「错误码/分类/原因/建议动作」的推导里）
 * ⇒ 密度 = 分支数 / 非注释行 **被动上升**（这一类"分母变小反而涨"的伪影，
 * 本仓基线文件头已有先例说明）。正确解法是把**分子**也搬走：这段是纯计算
 * （入参只有执行记录、翻译函数与状态标签，无 hook、无请求、无 setState），
 * 外提后页面密度回落，而本文件自成一个可单测的口径模块。
 *
 * 口径逐字保留（含 `unknown` 兜底、`cancelled` 特判、裸 token 时把原码拼进
 * 文案的规则），页面只把返回值摊到 JSX 上。
 */
import type { TFunction } from 'i18next';
import {
  failureReasonExplanation,
  failureReasonLabel,
  FAILURE_REASON_T_KEYS,
} from '../../utils/failure-reason-label';
import { failureRunbookAction, FAILURE_CARD_STATUSES } from '../failure-runbook';
import { formatDateTime } from '../../utils/timeFormat';

/** 执行详情页从 `/executions/:taskId/:execId` 拿到的记录形状（只取诊断用到的字段）。 */
export interface DiagnosisSource {
  status?: string | null;
  synthetic?: boolean | null;
  failureReason?: string | null;
  endTime?: string | null;
  startTime?: string | null;
  createdAt?: string | null;
}

export interface DiagnosisView {
  showDiagnosis: boolean;
  errorCode: string;
  categoryLabel: string;
  reasonText: string;
  actionText: string;
  timeText: string;
  canAnalyze: boolean;
}

/**
 * FAILDIAG-01: 终态失败类统一给「是什么 / 为什么 / 下一步」。
 * failureReason 为裸 token 时保留完整码，标签仍走既有截断策略，避免吞掉可搜索信息。
 */
export function resolveDiagnosis(
  data: DiagnosisSource | null | undefined,
  t: TFunction,
  statusLabel: string,
): DiagnosisView {
  const showDiagnosis = FAILURE_CARD_STATUSES.includes(data?.status as string);
  const errorCode = data?.failureReason?.trim()
    || (data?.status === 'cancelled' ? 'cancelled' : 'unknown');
  const categoryLabel = data?.failureReason
    ? failureReasonLabel(data.failureReason, t)
    : statusLabel;
  const reasonText = FAILURE_REASON_T_KEYS[errorCode] || errorCode === 'cancelled'
    ? failureReasonExplanation(errorCode, t)
    : `${failureReasonExplanation(errorCode, t)}（${errorCode}）`;
  const actionText = failureRunbookAction(
    data?.failureReason,
    t,
    data?.status,
    data?.synthetic,
  ).action;
  const timeText = formatDateTime(data?.endTime ?? data?.startTime ?? data?.createdAt);
  const canAnalyze = ['failed', 'timeout'].includes(data?.status as string);
  return { showDiagnosis, errorCode, categoryLabel, reasonText, actionText, timeText, canAnalyze };
}

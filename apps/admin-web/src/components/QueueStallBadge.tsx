/**
 * R205 · 「**队列可能停摆**」页头徽标 —— 「异常接管台」的第四个徽标。
 *
 * ## 与另三个徽标的分工（**四个口径互不重叠**）
 *
 * | 徽标 | 观测对象 | 现象 |
 * |---|---|---|
 * | 待接管（R198） | 会话状态 | `waiting_input` 正常等人 |
 * | 卡住（R199） | 会话的**最近 step** | `running` 但久无进展 |
 * | 积压（R203） | 会话 ↔ job 的**存在性** | `pending` 但队列里没有 job |
 * | **队列停摆（本轮）** | **队列的 worker 注册面** | **有活排队，但结构上没人能消费** |
 *
 * 判据：`docs/observability/agent-queue-stall-criterion.md`。
 *
 * ## 为什么文案必须说「**可能**停摆」
 *
 * 判据的 `workers === 0` 读的是 BullMQ 的 worker 注册表。若某 worker 的**事件循环被阻塞**
 * （同步重活、GC 停顿），它的心跳可能过期 ⇒ 注册表读出来是空的 ⇒ **误报**。
 * ⇒ 文案说「**可能**」；**只告警不处置**（自动 `resume`/重新入队都可能在「其实只是心跳过期」
 * 时**造成真实损害** —— 重复执行）。处置是人的事：**查 admin-api 进程 / Worker 是否还活着**。
 *
 * ## 三条约束（与 R198/R199/R203 同款）
 *
 * ① **读失败不得渲染成「队列正常」**；
 * ② **`degraded`（判定不完整）也不得渲染成「正常」** —— 它是「**没读到**」的一种；
 * ③ **只有「真的读到且不���摆」才允许不显示**。
 */
import { useCallback, useEffect, useState } from "react";
import { Tooltip } from "antd";
import { useTranslation } from "react-i18next";
import { agentApi } from "../api/agent";

export interface QueueStallBadgeProps {
  /** 点徽标时的回调（页面可据此给出处置指引）。 */
  onJump?: () => void;
  /** 主列表刷新信号（+1 ⇒ 徽标跟着刷）。 */
  refreshToken?: number;
}

interface State {
  stalled: boolean;
  /** ⚠️ 判定**可能误报**（结构性量读失败）—— 不是「正常」。 */
  degraded: boolean;
  /** ⚠️ R211：在排队数**可能更大**（计数类读失败）—— 不改变结论。 */
  degradedCounts: boolean;
  /** ⚠️ R211：`workers === 0` 是否是事实。 */
  workersKnown: boolean;
  /** 成因（`paused` / `no-worker`）。 */
  reason: string | null;
  /** 在排队的 job 数；`null` = 未知（非 ADMIN 后端有意省略，或非法值）。 */
  pendingJobs: number | null;
  error: unknown;
}

/**
 * 计数归一化：仅有限非负数视为已知。
 * 缺省/`null`/`NaN`/`Infinity`/负数/非数字一律按「未知」处理，绝不用 0 冒充。
 */
function normalizePendingJobs(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : null;
}

export default function QueueStallBadge({ onJump, refreshToken = 0 }: QueueStallBadgeProps) {
  const { t } = useTranslation();
  const [state, setState] = useState<State>({
    stalled: false,
    degraded: false,
    degradedCounts: false,
    workersKnown: true,
    reason: null,
    pendingJobs: null,
    error: null,
  });

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      // ⚠️ 容错：测试替身常常只 mock 页面用到的那几个方法（R181 方法学 358）
      //   ⇒ 本徽标是**增强**功能，方法缺失时降级为「读不到」，不让页面因一个徽标崩掉。
      const fn = agentApi.queueStall;
      if (typeof fn !== "function") throw new Error("queueStall unavailable");
      // ABORT-CONSISTENCY：effect 卸载时 abort 的 signal 必须透传到 api 层，
      // 否则 abort() 只置位本地标记、在途 GET 仍占连接（泄漏）。api 签名支持 signal。
      const r = await fn(signal);
      if (signal?.aborted) return;
      setState({
        stalled: r.stalled,
        degraded: r.degraded,
        // ⚠️ 兼容旧后端（字段缺席 ⇒ false）：本徽标是**增强**功能，不因一个字段缺失而崩。
        degradedCounts: r.degradedCounts === true,
        workersKnown: r.workersKnown !== false,
        reason: r.reason,
        pendingJobs: normalizePendingJobs(r.pendingJobs),
        error: null,
      });
    } catch (err: unknown) {
      if (signal?.aborted) return;
      setState({
        stalled: false,
        degraded: true,
        degradedCounts: false,
        workersKnown: false,
        reason: null,
        pendingJobs: null,
        error: err,
      });
    }
  }, []);

  useEffect(() => {
    const ac = new AbortController();
    void load(ac.signal);
    return () => ac.abort();
  }, [load, refreshToken]);

  // 读失败 ⇒ **必须**看得见（否则运营以为「队列没问题」）。
  if (state.error) {
    return (
      <Tooltip title={t("agents.queueStall.loadFailHint")}>
        <button
          type="button"
          className="cx-stat qp-stat qp-stat--unknown"
          onClick={() => void load()}
          data-testid="queue-stall-load-fail"
        >
          <span className="cx-stat-label">{t("agents.queueStall.label")}</span>
          <span className="cx-stat-value">—</span>
          <span className="cx-stat-foot">{t("agents.queueStall.loadFail")}</span>
        </button>
      </Tooltip>
    );
  }

  // ⚠️ `degraded` = 判定**不完整** ⇒ **不得**渲染成「正常」（那与读失败是同一种假事实）。
  if (state.degraded) {
    return (
      <Tooltip title={t("agents.queueStall.degradedHint")}>
        <button
          type="button"
          className="cx-stat qp-stat qp-stat--unknown"
          onClick={() => void load()}
          data-testid="queue-stall-degraded"
        >
          <span className="cx-stat-label">{t("agents.queueStall.label")}</span>
          <span className="cx-stat-value">—</span>
          <span className="cx-stat-foot">{t("agents.queueStall.degraded")}</span>
        </button>
      </Tooltip>
    );
  }

  // 只有「**真的读到且不**停摆」才不显示 —— 这是唯一合法的静默情形。
  if (!state.stalled) return null;

  return (
    <Tooltip
      title={[
        state.reason === "paused"
          ? t("agents.queueStall.pausedHint", { pending: state.pendingJobs ?? "—" })
          : // ⚠️ R211：`workers === 0` **只有在 `workersKnown` 时才是事实**。
            //   不是事实时**不得**说「没有 worker」（那是把回落值当观测结论），
            //   改成「观测不到 worker」—— 措辞差异就是「确有其事」与「不知道」的差异。
            state.workersKnown
            ? t("agents.queueStall.noWorkerHint", { pending: state.pendingJobs ?? "—" })
            : t("agents.queueStall.workerUnknownHint", { pending: state.pendingJobs ?? "—" }),
        // R211：计数类读失败 ⇒ 在排队数**可能更大**（这是「下界」，不是全部）。
        state.degradedCounts ? t("agents.queueStall.countsPartialHint") : null,
      ]
        .filter(Boolean)
        .join(" ")}
    >
      <button
        type="button"
        className="cx-stat qp-stat"
        onClick={onJump}
        data-testid="queue-stall-jump"
      >
        <span className="cx-stat-label">{t("agents.queueStall.label")}</span>
        <span className="cx-stat-value cx-stat-value--danger">{state.pendingJobs ?? "—"}</span>
      </button>
    </Tooltip>
  );
}

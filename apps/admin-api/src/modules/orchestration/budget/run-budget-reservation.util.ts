/**
 * P0 · 预算闸落到「额度真正被申请」的那一步（fork 逐子预留）。
 *
 * ## 为什么落在这里
 * run 级闸（`run-budget-gate.util.ts`）挂在 `startRun`，但那里 `runId` 才刚
 * 生成：`scope='run' AND scope_id=runId` 的分配行在那一刻不可能存在（全仓也
 * 没有代码会在这一刻建 run 级分配行——行由 employee 预算 API 预先配置），
 * 所以那里恒 fail-open，不具备否决力。额度真正被申请的写点全仓只有一个：
 * `fork()` 里对父节点 allocation 逐子 `reserve`
 * （`join/orchestration-join.service.ts`）。本文件就是那一步之前的判定：
 * 读「即将被扣的那一行」+ `judgeRunBudget`，deny 在写之前抛出。
 *
 * ## 与账本的分工（谁是权威）
 * 本判定**不写任何行**：预留仍由既有 `OrchBudgetPort.reserve` 做，它逐层
 * 条件 UPDATE 才是权威——它能看见祖先层与「子分配之和」，本判定只看这一行。
 * 所以：
 *  - 本判定 deny ⇒ 一定不留（调用方在事务里抛出即回滚：既不预留也不建事实行）；
 *  - 本判定 allow ≠ 账本一定放行：祖先层不足时账本抛既有
 *    `EMPLOYEE_BUDGET_EXHAUSTED`，调用方必须**原样上抛**——改写成「快照非法」
 *    正是「额度不够看起来像系统出错」的根因（见 `isBudgetExhaustedError`）。
 *
 * ## 口径
 *  - `requested` = 这次真正要预留的金额（fork 的 `child.budgetRu`），不是估算；
 *  - `runLimit` = 即将被扣那行的 `amount_ru`（正常是 `scope='run'` 的 run 级
 *    分配，读不到行 ⇒ 该键为 null ⇒ 沿用 util 的刻意 fail-open）；
 *  - **另有一层 run 级上限**（本文件只消费，来源由 `run-budget-limit.util.ts` 的
 *    `resolveRunLimit` 解析：run-scope 分配行 → 可选配置键
 *    `orchestration.run.budget_ru` → 缺失 fail-open）。两层取更严的结论：被扣行
 *    管「这一个切片自己的额度」，run 级上限管「整次 run 累计花了多少」；上限缺失
 *    时该层**不参与**判定（不收紧），但 `source` / `checkedSources` /
 *    `limitMissing` 会随证据落进 fork span。
 *  - 本层已占用按 `reserved + settled` 计，与账本条件 UPDATE
 *    （`amount_ru - reserved - settled - Σchildren >= 请求`）同口径（本判定
 *    不看 Σchildren，故可能比账本宽一格；账本是兜底）。
 */

import { AppError } from "../../../common/errors/app-error";
import { employeeBudgetRejectionParams } from "../../../common/errors/budget-rejection";
import { ErrorCode } from "../../../common/errors/error-codes";
import {
  RUN_BUDGET_REASONS,
  firstRowOf,
  formatRuUnits,
  judgeRunBudget,
  toRuUnits,
  type RunBudgetGateDecision,
  type RunBudgetReason,
  type RunBudgetVerdict,
} from "./run-budget-gate.util";
import {
  limitUnavailableReason,
  type RunLimitResolution,
} from "./run-budget-limit.util";

/**
 * 预留前只读：即将被扣的那一行（纯 SELECT，无 FOR UPDATE）。
 *
 * 不加锁的理由：紧随其后的 `reserve` 会 `SELECT … FOR UPDATE` 并做条件 UPDATE，
 * 行的最终一致性由账本保证；本判定只负责「写之前先否决」，抢锁只会把两个
 * 并发 fork 串起来却不改变结论。
 */
export const SELECT_RESERVATION_TARGET_SQL = `
  SELECT "scope",
         "scope_id"::text AS "scopeId",
         "amount_ru"::text AS "amountRu",
         "reserved"::text AS "reserved",
         "settled"::text AS "settled"
    FROM "budget_allocation"
   WHERE "id" = $1::uuid
`;

/** 上面 SELECT 的行形状（numeric 以 ::text 取出，避免 driver 精度损失）。 */
export interface ReservationTargetRow {
  scope?: string | null;
  scopeId?: string | null;
  amountRu?: string | number | null;
  reserved?: string | number | null;
  settled?: string | number | null;
}

/** 一次预留判定的完整证据（deny 时用于错误参数，allow/degrade 时落 span）。 */
export interface NodeReservationCheck {
  allocationId: string;
  /** 本次要预留的 run（run 级上限按它解析）；调用方不提供时为 null。 */
  runId?: string | null;
  /** 账本行上的 scope（正常是 'run'）；读不到行时为 null。 */
  scope: string | null;
  /** 账本行上的 scope_id（正常是 runId）；读不到行时为 null。 */
  scopeId: string | null;
  /** 本次真正要预留的金额（numeric(18,4) 文本）。 */
  requestedRu: string;
  /** 判定前的可用额度 `amount - reserved - settled`（clamp 0）；读不到行时为 null。 */
  availableRu: string | null;
  verdict: RunBudgetVerdict;
  reason: RunBudgetReason;
  /** deny 由哪一层判出（allow/degrade 为 null）：被扣行自身 / run 级上限。 */
  deniedBy?: "allocation" | "run_limit" | null;
  /** run 级上限的来源与证据；调用方未提供解析时不出现。 */
  runLimit?: RunLimitResolution;
}

/** 判定依赖的最小面：一个 query。单测可传内存替身，不拖 Nest / TypeORM。 */
export interface ReservationGateDeps {
  query: (sql: string, params: unknown[]) => Promise<unknown>;
}

function textOf(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

/** 非空可选项里取最小值（判定前的**有效**可用额度）；全空返回 null。 */
function minUnits(values: ReadonlyArray<bigint | null>): bigint | null {
  const present = values.filter((value): value is bigint => value !== null);
  if (present.length === 0) return null;
  return present.reduce((a, b) => (b < a ? b : a));
}

/**
 * 判定一次节点预留：读「即将被扣的那一行」+ 两层判定（被扣行 / run 级上限）。
 *
 * 读不到被扣行不 deny：limit 缺失 ⇒ util 的刻意 fail-open（不凭缺证据收紧），
 * 随后 `reserve` 会以 allocation 不存在报错，归类由调用方负责。
 *
 * run 级上限的来源由调用方一次解析（`resolveRunLimit`）后传入：缺失 / 键值非法
 * ⇒ 该层**不参与**判定（不收紧），但证据照样随结果带出，供 span / 错误 params 使用。
 */
export async function judgeNodeReservation(
  deps: ReservationGateDeps,
  args: {
    allocationId: string;
    requestedRu: string;
    /** run 级上限按这个 run 解析（缺省 ⇒ 只按被扣行判定）。 */
    runId?: string | null;
    /** 由调用方一次解析好的 run 级上限（缺省 ⇒ 该层不参与判定）。 */
    runLimit?: RunLimitResolution;
  },
): Promise<NodeReservationCheck> {
  const row = firstRowOf<ReservationTargetRow>(
    await deps.query(SELECT_RESERVATION_TARGET_SQL, [args.allocationId]),
  );
  const limit = toRuUnits(row?.amountRu);
  const reserved = toRuUnits(row?.reserved) ?? 0n;
  const settled = toRuUnits(row?.settled) ?? 0n;
  const used = reserved + settled;
  const availableFromRow =
    limit === null ? null : limit > used ? limit - used : 0n;

  // ① 被扣行自身的容量（既有判定；账本仍以它的条件 UPDATE 为最终权威）。
  const allocationDecision = judgeRunBudget({
    runReserved: formatRuUnits(used),
    runSettled: row?.settled ?? null,
    runLimit: row?.amountRu ?? null,
    requested: args.requestedRu,
  });

  // ② run 级上限：来源已由调用方解析；缺失 / 非法 ⇒ 本层跳过（刻意不收紧）。
  const runLimit = args.runLimit;
  let runDecision: RunBudgetGateDecision | null = null;
  let availableFromRun: bigint | null = null;
  if (runLimit && runLimit.limitRu !== null) {
    const runUsed =
      runLimit.usedRu === null ? used : (toRuUnits(runLimit.usedRu) ?? 0n);
    runDecision = judgeRunBudget({
      runReserved: formatRuUnits(runUsed),
      runSettled: runLimit.settledRu ?? row?.settled ?? null,
      runLimit: runLimit.limitRu,
      requested: args.requestedRu,
    });
    const runCap = toRuUnits(runLimit.limitRu) ?? 0n;
    availableFromRun = runCap > runUsed ? runCap - runUsed : 0n;
  }

  // deny 优先于 degrade；两层都 allow 时以 run 级口径为准（它管整次 run）。
  const decisions: ReadonlyArray<RunBudgetGateDecision | null> = [
    allocationDecision,
    runDecision,
  ];
  const deny = decisions.find((entry) => entry?.verdict === "deny") ?? null;
  const degrade =
    decisions.find((entry) => entry?.verdict === "degrade") ?? null;
  const decision = deny ?? degrade ?? runDecision ?? allocationDecision;
  const deniedBy: NodeReservationCheck["deniedBy"] =
    deny === null
      ? null
      : deny === allocationDecision
        ? "allocation"
        : "run_limit";
  // 上限来源是坏值（键写错）：仍 allow，但 reason 必须区分「配错了」与「没配」。
  const reason: RunBudgetReason =
    deny === null &&
    degrade === null &&
    runDecision === null &&
    typeof runLimit?.configInvalid === "string"
      ? limitUnavailableReason(runLimit)
      : decision.reason;
  const available = minUnits([availableFromRow, availableFromRun]);
  return {
    allocationId: args.allocationId,
    runId: args.runId ?? null,
    scope: textOf(row?.scope),
    scopeId: textOf(row?.scopeId),
    requestedRu: args.requestedRu,
    availableRu: available === null ? null : formatRuUnits(available),
    verdict: decision.verdict,
    reason,
    deniedBy,
    ...(runLimit ? { runLimit } : {}),
  };
}

/**
 * deny 的拒绝形状：复用既有 `EMPLOYEE_BUDGET_EXHAUSTED`(409)，不新增码表条目。
 *
 * `reason` 是稳定 code（不随文案变化），既有 zh 模板不渲染该键——它只用于
 * 对账 / 日志 / 测试断言。
 *
 * 归一参数（`budget-rejection`）：`layer` = 闸层 `employee_budget`；
 * `scope` / `scopeId` 指向**判出 deny 的那一层**：被扣行自身 ⇒ 行上的
 * scope/scope_id；run 级上限 ⇒ 恒为 `run` + `runId`（否则运维会去查一个
 * 无关的分配行）。
 */
export function nodeReservationDeniedError(
  check: NodeReservationCheck,
): AppError {
  const byRunLimit = check.deniedBy === "run_limit";
  return new AppError(
    ErrorCode.EMPLOYEE_BUDGET_EXHAUSTED,
    employeeBudgetRejectionParams({
      scope: byRunLimit ? "run" : (check.scope ?? "run"),
      scopeId: byRunLimit
        ? (check.runId ?? check.scopeId ?? check.allocationId)
        : (check.scopeId ?? check.allocationId),
      availableRu: check.availableRu ?? "0.0000",
      requestedRu: check.requestedRu,
      reason: check.reason,
    }),
  );
}

/**
 * 判断一个异常是否是账本给出的预算耗尽码（409 原样上抛，不改写）。
 *
 * 实现已收敛到 `common/errors/error-code-guards`（此前本文件与值守侧各有一份
 * 逐字相同的实现）；这里只做再导出，保留既有导入路径与调用方不动。
 */
export { isBudgetExhaustedError } from "../../../common/errors/error-code-guards";

/** fork span payload 上的保留键：`budgetGate`（不造新表 / 新列）。 */
export const FORK_BUDGET_GATE_PAYLOAD_KEY = "budgetGate";

/** degrade 的可观测投影（deny 不会走到写出：事务已回滚）。 */
export interface NodeReservationSummary {
  allocationId: string | null;
  verdict: "allow" | "degrade";
  reason: RunBudgetReason;
  /** 本次判定的子分支数。 */
  checked: number;
  /** 其中判成 degrade 的数量（>0 即 `verdict='degrade'`）。 */
  degraded: number;
  /** 逐子真正要预留的金额，用于与账本对账。 */
  requestedRu: string[];
  /**
   * 本轮 run 级上限的来源与证据（一轮 fork 只解析一次，故取首个非空）。
   * 上限缺失时这里是 `source='none'` + `limitMissing=true` + 查过的来源清单。
   */
  runLimit?: RunLimitResolution;
}

/** 把一轮 fork 的逐子判定压成一条可观测记录。 */
export function summarizeNodeReservationChecks(
  allocationId: string | null,
  checks: readonly NodeReservationCheck[],
): NodeReservationSummary {
  const degradedChecks = checks.filter((check) => check.verdict === "degrade");
  const runLimit = checks.find((check) => check.runLimit)?.runLimit;
  return {
    allocationId,
    verdict: degradedChecks.length > 0 ? "degrade" : "allow",
    reason:
      degradedChecks[0]?.reason ??
      checks[0]?.reason ??
      RUN_BUDGET_REASONS.withinLimit,
    checked: checks.length,
    degraded: degradedChecks.length,
    requestedRu: checks.map((check) => check.requestedRu),
    ...(runLimit ? { runLimit } : {}),
  };
}

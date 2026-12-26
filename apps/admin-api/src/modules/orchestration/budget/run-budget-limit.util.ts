/**
 * P0 · run 级上限的「真实来源」解析（一次只读查询 + 纯函数，无 Nest 依赖）。
 *
 * ## 为什么需要单独一层
 * 判定函数（`run-budget-gate.util.ts` 的 `judgeRunBudget`）只回答「给定一个上限，
 * 这笔占用过不过」；上限**从哪来**是另一件事。上一轮把判定挪到了 fork 的逐子预留
 * 之前，但上限取的是**被扣那一行**的 `amount_ru`；而 run 级额度（`scope='run'` +
 * `scope_id=<runId>`）在全仓没有任何代码会自动创建，也一直没有对应的配置键——于是
 * 「run 级上限」恒缺失，闸只是一道有痕迹的空闸。本文件把上限的来源按可运维的顺序
 * 定死，并把「查过哪些来源」做成可观测字段：
 *
 *  ① `budget_allocation` 里 `scope='run' AND scope_id=<runId> AND period @> now()`
 *     的行（真·run 级额度，存在即权威）；
 *  ② 否则读既有 `system_configs` 的**可选**键 `orchestration.run.budget_ru`（数字
 *     字符串）。本仓配置表有管理端 CRUD（`PUT /api/config` 等，见
 *     `modules/config/config.controller.ts`），`validateConfig` 只校验 `valueType`
 *     自洽、**没有 key 白名单**，写完即清缓存并跨实例广播——所以「存在即生效、
 *     不存在即 fail-open」成立，**不需要迁移 seed**；
 *  ③ 都没有 ⇒ `source='none'`：调用方沿用刻意 fail-open（不收紧、不造默认额度、
 *     不默认更严），但 `limitMissing` 与 `checkedSources` 会被落进既有 fork span /
 *     run 快照，运维能看出「这道闸今天为什么没上限」。
 *
 * ## 键值非法 ≠ 拒绝执行
 * 键存在但值不是非负 `numeric(18,4)`（`abc` / `-5` / `1e3` / 整数位超过 14）时返回
 * `configInvalid`（点名键与值，供日志）而**不**造一个上限：配置写错不该把正常 run
 * 全判死。判定侧会记 `run_budget_limit_invalid_fail_open`。
 *
 * ## 读面纪律
 *  · 查询失败（旧 schema 无 `budget_allocation` / 权限不足 / 连接抖动）视同「没有这
 *    一行」，绝不因读预算阻断业务；
 *  · 键读取走**惰性回调**：只有分配行缺失时才读配置，多数 run 不为此多读一次；
 *  · 全程不写任何行、不加锁：判定是只读旁路，权威仍是账本的条件 UPDATE。
 */

import {
  RUN_BUDGET_REASONS,
  SELECT_ACTIVE_RUN_BUDGET_SQL,
  firstRowOf,
  formatRuUnits,
  toRuUnits,
  type RunBudgetAllocationRow,
  type RunBudgetReason,
} from "./run-budget-gate.util";

/** 可选配置键（`system_configs.key`）：存在即生效，不存在即 fail-open。 */
export const RUN_BUDGET_RUN_LIMIT_CONFIG_KEY = "orchestration.run.budget_ru";

/** 上限来源；枚举顺序即优先级。 */
export type RunLimitSource = "run_allocation" | "config_key" | "none";

/**
 * 「查过哪些来源」的稳定标签（原样落 span / run 快照，不写自然语言、不随文案漂移）。
 * 顺序即解析顺序：先分配行，后配置键。
 */
export const RUN_LIMIT_SOURCE_LABELS = {
  allocation: "budget_allocation:scope=run,scope_id=<runId>,period@>now()",
  configKey: `system_configs:${RUN_BUDGET_RUN_LIMIT_CONFIG_KEY}`,
} as const;

/** 日志 / 对账里呈现原始键值的长度上限（超长值只留前缀）。 */
const CONFIG_RAW_MAX = 32;

/** 一次上限解析的完整证据（allow/degrade 落 span；deny 落错误 params）。 */
export interface RunLimitResolution {
  source: RunLimitSource;
  /** numeric(18,4) 文本；null ⇒ 上限缺失（调用方 fail-open）。 */
  limitRu: string | null;
  /** run 级已占用 `reserved + settled`；null ⇒ 调用方按被扣行兜底。 */
  usedRu: string | null;
  /** run 级已 settle（degrade 阈值用）；null ⇒ 调用方按被扣行兜底。 */
  settledRu: string | null;
  /** 按优先级查过的来源标签（含未命中的那些）。 */
  checkedSources: string[];
  /** 键存在但值非法时的原因（已点名键与值）；null = 未出现该情形。 */
  configInvalid: string | null;
  /** 键的原始文本（≤32 字符，仅日志 / 对账）。 */
  configRaw: string | null;
  /** 上限是否缺失（= `limitRu === null`）；落 span 时无需二次推导。 */
  limitMissing: boolean;
}

/**
 * 上限没生效时该记哪个稳定 reason：**配错优先于没配**。
 *
 * 两个入口（`startRun` 的快照 / `judgeNodeReservation` 的判定）必须给出同一个答案，
 * 否则「闸没上限」的排查会在两处看到两种 code。
 */
export function limitUnavailableReason(
  resolution: RunLimitResolution | null | undefined,
): RunBudgetReason {
  return typeof resolution?.configInvalid === "string"
    ? RUN_BUDGET_REASONS.limitInvalid
    : RUN_BUDGET_REASONS.limitMissing;
}

/** 配置读面的最小接口（生产由 `SystemConfigService` 承担，单测给内存替身）。 */
export interface RunLimitConfigReader {
  findOne(key: string): Promise<{ value?: unknown } | null | undefined>;
}

/**
 * 把配置读面适配成解析器的 `readConfig` 回调（Nest-free：装配侧不必各写一份）。
 *
 * 未装配读面 ⇒ 返回 undefined（解析器据此跳过来源②）；`findOne` 在 key 不存在时
 * 抛 `AppError(CONFIG_ITEM_NOT_FOUND)`（`config.service.ts:342-346`），而「没配这个
 * 键」是**常态**不是错误 ⇒ catch 后返回 null，解析侧记 limit_missing 并 fail-open。
 * 与 `OrchestrationRunPromoterService.isEnabled` 同一姿态。
 */
export function runLimitConfigReader(
  reader: RunLimitConfigReader | null | undefined,
): (() => Promise<unknown>) | undefined {
  if (!reader) return undefined;
  return async () => {
    try {
      const row = await reader.findOne(RUN_BUDGET_RUN_LIMIT_CONFIG_KEY);
      return row?.value ?? null;
    } catch {
      return null;
    }
  };
}

/**
 * 键值非法时的一行日志文案（键 + 值 + 原因 + 可选 run 标识）；未非法 ⇒ null。
 *
 * 文案只在这里生成：两个入口（startRun / fork）各写一份的话，日志格式迟早分叉，
 * 而「这条日志是排查配置事故的第一手材料」正是它的全部价值。
 */
export function invalidLimitConfigWarning(
  resolution: RunLimitResolution,
  runId?: string | null,
): string | null {
  if (resolution.configInvalid === null) return null;
  return (
    "run 级预算上限配置被忽略 key=" +
    RUN_BUDGET_RUN_LIMIT_CONFIG_KEY +
    " value=" +
    (resolution.configRaw ?? "") +
    " reason=" +
    resolution.configInvalid +
    (runId ? " runId=" + runId : "")
  );
}

function ellipsis(text: string): string {
  return text.length <= CONFIG_RAW_MAX
    ? text
    : `${text.slice(0, CONFIG_RAW_MAX)}…`;
}

/** 键值合法：`limitRu` 已归一成 numeric(18,4) 文本。 */
export interface RunLimitConfigLimit {
  limitRu: string;
}

/** 键值非法：`invalid` 是给人看的原因（已点名值），不参与判定。 */
export interface RunLimitConfigInvalid {
  invalid: string;
}

/**
 * 键值 → `numeric(18,4)` 文本。三种结果必须可区分，**不可**把坏值静默当成「没配」
 * 或「0」：
 *  · `null`：键不存在 / 空值 ⇒ 没配（fail-open）；
 *  · `{ limitRu }`：合法金额；
 *  · `{ invalid }`：配了但是坏值（供日志点名，判定侧仍 fail-open）。
 */
export function parseRunLimitConfigValue(
  raw: unknown,
): RunLimitConfigLimit | RunLimitConfigInvalid | null {
  if (raw === null || raw === undefined) return null;
  let text: string;
  if (typeof raw === "number") {
    text = String(raw);
  } else if (typeof raw === "string") {
    text = raw.trim();
  } else {
    return { invalid: `值类型不是字符串/数字（${typeof raw}）` };
  }
  if (text === "") return null;
  // toRuUnits 已拒绝负数 / NaN / 科学计数法 / 超位数，金额解析全仓只此一份。
  const units = toRuUnits(text);
  if (units === null) {
    return { invalid: `值不是非负金额（numeric(18,4) 内）：${ellipsis(text)}` };
  }
  return { limitRu: formatRuUnits(units) };
}

/** 解析依赖的最小面：一个 query + 一个惰性的配置读面。单测可传内存替身。 */
export interface RunLimitResolverDeps {
  query: (sql: string, params: unknown[]) => Promise<unknown>;
  /** 读 `orchestration.run.budget_ru` 的原值；**只在分配行缺失时**才被调用。 */
  readConfig?: () => Promise<unknown>;
}

/**
 * 解析一次 run 级上限：① run-scope 分配行 → ② 可选配置键 → ③ 缺失。
 *
 * 结果只描述「有没有上限、上限多少、查过哪里」，不做判定（判定仍是
 * `judgeRunBudget`）。调用方应在**每轮 fork 里只调一次**（子循环之外），避免按子
 * 放大查询——一轮 fork 的 N 个子共用同一个 run 上限。
 */
export async function resolveRunLimit(
  deps: RunLimitResolverDeps,
  args: { runId: string },
): Promise<RunLimitResolution> {
  const checkedSources: string[] = [RUN_LIMIT_SOURCE_LABELS.allocation];

  let row: RunBudgetAllocationRow | null = null;
  try {
    row = firstRowOf<RunBudgetAllocationRow>(
      await deps.query(SELECT_ACTIVE_RUN_BUDGET_SQL, [args.runId]),
    );
  } catch {
    // 旧 schema 没有 budget_allocation / 读失败：视同「没有这一行」。
    row = null;
  }
  const limitFromRow = toRuUnits(row?.amountRu);
  if (limitFromRow !== null) {
    const reserved = toRuUnits(row?.reserved) ?? 0n;
    const settled = toRuUnits(row?.settled) ?? 0n;
    return {
      source: "run_allocation",
      limitRu: formatRuUnits(limitFromRow),
      usedRu: formatRuUnits(reserved + settled),
      settledRu: formatRuUnits(settled),
      checkedSources,
      configInvalid: null,
      configRaw: null,
      limitMissing: false,
    };
  }

  checkedSources.push(RUN_LIMIT_SOURCE_LABELS.configKey);
  let raw: unknown = null;
  if (deps.readConfig) {
    try {
      raw = await deps.readConfig();
    } catch {
      // 缺 key 抛 CONFIG_ITEM_NOT_FOUND / Redis 抖动：一律视同「没配」。
      raw = null;
    }
  }
  const parsed = parseRunLimitConfigValue(raw);
  if (parsed !== null && "limitRu" in parsed) {
    return {
      source: "config_key",
      limitRu: parsed.limitRu,
      // run 级累计占用没有独立账本行：由调用方按被扣行的 reserved+settled 兜底。
      usedRu: null,
      settledRu: null,
      checkedSources,
      configInvalid: null,
      configRaw: null,
      limitMissing: false,
    };
  }
  // 走到这里只剩两种：没配（parsed=null）与配错了（parsed.invalid）。
  const invalid =
    parsed !== null && "invalid" in parsed ? parsed.invalid : null;
  return {
    source: "none",
    limitRu: null,
    usedRu: null,
    settledRu: null,
    checkedSources,
    configInvalid: invalid,
    configRaw: invalid === null ? null : ellipsis(String(raw).trim()),
    limitMissing: true,
  };
}

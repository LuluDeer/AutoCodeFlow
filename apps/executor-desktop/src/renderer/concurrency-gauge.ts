/**
 * PLAN-EXECUTOR-DESKTOP-UX 2.1：并发饱和度的纯计算（无 React / DOM 依赖）。
 *
 * 为什么抽成独立纯模块：状态页「今日汇总」条上要显示 running/max 与一条
 * 细进度条，而这类"分子分母 + 百分比 + 阈值配色"的算术最容易在渲染层写成
 * 裸内联表达式（除零、NaN、负值、running 超 max 各写一遍）。抽出来后
 * `test:renderer` 可以在裸 node 下直接 import 断言（同 number-input.ts 先例，
 * Node ≥22.6 原生解析 .ts），页面里只留一次调用。
 *
 * 两个数字的真值源（都**不新增 IPC**）：
 *   · running ← `history:get` 里 status === 'running' 的记录数（全量，不限今天
 *     ——昨天的任务还在跑时它仍然占并发额度）；
 *   · max     ← `executor:status` 已经返回的 `config.maxConcurrentTasks`
 *     （与设置页「最大并发任务数」、executor-node 的 MAX_CONCURRENT_TASKS
 *     环境变量同源）。
 *
 * ## W31-C3：上面那两条**不是权威面**（这条注释是这次改动的正身）
 *
 *   · `max` 来自本地 ConfigStore，而中台 `POST /executors/:id/reload-config` 会把新
 *     上限热更到执行器（`routes/config.ts` 的字段白名单）——本地这条链上没有回写 ⇒
 *     客户端显示 4、执行器里是 8；
 *   · `running` 来自 `history:get` 首页（默认 500 条），记录多时运行中的行被挤出首页
 *     ⇒ 分子偏小。
 *
 * 权威面是执行器自己的 `/health`（`runningTasks` / `maxConcurrentTasks`），由主进程的
 * 只读 IPC 投影过来（`main/executor-health-ipc.ts`）。`pickConcurrencyInputs` 就是那条
 * **优先权威、取不到才回落**的纯判定；回落时 `approx = true`，渲染层必须标明「近似」
 * ——"数字看起来对、其实来自另一套真值源"正是这条缺口最坑人的地方。
 *
 * `running > max` 的 `over` 判定**保留**：超额本身是真实信号，不因"看着奇怪"被抹平。
 */

/** 并发表饱和度分档：unknown 上限未知 / idle 空转 / ok 有余 / warn 逼近 / full 打满 / over 超额。 */
export type ConcurrencyState = 'unknown' | 'idle' | 'ok' | 'warn' | 'full' | 'over';

/** 数字的**口径来源**：权威（执行器 /health 投影）或近似（回落的既有算法）。 */
export type ConcurrencySource = 'authoritative' | 'approx';

export interface ConcurrencyGauge {
  /** 正在运行的任务数（非法输入归一为 0）。 */
  running: number;
  /** 并发上限（非法输入归一为 0 = 未知）。 */
  max: number;
  /** 0–100 的整数；max 不可用时为 0（不画一条假进度）。 */
  percent: number;
  state: ConcurrencyState;
  /** max 是否可用——false 时渲染层显示「—」而不是 0/0。 */
  known: boolean;
  /** 数字口径（C3）：authoritative = 权威面；approx = 回落（渲染层要标「近似」）。 */
  source: ConcurrencySource;
  /** `source === 'approx'` 的短写（与 source 同义，便于渲染层直接判）。 */
  approx: boolean;
}

/** 逼近上限的阈值（≥80% 起提示"该留余量了"）。 */
export const CONCURRENCY_WARN_RATIO = 0.8;

/**
 * 把两个可能是脏值的输入（IPC 序列化后的 null / NaN / 字符串）归一成一条
 * 可渲染的并发表。
 *
 * 语义取舍：
 *   · max 缺失/为 0 → `known=false`：**不谎报 0%**（那会被读成"完全空闲"，
 *     而真相是"不知道上限是多少"）；
 *   · running 为脏值 → 按 0（与既有 runningCount 的 `?? []` 口径一致）；
 *   · running > max（上限刚被调小、或中台又派了单）→ `over`，百分比钳到 100，
 *     但不把 running 改成 max——超额本身就是用户要看到的信息。
 */
export function concurrencyGauge(
  running: unknown,
  max: unknown,
  source: ConcurrencySource = 'authoritative',
): ConcurrencyGauge {
  const r = toNonNegativeInt(running);
  const m = toNonNegativeInt(max);
  const approx = source === 'approx';
  // T3：上限未知时一律 unknown——running>0 也不能判定「超额」（那需要上限），
  // 渲染层据此套 is-unknown 并用 --text3 中性色，不画进度条/不打 full/over 标签。
  if (m <= 0) {
    return { running: r, max: 0, percent: 0, state: 'unknown', known: false, source, approx };
  }
  const percent = Math.min(100, Math.max(0, Math.round((r / m) * 100)));
  let state: ConcurrencyState;
  if (r > m) state = 'over';
  else if (r === m) state = 'full';
  else if (r === 0) state = 'idle';
  else if (r / m >= CONCURRENCY_WARN_RATIO) state = 'warn';
  else state = 'ok';
  return { running: r, max: m, percent, state, known: true, source, approx };
}


/** 权威口径的入参形状（执行器 `/health` 投影的两个字段；类型宽松，脏值一律判不可用）。 */
export interface AuthoritativeConcurrency {
  runningTasks?: unknown;
  maxConcurrentTasks?: unknown;
}

export interface ConcurrencyInputs {
  /** 分子；null = 连回落算法都没有可信值（渲染层显示「—」）。 */
  running: number | null;
  /** 分母；null = 上限未知（不画假进度、不判超额）。 */
  max: number | null;
  source: ConcurrencySource;
  approx: boolean;
}

/**
 * C3：**优先权威、取不到才回落**（纯函数，回落矩阵由 selftest 逐格钉住）。
 *
 * 判据：
 *   · 权威可用 ⇔ `runningTasks` 是非负整数 **且** `maxConcurrentTasks` 是 ≥1 的整数。
 *   · `max = 0` 不是「上限为零」，是「上限未知」（执行器侧 0 同样不可信）——这种情况必须
 *     回落，而不是把 running/0 画成 0%。
 *   · 否则回落既有算法（`history:get` 记录数 + 本地 ConfigStore 上限），`approx = true`；
 *     渲染层据此在并发表旁标「近似」。
 *   · 回落的两个值也做一次归一：非法 → null（**不**把脏值当 0 报）。
 */
export function pickConcurrencyInputs(
  authoritative: AuthoritativeConcurrency | null | undefined,
  baseline: { running: unknown; max: unknown },
): ConcurrencyInputs {
  const authRunning = toStrictCount(authoritative?.runningTasks);
  const authMax = toStrictCount(authoritative?.maxConcurrentTasks);
  if (authRunning !== null && authMax !== null && authMax > 0) {
    return { running: authRunning, max: authMax, source: 'authoritative', approx: false };
  }
  const fallbackMax = toStrictCount(baseline?.max);
  return {
    running: toStrictCount(baseline?.running),
    max: fallbackMax !== null && fallbackMax > 0 ? fallbackMax : null,
    source: 'approx',
    approx: true,
  };
}

/** 严格计数：非负有限数字才算可信（非数字 / 负 / NaN / Infinity → null）。 */
function toStrictCount(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
  return Math.floor(value);
}

function toNonNegativeInt(value: unknown): number {
  const n = typeof value === 'number' ? value : parseInt(String(value ?? ''), 10);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.floor(n);
}

/** 并发表的无障碍描述（`<progress>` 的 aria-label 用）。 */
export function concurrencyAriaText(gauge: ConcurrencyGauge): string {
  if (!gauge.known) return `${gauge.running}/—`;
  return `${gauge.running}/${gauge.max}`;
}

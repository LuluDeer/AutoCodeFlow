import {
  RUNTIME_COUNTERS,
  RUNTIME_GAUGES,
  RuntimeCounterLabels,
  RuntimeCounterName,
  RuntimeGaugeName,
} from "./runtime-metrics";

/**
 * 运行时计数器（模块级进程内单调计数，可观测性补齐轮）。
 *
 * 埋点方 TaskService / NotificationService 与渲染侧 PrometheusMetricsService
 * 之间刻意不做实例级连接（TaskModule 位于 MetricsModule 依赖链上游，接入
 * DI 会引入模块环——见 metrics.module.ts 的既有约束），但两侧都是 Nest
 * 作用域单例，因此共享的只有本文件的模块级计数表：埋点纯内存自增、渲染侧
 * 每次 render 读快照 reset+inc 重建 series（与 SchedulerMetricsService /
 * ExecutionCallbackMetricsService 的 snapshot→render 语义一致，counter
 * 单调性成立）。
 */
const counters = new Map<RuntimeCounterName, Map<string, number>>();

/**
 * 记录一次运行时计数（纯内存自增，不抛错）。
 *
 * `value` 默认 1（事件计数）。令牌类计数器必须传**实际数量**：此前 API 只有
 * 事件语义，`autoflow_agent_tokens_total` 的 help/告警都写着「令牌消耗、
 * 成本归因唯一数据源」，实际记的却是「有令牌的 LLM 步数」——运维按它做
 * 成本对账会低 2~3 个数量级（观测审计 P1）。渲染侧本来就是
 * `counter.inc(labels, 快照值)`，所以这里按增量累加即可，无需改渲染。
 *
 * 非法 value（NaN/Infinity/负数）按 1 处理：监控数值失真比丢一次计数更坏，
 * 但也不能让脏值把计数器写坏（Prometheus 不接受 NaN 增量）。
 */
export function recordRuntime(
  name: RuntimeCounterName,
  labels: RuntimeCounterLabels = {},
  value = 1,
): void {
  // 未知计数器名（埋点契约外）静默忽略，不影响调用方主流程
  if (!(name in RUNTIME_COUNTERS)) return;
  const inc =
    typeof value === "number" && Number.isFinite(value) && value > 0
      ? value
      : 1;
  const byLabel = counters.get(name) ?? new Map<string, number>();
  const key = JSON.stringify(labels);
  byLabel.set(key, (byLabel.get(key) ?? 0) + inc);
  counters.set(name, byLabel);
}

/** 当前快照：计数器名 → (JSON 序列化的标签组合 → 累计值)。渲染侧唯一事实来源。 */
export function getRuntimeCountersSnapshot(): Map<
  RuntimeCounterName,
  Map<string, number>
> {
  return counters;
}

/**
 * 清空全部计数——仅供单元测试隔离（多测试文件共享同一进程时防止跨文件
 * 串扰；生产代码不得调用，单调计数器语义永不重置）。
 */
export function resetRuntimeMetrics(): void {
  counters.clear();
}

// ── 运行时 Gauge（BUG-05）：瞬时值注册表 ──────────────────────────────────
// 与计数器同通道、不同语义：gauge 记录"当前值"，渲染侧 set() 绝对值写入，
// 不参与单调性约束，也无 reset 需要。

const gauges = new Map<RuntimeGaugeName, number>();

/** 记录运行时 gauge 当前值（纯内存写入，不抛错；未知名称静默忽略）。 */
export function setRuntimeGauge(name: RuntimeGaugeName, value: number): void {
  if (!(name in RUNTIME_GAUGES)) return;
  gauges.set(name, value);
}

/** 当前快照：gauge 名 → 瞬时值。渲染侧唯一事实来源。 */
export function getRuntimeGaugesSnapshot(): Map<RuntimeGaugeName, number> {
  return gauges;
}

/** 清空 gauge——与 resetRuntimeMetrics 同测试专用语义。 */
export function resetRuntimeGauges(): void {
  gauges.clear();
  labeledGauges.clear();
}

// ── 带标签的运行时 Gauge（S3-1 / OBS-02）─────────────────────────────────
// 与无标签 gauge 同通道、同瞬时值语义；差别在快照键为 JSON 序列化的标签组合，
// 支撑 `autoflow_health_component_status{component}` 这类按组件区分的状态序列。

const labeledGauges = new Map<RuntimeGaugeName, Map<string, number>>();

/** 记录带标签运行时 gauge 当前值（纯内存写入，不抛错；未知名称静默忽略）。 */
export function setRuntimeLabeledGauge(
  name: RuntimeGaugeName,
  labels: Record<string, string>,
  value: number,
): void {
  if (!(name in RUNTIME_GAUGES)) return;
  const byLabel = labeledGauges.get(name) ?? new Map<string, number>();
  byLabel.set(JSON.stringify(labels), value);
  labeledGauges.set(name, byLabel);
}

/** 当前快照：gauge 名 → (JSON 标签组合 → 瞬时值)。渲染侧唯一事实来源。 */
export function getRuntimeLabeledGaugesSnapshot(): Map<
  RuntimeGaugeName,
  Map<string, number>
> {
  return labeledGauges;
}

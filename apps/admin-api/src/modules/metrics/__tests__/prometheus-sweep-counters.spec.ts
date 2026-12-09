/**
 * R288：两条 leader sweep 结局计数器的 render 契约（从 prometheus-metrics.service.spec.ts
 * 拆出——那个文件已在 size-caps 基线里，棘轮只允许持平/缩小）。
 *
 * 验证：五档 outcome 的 0 值基线常驻（告警 `increase(...{outcome="error"}[15m]) > 0`
 * 在首次失败前不是黑的），以及 recordRuntime → /api/metrics text 的映射。
 */
import { ConfigService } from "@nestjs/config";

import { SchedulerMetricsService } from "../../scheduler/scheduler-metrics.service";
import { SchedulerService } from "../../scheduler/scheduler.service";
import { ExecutionCallbackMetricsService } from "../../task/execution-callback-metrics.service";
import {
  PrometheusMetricsService,
  resetRenderFailureLogThrottle,
} from "../prometheus-metrics.service";
import { recordRuntime, resetRuntimeMetrics } from "../runtime-metrics-entry";

const QUEUE_EMPTY = {
  waiting: 0,
  active: 0,
  delayed: 0,
  failed: 0,
  completed: 0,
};

function makeService(): PrometheusMetricsService {
  const config = { get: jest.fn(() => true) };
  // 注入无副作用的 repo，让 fleet/disk 取数路径不产生 warn 噪音。
  const executorRepository = {
    find: jest.fn().mockResolvedValue([]),
    count: jest.fn().mockResolvedValue(0),
  };
  return new PrometheusMetricsService(
    config as unknown as ConfigService,
    new SchedulerMetricsService(),
    {
      getQueueDepth: jest.fn().mockResolvedValue({ ...QUEUE_EMPTY }),
    } as unknown as SchedulerService,
    new ExecutionCallbackMetricsService(),
    executorRepository as never,
  );
}

const METRICS = [
  "autoflow_node_heartbeat_sweep_total",
  "autoflow_employee_thread_sweep_total",
] as const;

const OUTCOMES = [
  "leader_skipped",
  "no_candidate",
  "offline",
  "closed",
  "error",
] as const;

describe("R288 · sweep outcome counters on /api/metrics", () => {
  beforeEach(() => {
    resetRuntimeMetrics();
    resetRenderFailureLogThrottle();
  });
  afterEach(() => resetRuntimeMetrics());

  it("renders a zero baseline for every known outcome before any observation", async () => {
    const text = await makeService().render();
    for (const name of METRICS) {
      expect(text).toContain(`# TYPE ${name} counter`);
      for (const outcome of OUTCOMES) {
        expect(text).toContain(`${name}{outcome="${outcome}"} 0`);
      }
    }
  });

  it("maps recorded sweep outcomes onto the scrape text", async () => {
    const svc = makeService();
    recordRuntime("autoflow_node_heartbeat_sweep_total", {
      outcome: "offline",
    });
    recordRuntime("autoflow_node_heartbeat_sweep_total", {
      outcome: "leader_skipped",
    });
    recordRuntime("autoflow_employee_thread_sweep_total", {
      outcome: "error",
    });

    const text = await svc.render();
    expect(text).toContain(
      'autoflow_node_heartbeat_sweep_total{outcome="offline"} 1',
    );
    expect(text).toContain(
      'autoflow_node_heartbeat_sweep_total{outcome="leader_skipped"} 1',
    );
    expect(text).toContain(
      'autoflow_employee_thread_sweep_total{outcome="error"} 1',
    );
    // 未被观测的档位仍保留 0 基线（series 集合稳定）。
    expect(text).toContain(
      'autoflow_employee_thread_sweep_total{outcome="closed"} 0',
    );
  });
});

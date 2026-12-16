import { ConfigService } from "@nestjs/config";
import { PrometheusMetricsService } from "../prometheus-metrics.service";
import { SchedulerMetricsService } from "../../scheduler/scheduler-metrics.service";
import { SchedulerService } from "../../scheduler/scheduler.service";
import { ExecutionCallbackMetricsService } from "../../task/execution-callback-metrics.service";
import {
  resetRuntimeGauges,
  resetRuntimeMetrics,
} from "../runtime-metrics-entry";
import {
  HEALTH_COMPONENT_NAMES,
  ORCHESTRATION_INTERVENTION_ACTIONS,
  ORCHESTRATION_RUN_TERMINAL_STATUSES,
} from "../runtime-metrics";

/**
 * S3-1（编排域可观测三件套）：抓取侧基线 series 验证。
 *
 * 既有 PrometheusMetricsService 同进程内独立 Registry 夹具：render() 返回
 * registry.metrics() 文本，断言新增编排/健康/队列指标在抓取文本中都有 0 值
 * 基线 series。本夹具不接真 PG/Redis/队列句柄（缺省 → 深度/worker 置 0），
 * 证据级别为「单测 / 内存替身（service harness）」，不代表真实进程内集成。
 */
describe("S3-1 编排域可观测指标抓取基线", () => {
  const QUEUE_EMPTY = {
    waiting: 0,
    active: 0,
    delayed: 0,
    failed: 0,
    completed: 0,
  };

  const makeService = (): PrometheusMetricsService => {
    const config = {
      get: jest.fn((key: string) => {
        if (key === "metrics.prometheus.enabled") return true;
        if (key === "metrics.prometheus.defaultMetricsEnabled") return false;
        return undefined;
      }),
    };
    const schedulerMetrics = new SchedulerMetricsService();
    const callbackMetrics = new ExecutionCallbackMetricsService();
    const schedulerService = {
      getQueueDepth: jest.fn().mockResolvedValue({ ...QUEUE_EMPTY }),
    };
    return new PrometheusMetricsService(
      config as unknown as ConfigService,
      schedulerMetrics,
      schedulerService as unknown as SchedulerService,
      callbackMetrics,
      undefined,
      undefined,
      undefined,
    );
  };

  it("编排 run 终态 / SLA 违约 / 预算触顶计数器在抓取文本中铺 0 基线", async () => {
    resetRuntimeMetrics();
    const text = await makeService().render();

    for (const status of ORCHESTRATION_RUN_TERMINAL_STATUSES) {
      expect(text).toContain(
        `autoflow_orchestration_run_terminal_total{status="${status}"} 0`,
      );
    }
    expect(text).toContain("autoflow_orchestration_node_sla_breach_total 0");
    expect(text).toContain(
      "autoflow_orchestration_node_budget_exceeded_total 0",
    );
  });

  it("干预 / 升级处置计数器按 action 闭集铺 0 基线（写点在 S3-2 干预链路）", async () => {
    resetRuntimeMetrics();
    const text = await makeService().render();

    for (const action of ORCHESTRATION_INTERVENTION_ACTIONS) {
      expect(text).toContain(
        `autoflow_orchestration_intervention_total{action="${action}"} 0`,
      );
      expect(text).toContain(
        `autoflow_orchestration_escalation_disposition_total{action="${action}"} 0`,
      );
    }
  });

  it("健康组件状态 gauge 按 component 闭集铺 0 基线", async () => {
    resetRuntimeMetrics();
    resetRuntimeGauges();
    const text = await makeService().render();

    for (const component of HEALTH_COMPONENT_NAMES) {
      expect(text).toContain(
        `autoflow_health_component_status{component="${component}"} 0`,
      );
    }
  });

  it("两条队列（task-queue / agent-jobs）深度与 worker 指标铺 0 基线", async () => {
    resetRuntimeMetrics();
    const text = await makeService().render();

    for (const queue of ["task-queue", "agent-jobs"]) {
      for (const state of [
        "waiting",
        "active",
        "delayed",
        "failed",
        "completed",
      ]) {
        expect(text).toContain(
          `autoflow_queue_depth{queue="${queue}",state="${state}"} 0`,
        );
      }
      expect(text).toContain(`autoflow_queue_workers{queue="${queue}"} 0`);
    }
  });
});

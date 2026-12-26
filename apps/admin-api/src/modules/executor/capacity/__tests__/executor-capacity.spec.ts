import "reflect-metadata";
import { GUARDS_METADATA, PATH_METADATA } from "@nestjs/common/constants";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import type { DataSource } from "typeorm";

import { ROLES_KEY } from "../../../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../../../common/guards/jwt-auth.guard";
import { UserRole } from "../../../users/entities/user.entity";
import { ExecutorCapacityHealthQueryDto } from "../dto/executor-capacity.dto";
import { ExecutorCapacityController } from "../executor-capacity.controller";
import { ExecutorCapacityService } from "../executor-capacity.service";

const NOW = new Date("2026-12-26T12:00:00.000Z");

const EXEC_HEALTHY_A = "10000000-0000-4000-8000-000000000001";
const EXEC_HEALTHY_B = "10000000-0000-4000-8000-000000000002";
const EXEC_OVERLOADED = "10000000-0000-4000-8000-000000000003";
const EXEC_STALE = "10000000-0000-4000-8000-000000000004";
const EXEC_OFFLINE = "10000000-0000-4000-8000-000000000005";
const EXEC_FALLBACK_OTHER_GROUP = "10000000-0000-4000-8000-000000000006";
const EXEC_MISSING = "10000000-0000-4000-8000-000000000099";

const TASK_1 = "20000000-0000-4000-8000-000000000001";
const TASK_2 = "20000000-0000-4000-8000-000000000002";
const TASK_3 = "20000000-0000-4000-8000-000000000003";
const TASK_4 = "20000000-0000-4000-8000-000000000004";
const TASK_5 = "20000000-0000-4000-8000-000000000005";
const TASK_6 = "20000000-0000-4000-8000-000000000006";
const TASK_7 = "20000000-0000-4000-8000-000000000007";

function secondsAgo(sec: number): Date {
  return new Date(NOW.getTime() - sec * 1000);
}

function makeExecutorRow(
  overrides: Partial<Record<string, unknown>> = {},
): Record<string, unknown> {
  return {
    id: EXEC_HEALTHY_A,
    appName: "exec-py-a",
    address: "http://10.0.0.1:8080",
    status: "online",
    offlineReason: null,
    consecutiveHeartbeatMisses: 0,
    type: "python",
    dispatchMode: "push",
    capabilities: "python,shell",
    lastHeartbeat: secondsAgo(10),
    runningTaskCount: 1,
    reservedSlots: 0,
    broadcastReservedCount: 0,
    maxConcurrentTasks: 10,
    cpuUsage: 20,
    memUsage: 30,
    diskUsage: 40,
    networkLatency: 12,
    deadLetterCount: 0,
    groupName: "prod-py",
    tags: "gpu,cn-east",
    ...overrides,
  };
}

function makeTaskRow(
  overrides: Partial<Record<string, unknown>> = {},
): Record<string, unknown> {
  return {
    id: TASK_1,
    name: "daily-etl",
    status: "active",
    triggerType: "cron",
    runtime: "python",
    priority: "high",
    executeMode: "single",
    executorId: null,
    executorAppName: null,
    executorGroup: "prod-py",
    executorTags: null,
    executorAffinityTags: null,
    executorAntiAffinityTags: null,
    ...overrides,
  };
}

interface FakeDbOptions {
  executors?: Array<Record<string, unknown>> | Error;
  tasks?: Array<Record<string, unknown>> | Error;
}

function makeFakeDataSource(opts: FakeDbOptions = {}) {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  const query = jest.fn(async (sql: string, params: unknown[] = []) => {
    calls.push({ sql, params });
    if (sql.includes('FROM "executors"')) {
      if (opts.executors instanceof Error) throw opts.executors;
      return opts.executors ?? [];
    }
    if (sql.includes('FROM "tasks"')) {
      if (opts.tasks instanceof Error) throw opts.tasks;
      return opts.tasks ?? [];
    }
    throw new Error(`Unexpected SQL query in test: ${sql}`);
  });

  return {
    dataSource: { query } as unknown as DataSource,
    calls,
    query,
  };
}

describe("ExecutorCapacityService", () => {
  it("reports healthy cluster with balanced low-load nodes and no SPOF risks", async () => {
    const { dataSource, calls } = makeFakeDataSource({
      executors: [
        makeExecutorRow({
          id: EXEC_HEALTHY_A,
          appName: "exec-a",
          runningTaskCount: 2,
          maxConcurrentTasks: 10,
          cpuUsage: 25,
          memUsage: 30,
        }),
        makeExecutorRow({
          id: EXEC_HEALTHY_B,
          appName: "exec-b",
          address: "http://10.0.0.2:8080",
          runningTaskCount: 1,
          maxConcurrentTasks: 10,
          cpuUsage: 15,
          memUsage: 20,
        }),
      ],
      tasks: [
        makeTaskRow({
          id: TASK_1,
          name: "balanced-pool-task",
          executorGroup: "prod-py",
          executorTags: "gpu",
        }),
      ],
    });

    const service = new ExecutorCapacityService(dataSource);
    const result = await service.getClusterCapacityHealth({}, NOW);

    expect(result.healthLevel).toBe("healthy");
    expect(result.healthScore).toBe(100);
    expect(result.degradedSections).toEqual([]);
    expect(result.summary).toMatchObject({
      totalNodes: 2,
      onlineNodes: 2,
      healthyOnlineNodes: 2,
      staleHeartbeatNodes: 0,
      offlineNodes: 0,
      overloadedNodes: 0,
      saturatedNodes: 0,
      totalOccupiedSlots: 3,
      totalCapacitySlots: 20,
      clusterUtilizationPct: 15,
      scannedTasks: 1,
      spofTaskCount: 0,
      rebalanceTargetCount: 2,
    });
    expect(result.spofTasks).toEqual([]);
    // 负载更低的 exec-b 应排在再均衡候选首位
    expect(result.rebalanceTargets.map((t) => t.executorId)).toEqual([
      EXEC_HEALTHY_B,
      EXEC_HEALTHY_A,
    ]);
    expect(result.groupSummaries).toHaveLength(1);
    expect(result.groupSummaries[0]).toMatchObject({
      groupName: "prod-py",
      onlineNodes: 2,
      isSingleNodeGroup: false,
      spofTaskCount: 0,
    });

    // 验证只读参数化 SQL 与软删除过滤
    expect(calls).toHaveLength(2);
    expect(calls[0].sql).toContain('FROM "executors"');
    expect(calls[0].params).toEqual([null, 2000]);
    expect(calls[1].sql).toContain('t."deletedAt" IS NULL');
    expect(calls[1].params).toEqual([["active"], null, 5000]);
  });

  it("classifies offline, stale heartbeat, aging warning, broadcast/pull slots and overload watermarks accurately", async () => {
    const { dataSource } = makeFakeDataSource({
      executors: [
        makeExecutorRow({
          id: EXEC_OFFLINE,
          appName: "exec-offline",
          status: "offline",
          offlineReason: "stale_timeout",
          lastHeartbeat: secondsAgo(600),
          runningTaskCount: 0,
        }),
        makeExecutorRow({
          id: EXEC_STALE,
          appName: "exec-stale-by-miss",
          status: "online",
          consecutiveHeartbeatMisses: 1,
          lastHeartbeat: secondsAgo(40),
          runningTaskCount: 2,
          maxConcurrentTasks: 10,
        }),
        makeExecutorRow({
          id: EXEC_OVERLOADED,
          appName: "exec-saturated",
          status: "online",
          lastHeartbeat: secondsAgo(12),
          dispatchMode: "pull",
          runningTaskCount: 8,
          reservedSlots: 2,
          broadcastReservedCount: 2,
          maxConcurrentTasks: 10,
          cpuUsage: 60,
          memUsage: 50,
        }),
        makeExecutorRow({
          id: EXEC_HEALTHY_A,
          appName: "exec-aging-warn",
          status: "online",
          lastHeartbeat: secondsAgo(60), // >= 54s (60% of 90s), < 90s
          runningTaskCount: 1,
          maxConcurrentTasks: 10,
          cpuUsage: 20,
          memUsage: 20,
        }),
        makeExecutorRow({
          id: EXEC_HEALTHY_B,
          appName: "exec-unlimited",
          status: "online",
          lastHeartbeat: secondsAgo(5),
          runningTaskCount: 3,
          maxConcurrentTasks: null,
          cpuUsage: 10,
          memUsage: 15,
        }),
      ],
      tasks: [],
    });

    const service = new ExecutorCapacityService(dataSource);
    const result = await service.getClusterCapacityHealth({}, NOW);

    const byId = new Map(result.nodes.map((n) => [n.executorId, n]));

    expect(byId.get(EXEC_OFFLINE)).toMatchObject({
      livenessState: "offline",
      watermarkState: "offline",
      offlineReason: "stale_timeout",
      isHealthyCandidate: false,
    });

    expect(byId.get(EXEC_STALE)).toMatchObject({
      livenessState: "stale_heartbeat",
      watermarkState: "stale",
      heartbeatAgingWarning: true,
      consecutiveHeartbeatMisses: 1,
      isHealthyCandidate: false,
    });

    // occupiedSlots = 8 + 2 = 10/10 -> saturated; actualRunningTasks = 8 - 2 = 6
    expect(byId.get(EXEC_OVERLOADED)).toMatchObject({
      livenessState: "online",
      watermarkState: "saturated",
      occupiedSlots: 10,
      actualRunningTasks: 6,
      availableSlots: 0,
      slotUtilizationPct: 100,
      isOverloaded: true,
      isHealthyCandidate: false,
    });

    expect(byId.get(EXEC_HEALTHY_A)).toMatchObject({
      livenessState: "online",
      heartbeatAgingWarning: true,
      watermarkState: "elevated",
      isHealthyCandidate: true,
    });

    expect(byId.get(EXEC_HEALTHY_B)).toMatchObject({
      livenessState: "online",
      watermarkState: "normal",
      maxConcurrentTasks: null,
      availableSlots: null,
      slotUtilizationPct: null,
      isHealthyCandidate: true,
    });

    expect(result.summary).toMatchObject({
      totalNodes: 5,
      onlineNodes: 4,
      healthyOnlineNodes: 2,
      staleHeartbeatNodes: 1,
      offlineNodes: 1,
      overloadedNodes: 1,
      saturatedNodes: 1,
      unlimitedCapacityNodes: 1,
    });
    expect(result.healthLevel).toBe("degraded");
  });

  it("detects SPOF tasks bound to offline, missing, stale, overloaded single nodes and single-node pools with smart rebalance targets", async () => {
    const { dataSource } = makeFakeDataSource({
      executors: [
        makeExecutorRow({
          id: EXEC_OFFLINE,
          appName: "exec-dead",
          address: "http://10.0.0.5:8080",
          status: "offline",
          groupName: "prod-py",
          tags: "gpu,cn-east",
          lastHeartbeat: secondsAgo(300),
        }),
        makeExecutorRow({
          id: EXEC_OVERLOADED,
          appName: "exec-hot",
          address: "http://10.0.0.3:8080",
          status: "online",
          groupName: "prod-py",
          tags: "gpu,cn-east",
          runningTaskCount: 9,
          maxConcurrentTasks: 10, // 90% >= 80% overload threshold
          cpuUsage: 88,
          memUsage: 70,
          lastHeartbeat: secondsAgo(5),
        }),
        makeExecutorRow({
          id: EXEC_STALE,
          appName: "exec-stale",
          address: "http://10.0.0.4:8080",
          status: "online",
          groupName: "prod-py",
          tags: "gpu,cn-east",
          lastHeartbeat: secondsAgo(120), // > 90s stale
        }),
        makeExecutorRow({
          id: EXEC_HEALTHY_A,
          appName: "exec-healthy-same-group",
          address: "http://10.0.0.1:8080",
          status: "online",
          groupName: "prod-py",
          tags: "gpu,cn-east",
          capabilities: "python,shell",
          runningTaskCount: 1,
          maxConcurrentTasks: 10,
          cpuUsage: 15,
          memUsage: 20,
          lastHeartbeat: secondsAgo(6),
        }),
        makeExecutorRow({
          id: EXEC_HEALTHY_B,
          appName: "exec-anti-affinity",
          address: "http://10.0.0.2:8080",
          status: "online",
          groupName: "prod-py",
          tags: "gpu,cn-east,avoid-me",
          capabilities: "python,shell",
          runningTaskCount: 0,
          maxConcurrentTasks: 10,
          cpuUsage: 5,
          memUsage: 10,
          lastHeartbeat: secondsAgo(4),
        }),
        makeExecutorRow({
          id: EXEC_FALLBACK_OTHER_GROUP,
          appName: "exec-other-group-node",
          address: "http://10.0.0.6:8080",
          status: "online",
          groupName: "staging-py",
          tags: "cn-west",
          capabilities: "python,node",
          runningTaskCount: 0,
          maxConcurrentTasks: 10,
          cpuUsage: 10,
          memUsage: 10,
          lastHeartbeat: secondsAgo(5),
        }),
      ],
      tasks: [
        // 1. Pinned to offline node (critical) with anti-affinity tag
        makeTaskRow({
          id: TASK_1,
          name: "pinned-offline-task",
          priority: "critical",
          executorId: EXEC_OFFLINE,
          executorGroup: "prod-py",
          executorTags: "gpu",
          executorAntiAffinityTags: "avoid-me",
        }),
        // 2. Pinned to deleted/missing node (critical)
        makeTaskRow({
          id: TASK_2,
          name: "pinned-missing-task",
          priority: "high",
          executorId: EXEC_MISSING,
          executorGroup: "prod-py",
        }),
        // 3. Pinned to overloaded node (high)
        makeTaskRow({
          id: TASK_3,
          name: "pinned-overloaded-task",
          priority: "high",
          executorId: EXEC_OVERLOADED,
          executorGroup: "prod-py",
          executorTags: "gpu",
        }),
        // 4. Pinned to stale node (high)
        makeTaskRow({
          id: TASK_4,
          name: "pinned-stale-task",
          priority: "normal",
          executorId: EXEC_STALE,
          executorGroup: "prod-py",
        }),
        // 5. Bound by executorAppName to nonexistent appName (critical)
        makeTaskRow({
          id: TASK_5,
          name: "appname-missing-task",
          priority: "normal",
          executorAppName: "ghost-executor",
          executorGroup: null,
        }),
        // 6. Routing pool with 0 online matching nodes (critical)
        makeTaskRow({
          id: TASK_6,
          name: "orphan-pool-task",
          priority: "high",
          executorGroup: "isolated-group",
          executorTags: "special-hw",
        }),
        // 7. Routing pool with only 1 healthy node (medium, runtime=node only matches EXEC_FALLBACK_OTHER_GROUP)
        makeTaskRow({
          id: TASK_7,
          name: "single-node-runtime-pool",
          priority: "normal",
          runtime: "node",
          executorGroup: null,
        }),
      ],
    });

    const service = new ExecutorCapacityService(dataSource);
    const result = await service.getClusterCapacityHealth({}, NOW);

    expect(result.healthLevel).toBe("critical");
    expect(result.summary.spofTaskCount).toBe(7);
    expect(result.summary.criticalSpofCount).toBe(4);
    expect(result.summary.highSpofCount).toBe(2);
    expect(result.summary.mediumSpofCount).toBe(1);

    const riskById = new Map(result.spofTasks.map((t) => [t.taskId, t]));

    // TASK_1: pinned to offline, excludes avoid-me (EXEC_HEALTHY_B), prefers same-group exact_match over other-group fallback
    const risk1 = riskById.get(TASK_1)!;
    expect(risk1.severity).toBe("critical");
    expect(risk1.riskReason).toBe("pinned_node_offline");
    expect(risk1.boundNode?.executorId).toBe(EXEC_OFFLINE);
    expect(risk1.recommendedTargets.map((r) => r.executorId)).toEqual([
      EXEC_HEALTHY_A,
      EXEC_FALLBACK_OTHER_GROUP,
    ]);
    expect(risk1.recommendedTargets[0].matchQuality).toBe("exact_match");
    expect(risk1.recommendedTargets[1].matchQuality).toBe("runtime_fallback");

    // TASK_2: missing executor
    expect(riskById.get(TASK_2)).toMatchObject({
      severity: "critical",
      riskReason: "pinned_node_missing",
      boundNode: null,
    });

    // TASK_3: overloaded node, must NOT recommend itself
    const risk3 = riskById.get(TASK_3)!;
    expect(risk3.severity).toBe("high");
    expect(risk3.riskReason).toBe("pinned_node_overloaded");
    expect(
      risk3.recommendedTargets.some((r) => r.executorId === EXEC_OVERLOADED),
    ).toBe(false);
    expect(risk3.recommendedTargets[0].executorId).toBe(EXEC_HEALTHY_B);
    expect(risk3.recommendedTargets[0].matchQuality).toBe("exact_match");

    // TASK_4: stale node
    expect(riskById.get(TASK_4)).toMatchObject({
      severity: "high",
      riskReason: "pinned_node_stale",
    });

    // TASK_5: appName missing
    expect(riskById.get(TASK_5)).toMatchObject({
      bindingType: "pinned_app_name",
      severity: "critical",
      riskReason: "app_name_no_target",
    });

    // TASK_6: routing pool with no online nodes
    expect(riskById.get(TASK_6)).toMatchObject({
      bindingType: "routing_pool",
      severity: "critical",
      riskReason: "pool_no_online_nodes",
      onlineMatchingNodes: 0,
    });

    // TASK_7: single healthy node for runtime=node
    const risk7 = riskById.get(TASK_7)!;
    expect(risk7).toMatchObject({
      bindingType: "routing_pool",
      severity: "medium",
      riskReason: "single_node_pool",
      healthyMatchingNodes: 1,
    });
    // 没有其它支持 node 运行时的健康节点
    expect(risk7.recommendedTargets).toEqual([]);

    // 校验节点回填的 pinnedTaskCount
    const nodeById = new Map(result.nodes.map((n) => [n.executorId, n]));
    expect(nodeById.get(EXEC_OFFLINE)?.pinnedTaskCount).toBe(1);
    expect(nodeById.get(EXEC_OVERLOADED)?.pinnedTaskCount).toBe(1);
  });

  it("supports groupName filtering and includePausedTasks option via parameterized queries", async () => {
    const { dataSource, calls } = makeFakeDataSource({
      executors: [
        makeExecutorRow({
          id: EXEC_HEALTHY_A,
          groupName: "gpu-pool",
          status: "online",
        }),
      ],
      tasks: [
        makeTaskRow({
          id: TASK_1,
          name: "paused-gpu-pin",
          status: "paused",
          executorId: EXEC_HEALTHY_A,
          executorGroup: null,
        }),
        makeTaskRow({
          id: TASK_2,
          name: "other-group-pin",
          status: "active",
          executorId: EXEC_OFFLINE, // not in gpu-pool executors
          executorGroup: null,
        }),
      ],
    });

    const service = new ExecutorCapacityService(dataSource);
    const result = await service.getClusterCapacityHealth(
      {
        groupName: "gpu-pool",
        includePausedTasks: true,
        staleHeartbeatSec: 60,
        overloadThresholdPct: 75,
        highWatermarkPct: 60,
      },
      NOW,
    );

    expect(calls[0].params).toEqual(["gpu-pool", 2000]);
    expect(calls[1].params).toEqual([["active", "paused"], "gpu-pool", 5000]);
    expect(result.thresholds).toEqual({
      staleHeartbeatSec: 60,
      agingWarnSec: 36,
      highWatermarkPct: 60,
      overloadThresholdPct: 75,
      groupName: "gpu-pool",
      includePausedTasks: true,
    });
    // TASK_2 钉定在不在 gpu-pool 的节点且未声明 executorGroup，应被作用域过滤排除
    expect(result.summary.scannedTasks).toBe(1);
    expect(result.spofTasks).toHaveLength(1);
    expect(result.spofTasks[0].taskId).toBe(TASK_1);
  });

  it("degrades fail-open when executors or tasks query fails without emitting false SPOFs", async () => {
    const execFailDb = makeFakeDataSource({
      executors: new Error("connection reset"),
      tasks: [
        makeTaskRow({
          id: TASK_1,
          executorId: EXEC_OFFLINE,
        }),
      ],
    });
    const service1 = new ExecutorCapacityService(execFailDb.dataSource);
    const res1 = await service1.getClusterCapacityHealth({}, NOW);

    expect(res1.degradedSections).toEqual(["executors"]);
    expect(res1.healthLevel).toBe("degraded");
    expect(res1.nodes).toEqual([]);
    // executors 降级时不得把任务误判为 pinned_node_missing
    expect(res1.spofTasks).toEqual([]);

    const taskFailDb = makeFakeDataSource({
      executors: [makeExecutorRow({ id: EXEC_HEALTHY_A })],
      tasks: new Error("tasks table timeout"),
    });
    const service2 = new ExecutorCapacityService(taskFailDb.dataSource);
    const res2 = await service2.getClusterCapacityHealth({}, NOW);

    expect(res2.degradedSections).toEqual(["tasks"]);
    expect(res2.healthLevel).toBe("degraded");
    expect(res2.nodes).toHaveLength(1);
    expect(res2.spofTasks).toEqual([]);
  });
});

describe("ExecutorCapacityController & Query DTO", () => {
  it("declares route GET executors/capacity/health with JwtAuthGuard and ADMIN role", async () => {
    const controllerPath = Reflect.getMetadata(
      PATH_METADATA,
      ExecutorCapacityController,
    );
    const methodPath = Reflect.getMetadata(
      PATH_METADATA,
      ExecutorCapacityController.prototype.getCapacityHealth,
    );
    const guards = Reflect.getMetadata(
      GUARDS_METADATA,
      ExecutorCapacityController,
    );
    const roles = Reflect.getMetadata(ROLES_KEY, ExecutorCapacityController);

    expect(controllerPath).toBe("executors/capacity");
    expect(methodPath).toBe("health");
    expect(guards).toEqual([JwtAuthGuard]);
    expect(roles).toEqual([UserRole.ADMIN]);

    const mockResult = { healthLevel: "healthy", healthScore: 100 };
    const mockService = {
      getClusterCapacityHealth: jest.fn().mockResolvedValue(mockResult),
    } as unknown as ExecutorCapacityService;
    const controller = new ExecutorCapacityController(mockService);

    const query: ExecutorCapacityHealthQueryDto = {
      staleHeartbeatSec: 120,
      groupName: "prod-py",
    };
    const out = await controller.getCapacityHealth(query);
    expect(out).toBe(mockResult);
    expect(mockService.getClusterCapacityHealth).toHaveBeenCalledWith(query);
  });

  it("validates and transforms query parameters cleanly", async () => {
    const valid = plainToInstance(ExecutorCapacityHealthQueryDto, {
      staleHeartbeatSec: "120",
      overloadThresholdPct: "85",
      highWatermarkPct: "70",
      groupName: "  prod-py  ",
      includePausedTasks: "true",
    });
    const validErrors = await validate(valid);
    expect(validErrors).toHaveLength(0);
    expect(valid.staleHeartbeatSec).toBe(120);
    expect(valid.overloadThresholdPct).toBe(85);
    expect(valid.highWatermarkPct).toBe(70);
    expect(valid.groupName).toBe("prod-py");
    expect(valid.includePausedTasks).toBe(true);

    const invalid = plainToInstance(ExecutorCapacityHealthQueryDto, {
      staleHeartbeatSec: "5",
      overloadThresholdPct: "150",
    });
    const invalidErrors = await validate(invalid);
    expect(invalidErrors.length).toBeGreaterThanOrEqual(2);
  });
});

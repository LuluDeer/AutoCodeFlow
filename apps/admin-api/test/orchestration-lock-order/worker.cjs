#!/usr/bin/env node
/**
 * 编排锁序压测的**真实 OS 子进程**。
 *
 * 用法：node worker.cjs <schema> <appName>
 *
 * 每个子进程自己加载 TypeORM + 真实 TS 服务（ts-node transpile-only），持独立
 * PG 连接池，经 stdin 接收 JSON 行命令、stdout 回 `@@RESULT@@`：
 *   - resumeRun  直接调 OrchestrationInterventionService.resumeRun（run 级批量 resume）
 *   - pause      直接调 OrchestrationInterventionService.pause（节点级暂停）
 *   - start      直接调 NodeRuntimeService.start（节点派发/启动）
 *
 * 确定性屏障：命令带 barrierKey=[k1,k2] 时，子进程先在一个独立 pg 连接上
 * `pg_advisory_lock_shared(k1,k2)` 阻塞；测试侧持排他锁，待全部子进程出现在
 * pg_locks 的等待队列后释放，多个进程同一时刻进入临界区。
 *
 * 错误序列化必须带 **PG SQLSTATE**（driverError.code）：死锁（40P01）与唯一冲突
 * （23505）是这条压测要抓的判据，不能被 AppError 的 errorCode 遮掉。
 */
"use strict";

const path = require("node:path");
const readline = require("node:readline");

const [schemaArg, appNameArg] = process.argv.slice(2);
const schema = String(schemaArg || "");
const appName = String(appNameArg || "lockorder_worker");
if (!/^[a-z0-9_]+$/.test(schema)) {
  console.error(`worker: invalid schema ${JSON.stringify(schema)}`);
  process.exit(2);
}

require("ts-node").register({
  transpileOnly: true,
  project: path.resolve(__dirname, "../../tsconfig.json"),
  compilerOptions: {
    rootDir: path.resolve(__dirname, "../../src"),
    declaration: false,
    sourceMap: false,
    incremental: false,
  },
});
require("reflect-metadata");

const { Client } = require("pg");
const { DataSource } = require("typeorm");
const {
  OrchestrationInterventionService,
} = require("../../src/modules/orchestration/intervention/orchestration-intervention.service.ts");
const {
  NodeRuntimeService,
} = require("../../src/modules/orchestration/dispatch/node-runtime.service.ts");
const {
  EmployeeBudgetService,
} = require("../../src/modules/employee/budget/employee-budget.service.ts");
const {
  EmployeeLeaseService,
} = require("../../src/modules/employee/lease/employee-lease.service.ts");
const entityDir = "../../src/modules/orchestration/entities";
const {
  OrchestrationGraph,
} = require(`${entityDir}/orchestration-graph.entity.ts`);
const {
  OrchestrationNode,
} = require(`${entityDir}/orchestration-node.entity.ts`);
const {
  OrchestrationEdge,
} = require(`${entityDir}/orchestration-edge.entity.ts`);
const { OrchestrationRun } = require(`${entityDir}/orchestration-run.entity.ts`);
const {
  OrchestrationNodeRun,
} = require(`${entityDir}/orchestration-node-run.entity.ts`);
const { EmployeeNode } = require(`${entityDir}/employee-node.entity.ts`);
const { AgentRun } = require(`${entityDir}/agent-run.entity.ts`);
const { AgentCheckpoint } = require(`${entityDir}/agent-checkpoint.entity.ts`);
const {
  MergeDecision,
} = require(`${entityDir}/merge-decision.entity.ts`);
const {
  OrchestrationIntervention,
} = require(`${entityDir}/orchestration-intervention.entity.ts`);
const {
  OrchestrationTraceSpan,
} = require(`${entityDir}/orchestration-trace-span.entity.ts`);

function emit(prefix, value) {
  process.stdout.write(`${prefix} ${JSON.stringify(value)}\n`);
}

function serializeError(error) {
  const driver = (error && error.driverError) || {};
  return {
    name: error && error.name ? error.name : "Error",
    message: error && error.message ? error.message : String(error),
    errorCode: error && error.errorCode ? error.errorCode : null,
    status:
      error && typeof error.getStatus === "function" ? error.getStatus() : null,
    params: error && error.params ? error.params : null,
    // 判据面：PG SQLSTATE（40P01 死锁 / 23505 唯一冲突 / 40001 串行化失败）。
    pgCode: driver.code || (error && error.code) || null,
    pgDetail: driver.detail || null,
    pgConstraint: driver.constraint || null,
  };
}

async function main() {
  const cfg = {
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT || 5432),
    username: process.env.DB_USERNAME,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_DATABASE,
  };
  const ds = new DataSource({
    type: "postgres",
    host: cfg.host,
    port: cfg.port,
    username: cfg.username,
    password: cfg.password,
    database: cfg.database,
    entities: [
      OrchestrationGraph,
      OrchestrationNode,
      OrchestrationEdge,
      OrchestrationRun,
      OrchestrationNodeRun,
      EmployeeNode,
      AgentRun,
      AgentCheckpoint,
      MergeDecision,
      OrchestrationIntervention,
      OrchestrationTraceSpan,
    ],
    synchronize: false,
    installExtensions: false,
    extra: {
      max: 4,
      application_name: appName,
      options: `-c search_path=${schema},public`,
    },
  });
  await ds.initialize();

  const barrierClient = new Client({
    host: cfg.host,
    port: cfg.port,
    user: cfg.username,
    password: cfg.password,
    database: cfg.database,
    application_name: `${appName}_barrier`,
  });
  await barrierClient.connect();

  const budget = new EmployeeBudgetService(ds);
  const leases = new EmployeeLeaseService(ds);
  const interventions = new OrchestrationInterventionService(ds, leases, budget);
  const runtime = new NodeRuntimeService(ds, leases, null);

  const ACTOR = { userId: 991, role: "admin", username: "lockorder-worker" };

  async function execute(cmd) {
    if (cmd.op === "resumeRun") {
      return interventions.resumeRun({
        runId: cmd.runId,
        reason: cmd.reason || "lock-order resumeRun",
        idempotencyKey: cmd.idempotencyKey,
        actor: cmd.actor || ACTOR,
      });
    }
    if (cmd.op === "pause") {
      return interventions.pause({
        runId: cmd.runId,
        nodeRunId: cmd.nodeRunId,
        reason: cmd.reason || "lock-order pause",
        idempotencyKey: cmd.idempotencyKey,
        actor: cmd.actor || ACTOR,
      });
    }
    if (cmd.op === "start") {
      return runtime.start(cmd.nodeRunId, {
        workItemId: cmd.workItemId,
        employeeId: cmd.employeeId,
        policyVersion: cmd.policyVersion,
      });
    }
    throw new Error(`unknown op: ${String(cmd.op)}`);
  }

  async function handleLine(line) {
    if (!line.trim()) return;
    let cmd;
    try {
      cmd = JSON.parse(line);
    } catch (error) {
      console.error(`worker: invalid json command: ${line}`);
      return;
    }
    if (cmd.op === "quit") {
      emit("@@RESULT@@", {
        id: cmd.id,
        pid: process.pid,
        ok: true,
        result: { closing: true },
      });
      await cleanup();
      process.exit(0);
      return;
    }
    let barrierGoAt = null;
    try {
      if (Array.isArray(cmd.barrierKey) && cmd.barrierKey.length === 2) {
        emit("@@EVENT@@", {
          type: "barrier-wait",
          id: cmd.id,
          pid: process.pid,
          at: Date.now(),
        });
        await barrierClient.query(
          "SELECT pg_advisory_lock_shared($1::int, $2::int)",
          cmd.barrierKey,
        );
        await barrierClient.query(
          "SELECT pg_advisory_unlock_shared($1::int, $2::int)",
          cmd.barrierKey,
        );
        barrierGoAt = Date.now();
        emit("@@EVENT@@", {
          type: "barrier-go",
          id: cmd.id,
          pid: process.pid,
          at: barrierGoAt,
        });
      }
      const result = await execute(cmd);
      emit("@@RESULT@@", {
        id: cmd.id,
        pid: process.pid,
        ok: true,
        result,
        barrierGoAt,
      });
    } catch (error) {
      emit("@@RESULT@@", {
        id: cmd.id,
        pid: process.pid,
        ok: false,
        error: serializeError(error),
        barrierGoAt,
      });
    }
  }

  let cleanupStarted = false;
  async function cleanup() {
    if (cleanupStarted) return;
    cleanupStarted = true;
    try {
      await barrierClient.end();
    } catch (_ignored) {
      // ignore
    }
    try {
      if (ds.isInitialized) await ds.destroy();
    } catch (_ignored) {
      // ignore
    }
  }

  const rl = readline.createInterface({
    input: process.stdin,
    crlfDelay: Infinity,
  });
  let chain = Promise.resolve();
  rl.on("line", (line) => {
    chain = chain.then(() => handleLine(line)).catch((error) => {
      console.error(
        `worker line handler failed: ${error && error.stack ? error.stack : error}`,
      );
    });
  });
  process.on("SIGTERM", () => {
    cleanup().finally(() => process.exit(0));
  });
  process.on("SIGINT", () => {
    cleanup().finally(() => process.exit(0));
  });

  emit("@@READY@@", { pid: process.pid, appName, schema });
}

main().catch(async (error) => {
  console.error(error && error.stack ? error.stack : String(error));
  process.exit(1);
});

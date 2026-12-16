#!/usr/bin/env node
/**
 * 真 kill -9 韧性测试的**真实 OS 子进程**。
 *
 * 用法：node worker.cjs <mode> '<json payload>'
 *   - interrupted-tx        BEGIN → INSERT agent_checkpoint(seq) → UPDATE node_run.checkpoint_seq
 *                           → 打印 WORKER_READY → sleep（等测试侧 child.kill('SIGKILL')）
 *   - committed-then-sleep  同上但 COMMIT 后打印 WORKER_READY → sleep（等 SIGKILL）
 *   - interrupted-tx-exit   同 interrupted-tx，但打印后正常退出（反假绿对照）
 *   - committed-then-exit   同 committed-then-sleep，但提交后正常退出（反假绿对照）
 *
 * 只用 pg 直连真库（DB_HOST/DB_PORT/DB_USERNAME/DB_PASSWORD/DB_DATABASE + payload.schema），
 * 不 import 任何业务 TypeScript，也不走 Nest 依赖注入——就是另一种进程视角。
 */
"use strict";

const { randomUUID } = require("node:crypto");
const { Client } = require("pg");

const [mode, payloadRaw] = process.argv.slice(2);
const payload = JSON.parse(payloadRaw || "{}");

const schema = String(payload.schema || "");
if (!/^[a-z0-9_]+$/.test(schema)) {
  console.error(`worker: invalid schema ${JSON.stringify(schema)}`);
  process.exit(2);
}

function emit(prefix, value) {
  process.stdout.write(`${prefix} ${JSON.stringify(value)}\n`);
}

function sleepForever() {
  return new Promise(() => {
    setInterval(() => {}, 60_000);
  });
}

async function connect() {
  const client = new Client({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT || 5432),
    user: process.env.DB_USERNAME,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_DATABASE,
  });
  await client.connect();
  await client.query(`SET search_path TO "${schema}", public`);
  return client;
}

function args() {
  return [payload.nodeRunId, payload.attempt, payload.seq];
}

async function writeCheckpoint(client) {
  await client.query(
    `INSERT INTO "agent_checkpoint"
       ("id", "run_id", "node_run_id", "seq", "attempt", "kind", "cursor",
        "event_seq", "lease_fencing_token", "budget_reserved_ru")
     VALUES ($1::uuid, $2::uuid, $3::uuid, $4::int, $5::int, $6, $7::jsonb,
             $8::int, $9::bigint, $10::numeric)
     RETURNING "id"`,
    [
      randomUUID(),
      payload.agentRunId,
      payload.nodeRunId,
      payload.seq,
      payload.attempt,
      payload.kind,
      JSON.stringify(payload.cursor),
      payload.eventSeq === undefined ? null : payload.eventSeq,
      String(payload.fencingToken),
      payload.budgetReservedRu === undefined ? null : payload.budgetReservedRu,
    ],
  );
  await client.query(
    `UPDATE "orchestration_node_run"
        SET "checkpoint_seq" = $2::int
      WHERE "id" = $1::uuid AND "checkpoint_seq" < $2::int`,
    [payload.nodeRunId, payload.seq],
  );
}

async function readView(client) {
  const [nodeRunId, attempt, seq] = args();
  const result = await client.query(
    `SELECT
       (SELECT count(*)::int FROM "agent_checkpoint"
         WHERE "node_run_id" = $1::uuid AND "attempt" = $2::int AND "seq" = $3::int) AS "checkpoint_rows",
       (SELECT "checkpoint_seq" FROM "orchestration_node_run" WHERE "id" = $1::uuid) AS "checkpoint_seq",
       (SELECT COALESCE(MAX("seq"), 0)::int FROM "agent_checkpoint"
         WHERE "node_run_id" = $1::uuid AND "attempt" = $2::int) AS "max_seq"`,
    [nodeRunId, attempt, seq],
  );
  const row = result.rows[0] || {};
  return {
    checkpointRows: Number(row.checkpoint_rows || 0),
    checkpointSeq: Number(row.checkpoint_seq || 0),
    maxSeq: Number(row.max_seq || 0),
  };
}

async function main() {
  const client = await connect();
  try {
    if (mode === "interrupted-tx" || mode === "interrupted-tx-exit") {
      await client.query("BEGIN");
      await writeCheckpoint(client);
      const view = await readView(client);
      emit("WORKER_READY", {
        mode,
        pid: process.pid,
        inTransaction: view,
      });
      if (mode === "interrupted-tx-exit") {
        // 反假绿对照：不 COMMIT，正常断开→PG 仍回滚，DB 结果与 SIGKILL 完全相同；
        // 唯一区别是退出凭据 code=0 / signal=null。
        await client.end();
        return;
      }
      await sleepForever();
      return;
    }

    if (mode === "committed-then-sleep" || mode === "committed-then-exit") {
      await client.query("BEGIN");
      await writeCheckpoint(client);
      await client.query("COMMIT");
      const view = await readView(client);
      emit("WORKER_READY", {
        mode,
        pid: process.pid,
        committed: view,
      });
      if (mode === "committed-then-exit") {
        await client.end();
        return;
      }
      await sleepForever();
      return;
    }

    throw new Error(`unknown mode: ${mode}`);
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch (_ignored) {
      // connection may already be closed
    }
    console.error(
      `worker ${mode} failed: ${error && error.stack ? error.stack : error}`,
    );
    process.exitCode = 1;
    try {
      await client.end();
    } catch (_ignored) {
      // ignore
    }
  }
}

main().catch((error) => {
  console.error(error && error.stack ? error.stack : String(error));
  process.exit(1);
});

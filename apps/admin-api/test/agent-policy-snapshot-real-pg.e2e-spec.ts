/**
 * R291 · agent.policy DB 开关 → 同步策略快照 → boundary 判定/指纹（真实 PG +
 * 真 Nest 服务集成，AGENTS §4.4 第 3 级）。
 *
 * 覆盖：
 * ① 预热读真 system_configs 行，DB true/false 覆盖 env，boundary.check 由
 *    ALLOW 变 NEED_APPROVAL；指纹来自同一份快照；
 * ② 经 SystemConfigService.upsert 真写（本地失效广播汇合点）→ 快照自动刷新 →
 *    boundary.check 回到 ALLOW，缓存 TTL 特意设为 60s 以证明不是 TTL 碰巧过期；
 * ③ 裸 SQL 改库 + 远端 onEvict(key) 回调 → 快照刷新（远端广播路径）；
 * ④ onFlush 全量清空 + 删行 → 逐键回落 env/default（fail-closed），source=env。
 *
 * 隔离：独立 schema `r291aps_<runId>`，自建连接池，只读写自己创建的
 * system_configs / config_history 行，结束 DROP SCHEMA。
 */
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import * as dotenv from "dotenv";
import { DataSource } from "typeorm";
import { ConfigService } from "@nestjs/config";
import { Test, TestingModule } from "@nestjs/testing";
import { TypeOrmModule } from "@nestjs/typeorm";

import { SystemConfigService } from "../src/modules/config/config.service";
import { ConfigCacheSyncService } from "../src/modules/config/config-cache-sync.service";
import type { ConfigCacheSyncHandlers } from "../src/modules/config/config-cache-sync.service";
import { SystemConfig } from "../src/modules/config/entities/system-config.entity";
import { ConfigHistory } from "../src/modules/config/entities/config-history.entity";
import { AgentBoundaryService } from "../src/modules/agent/boundary/agent-boundary.service";
import {
  AGENT_POLICY_KEYS,
  AgentPolicySnapshotService,
} from "../src/modules/agent/boundary/agent-policy-snapshot.service";
import { computeApprovalPolicyFingerprint } from "../src/modules/agent/runtime/agent-approvals.service";
import type { AgentSession } from "../src/modules/agent/entities/agent-session.entity";

jest.setTimeout(180_000);

function pickDbEnv(key: string): string | undefined {
  const fromProcess = process.env[key];
  if (fromProcess) return fromProcess;
  if (process.env.DB_PASSWORD) return undefined;
  const file = path.resolve(__dirname, "../../../.env");
  if (!fs.existsSync(file)) return undefined;
  return dotenv.parse(fs.readFileSync(file))[key];
}

function pickHost(): string {
  const candidate =
    process.env.DB_HOST ??
    (() => {
      const file = path.resolve(__dirname, "../.env");
      if (!fs.existsSync(file)) return undefined;
      return dotenv.parse(fs.readFileSync(file)).DB_HOST;
    })();
  if (!candidate || candidate === "postgres" || candidate === "localhost") {
    return "127.0.0.1";
  }
  return candidate;
}

const DB = {
  host: pickHost(),
  port: Number(pickDbEnv("DB_PORT") ?? 5432),
  username: pickDbEnv("DB_USERNAME") ?? "autoflow",
  password: pickDbEnv("DB_PASSWORD") ?? "",
  database: process.env.E2E_DB_DATABASE ?? "autoflow_test",
};

const RUN = randomUUID().slice(0, 8);
const SCHEMA = `r291aps_${RUN}`;
const KEYS = AGENT_POLICY_KEYS;

let admin: DataSource;
let ds: DataSource;
let moduleRef: TestingModule;
let systemConfig: SystemConfigService;
let snapshot: AgentPolicySnapshotService;
let boundary: AgentBoundaryService;
let cacheHandlers: ConfigCacheSyncHandlers | null = null;

const ENV = {
  [KEYS.writeRequiresApproval]: "false",
  [KEYS.dangerousRequiresApproval]: "false",
  [KEYS.allowDangerous]: "false",
  [KEYS.executableSourceGate]: "false",
};

const chat = () =>
  ({
    id: "s-r291",
    kind: "chat",
    scopeJson: { unrestricted: true },
    status: "running",
  }) as unknown as AgentSession;

const verdict = () =>
  boundary.check(chat(), "trigger_task", { taskId: "t-1" }, 0).kind;

const fingerprintFromBoundary = () =>
  computeApprovalPolicyFingerprint({
    ...boundary.resolveApprovalPolicy(),
    executableSourceGate: boundary.resolveExecutableSourceGate(),
  });

const fingerprintFromSnapshot = () =>
  computeApprovalPolicyFingerprint({
    ...snapshot.getPolicy(),
    executableSourceGate: snapshot.getExecutableSourceGate(),
  });

async function waitFor(predicate: () => boolean, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) {
      throw new Error("等待策略快照刷新超时（失效回调没有生效？）");
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

beforeAll(async () => {
  if (!/_test$/.test(DB.database)) {
    throw new Error(`本 spec 只允许连 *_test 库（实际 ${DB.database}）`);
  }
  admin = await new DataSource({
    type: "postgres",
    host: DB.host,
    port: DB.port,
    username: DB.username,
    password: DB.password,
    database: DB.database,
    entities: [],
    synchronize: false,
    installExtensions: false,
  }).initialize();
  await admin.query(`CREATE SCHEMA "${SCHEMA}"`);

  ds = await new DataSource({
    type: "postgres",
    host: DB.host,
    port: DB.port,
    username: DB.username,
    password: DB.password,
    database: DB.database,
    entities: [],
    synchronize: false,
    installExtensions: false,
    extra: { max: 4, options: `-c search_path=${SCHEMA},public` },
  }).initialize();

  await ds.query(`
    CREATE TABLE "system_configs" (
      "id" SERIAL PRIMARY KEY,
      "key" VARCHAR NOT NULL UNIQUE,
      "value" TEXT,
      "description" VARCHAR,
      "valueType" VARCHAR NOT NULL DEFAULT 'string',
      "isSecret" BOOLEAN NOT NULL DEFAULT false,
      "createdAt" TIMESTAMP NOT NULL DEFAULT now(),
      "updatedAt" TIMESTAMP NOT NULL DEFAULT now()
    )
  `);
  await ds.query(`
    CREATE TABLE "config_history" (
      "id" SERIAL PRIMARY KEY,
      "configKey" VARCHAR NOT NULL,
      "oldValue" TEXT,
      "newValue" TEXT,
      "description" VARCHAR,
      "valueType" VARCHAR,
      "isSecret" BOOLEAN,
      "action" VARCHAR NOT NULL,
      "userId" INT,
      "username" VARCHAR,
      "ipAddress" VARCHAR,
      "createdAt" TIMESTAMP NOT NULL DEFAULT now()
    )
  `);

  // DB 与 env 全部相反：只有快照真读到 DB，boundary 判定才会翻转。
  for (const [key, value] of Object.entries({
    [KEYS.writeRequiresApproval]: "true",
    [KEYS.dangerousRequiresApproval]: "true",
    [KEYS.allowDangerous]: "true",
    [KEYS.executableSourceGate]: "true",
  })) {
    await ds.query(
      `INSERT INTO "system_configs" ("key","value","valueType") VALUES ($1,$2,'boolean')`,
      [key, value],
    );
  }

  const cacheSync = {
    bindHandlers: jest.fn((h: ConfigCacheSyncHandlers) => {
      cacheHandlers = h;
    }),
    publishInvalidate: jest.fn(async () => undefined),
  };

  moduleRef = await Test.createTestingModule({
    imports: [
      TypeOrmModule.forRoot({
        type: "postgres",
        host: DB.host,
        port: DB.port,
        username: DB.username,
        password: DB.password,
        database: DB.database,
        entities: [SystemConfig, ConfigHistory],
        synchronize: false,
        installExtensions: false,
        // 60s：TTL 不可能在用例窗口内过期，判定变化只能来自失效回调。
        extra: {
          max: 4,
          options: `-c search_path=${SCHEMA},public`,
        },
      }),
      TypeOrmModule.forFeature([SystemConfig, ConfigHistory]),
    ],
    providers: [
      SystemConfigService,
      AgentPolicySnapshotService,
      AgentBoundaryService,
      {
        provide: ConfigService,
        useValue: {
          get: (key: string) =>
            key === "systemConfig.cacheTtlMs" ? 60_000 : ENV[key],
        },
      },
      { provide: ConfigCacheSyncService, useValue: cacheSync },
    ],
  }).compile();
  await moduleRef.init(); // snapshot.onModuleInit：订阅 + 异步预热

  systemConfig = moduleRef.get(SystemConfigService, { strict: false });
  snapshot = moduleRef.get(AgentPolicySnapshotService, { strict: false });
  boundary = moduleRef.get(AgentBoundaryService, { strict: false });
  // 复刻 lead 将在 agent.module.ts 挂的那一行（本切片不改 module）。
  boundary.attachPolicySnapshot(snapshot);
  await snapshot.refresh(); // 预热确定性等待
});

afterAll(async () => {
  try {
    await moduleRef?.close();
    if (ds?.isInitialized) await ds.destroy();
    if (admin?.isInitialized) {
      await admin.query(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`);
      await admin.destroy();
    }
  } catch {
    // 清理失败不覆盖用例结论
  }
});

describe("R291 agent.policy DB 开关 → 同步策略快照（真 PG）", () => {
  it("预热读真 DB：DB 覆盖 env，boundary 判定翻转，指纹同源", async () => {
    expect(snapshot.getSnapshot().source).toBe("db");
    expect(boundary.resolveApprovalPolicy()).toEqual({
      writeRequiresApproval: true,
      dangerousRequiresApproval: true,
      allowDangerous: true,
    });
    expect(boundary.resolveExecutableSourceGate()).toBe(true);
    expect(verdict()).toBe("NEED_APPROVAL");
    expect(fingerprintFromBoundary()).toBe(fingerprintFromSnapshot());
  });

  it("真 SystemConfigService.upsert（本地写汇合点）→ 快照自动刷新 → ALLOW + 指纹一致", async () => {
    const before = fingerprintFromBoundary();
    await systemConfig.upsert({
      key: KEYS.writeRequiresApproval,
      value: "false",
    });

    await waitFor(() => verdict() === "ALLOW");
    expect(snapshot.getPolicy().writeRequiresApproval).toBe(false);
    expect(fingerprintFromBoundary()).not.toBe(before);
    expect(fingerprintFromBoundary()).toBe(fingerprintFromSnapshot());
  });

  it("裸 SQL 改库 + 远端 onEvict(key)：快照刷新，判定回到 NEED_APPROVAL", async () => {
    await ds.query(
      `UPDATE "system_configs" SET "value"='true' WHERE "key"=$1`,
      [KEYS.writeRequiresApproval],
    );
    // 先证明确实没走 TTL：缓存 TTL=60s，回调前快照仍是旧值。
    expect(verdict()).toBe("ALLOW");
    cacheHandlers?.onEvict(KEYS.writeRequiresApproval);

    await waitFor(() => verdict() === "NEED_APPROVAL");
    expect(fingerprintFromBoundary()).toBe(fingerprintFromSnapshot());
  });

  it("onFlush + 删行：逐键回落 env/default（fail-closed），source=env", async () => {
    await ds.query(`DELETE FROM "system_configs"`);
    cacheHandlers?.onFlush();

    await waitFor(() => snapshot.getSnapshot().source === "env");
    expect(snapshot.getPolicy()).toEqual({
      writeRequiresApproval: false,
      dangerousRequiresApproval: false,
      allowDangerous: false,
    });
    expect(snapshot.getExecutableSourceGate()).toBe(false);
    expect(verdict()).toBe("ALLOW");
    expect(fingerprintFromBoundary()).toBe(fingerprintFromSnapshot());
  });
});

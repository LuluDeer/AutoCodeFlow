/**
 * P2-A · 业务对象 + 工作项 —— **真实 PG 进程内集成**（AGENTS §4.4 第 3 级）。
 *
 * 验收任务书 §6 前四行：
 *  (a) 20 并发 PATCH 同一 expectedVersion → 1 成功 / 19 × 409，最终 version +1；
 *  (b) 20 次递增版本写全部成功，最终 version +20，updatedAt 单调；
 *  (c) 同 dedupeKey 并发创建 10 次 → 只有 1 行，9 个 deduped=true；
 *  (d) blocked 缺 slaAt → 400 WORK_ITEM_SLA_REQUIRED，不落库（DB CHECK 也拒绝）。
 *
 * 隔离：独立 schema `objects_<runId>`，所有连接 `search_path=<schema>,public`；
 * 结束 DROP SCHEMA CASCADE。无 DB_HOST 时整组 skip（普通 npm test 不连库）。
 * 本 spec 建 schema 后跑迁移 233 两次（幂等复跑）。
 *
 * 跑法：
 *   cd apps/admin-api && DB_HOST=127.0.0.1 npx --node-options="--experimental-vm-modules" \
 *     jest --config ./test/jest-e2e.json --runInBand business-object-work-item
 */
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import * as dotenv from "dotenv";
import { DataSource, QueryRunner } from "typeorm";

import { CreateCapabilities1790000000103 } from "../../../../migrations/1790000000103-CreateCapabilities";
import { AddCapabilityContentHash1790000000248 } from "../../../../migrations/1790000000248-AddCapabilityContentHash";
import { AddCapabilityAttestation1790000000107 } from "../../../../migrations/1790000000107-AddCapabilityAttestation";
import { AddEmployeeTables1790000000209 } from "../../../../migrations/1790000000209-AddEmployeeTables";
import { AddEmployeeManagerGrade1790000000235 } from "../../../../migrations/1790000000235-AddEmployeeManagerGrade";
import { AddDigitalEmployeePhase1Tables1790000000211 } from "../../../../migrations/1790000000211-AddDigitalEmployeePhase1Tables";
import { CreateAuditAction1790000000212 } from "../../../../migrations/1790000000212-CreateAuditAction";
import { AddThreadSessionCapabilities1790000000213 } from "../../../../migrations/1790000000213-AddThreadSessionCapabilities";
import { AddEmployeeGrantSystemPrincipal1790000000215 } from "../../../../migrations/1790000000215-AddEmployeeGrantSystemPrincipal";
import { AddThreadSystemPrincipal1790000000217 } from "../../../../migrations/1790000000217-AddThreadSystemPrincipal";
import { AddEmployeeClone1790000000231 } from "../../../../migrations/1790000000231-AddEmployeeClone";
import { CreateBusinessObjectWorkItem1790000000233 } from "../../../../migrations/1790000000233-CreateBusinessObjectWorkItem";
import { CreateBudgetAllocation1790000000238 } from "../../../../migrations/1790000000238-CreateBudgetAllocation";
import { AddWorkItemBudgetReservation1790000000240 } from "../../../../migrations/1790000000240-AddWorkItemBudgetReservation";

import { Employee } from "../../entities/employee.entity";
import { EmployeeVersion } from "../../entities/employee-version.entity";
import { EmployeeClone } from "../../entities/employee-clone.entity";
import { BusinessObject } from "../entities/business-object.entity";
import { WorkItem } from "../entities/work-item.entity";
import { BusinessObjectService } from "../business-object.service";
import { WorkItemService } from "../work-item.service";
import { CreateCapabilityVersions1790000000253 } from "../../../../migrations/1790000000253-CreateCapabilityVersions";
import { AddUserDepartmentAndCostSnapshots1790000000378 } from "../../../../migrations/1790000000378-AddUserDepartmentAndCostSnapshots";
import { AddEmployeeAppointmentsAndLifecycle1790000000382 } from "../../../../migrations/1790000000382-AddEmployeeAppointmentsAndLifecycle";
import { AddMemoryEpisodeKind1790000000260 } from "../../../../migrations/1790000000260-AddMemoryEpisodeKind";
import { AddMemoryImportanceAndStatus1790000000288 } from "../../../../migrations/1790000000288-AddMemoryImportanceAndStatus";
import { AddMemoryPendingReviewStatus1790000000291 } from "../../../../migrations/1790000000291-AddMemoryPendingReviewStatus";
import { AddMemoryVitality1790000000341 } from "../../../../migrations/1790000000341-AddMemoryVitality";
import { AddAgentSessionAssignedToUser1790000000376 } from "../../../../migrations/1790000000376-AddAgentSessionAssignedToUser";
import { AddAgentSessionAutoResumeCount1790000000074 } from "../../../../migrations/1790000000074-AddAgentSessionAutoResumeCount";
import { AddAgentContextFoldLedger1790000000086 } from "../../../../migrations/1790000000086-AddAgentContextFoldLedger";
import { AddBacklogReenqueueCount1790000000099 } from "../../../../migrations/1790000000099-AddBacklogReenqueueCount";
import { AddSubagentTimeoutAt1790000000337 } from "../../../../migrations/1790000000337-AddSubagentTimeoutAt";
import { AddAgentSessionTitleMeta1790000000347 } from "../../../../migrations/1790000000347-AddAgentSessionTitleMeta";
import { CreateAgentTurnDeliverables1790000000354 } from "../../../../migrations/1790000000354-CreateAgentTurnDeliverables";
import { AddDeliverableOwnershipAndWorkItemExecution1790000000368 } from "../../../../migrations/1790000000368-AddDeliverableOwnershipAndWorkItemExecution";

jest.setTimeout(180_000);

function readRootEnv(): Record<string, string> {
  // __tests__ → objects → employee → modules → src → admin-api → apps → 仓库根。
  const file = path.resolve(__dirname, "../../../../../../../.env");
  try {
    return fs.existsSync(file) ? dotenv.parse(fs.readFileSync(file)) : {};
  } catch {
    return {};
  }
}
const FILE_ENV = readRootEnv();
function dbPassword(): string {
  const fromProcess = process.env.DB_PASSWORD;
  if (fromProcess && fromProcess !== "test-db-password") return fromProcess;
  return FILE_ENV.DB_PASSWORD ?? fromProcess ?? "";
}
function dbHost(): string {
  const candidate = process.env.DB_HOST ?? FILE_ENV.DB_HOST;
  if (!candidate || candidate === "postgres" || candidate === "localhost") {
    return "127.0.0.1";
  }
  return candidate;
}
const DB = {
  host: dbHost(),
  port: Number(process.env.DB_PORT ?? FILE_ENV.DB_PORT ?? 5432),
  username: process.env.DB_USERNAME ?? FILE_ENV.DB_USERNAME ?? "autoflow",
  password: dbPassword(),
  database: process.env.DB_DATABASE ?? FILE_ENV.DB_DATABASE ?? "autoflow",
};
const HAS_DB = Boolean(process.env.DB_HOST);
const describeWithPg = HAS_DB ? describe : describe.skip;

const RUN = randomUUID().slice(0, 8);
const SCHEMA = `objects_${RUN}`;
const OWNER = 201;
const OWNER2 = 202;

let admin: DataSource;
let ds: DataSource;
let qr: QueryRunner;
let objects: BusinessObjectService;
let workItems: WorkItemService;

const fixtures = {
  employeeId: "",
  versionId: "",
  objectId: "",
  cloneId: "",
  cloneId2: "",
};

async function exec(sql: string, params?: unknown[]): Promise<any[]> {
  return ds.query(sql, params);
}

async function expectAppError(
  promise: Promise<unknown>,
  code: string,
): Promise<any> {
  try {
    await promise;
    throw new Error(`expected ${code}, but promise resolved`);
  } catch (err: any) {
    expect(err?.errorCode).toBe(code);
    return err;
  }
}

beforeAll(async () => {
  if (!HAS_DB) return;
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
    entities: [
      Employee,
      EmployeeVersion,
      EmployeeClone,
      BusinessObject,
      WorkItem,
    ],
    synchronize: false,
    installExtensions: false,
    extra: { max: 4, options: `-c search_path=${SCHEMA},public` },
  }).initialize();
  qr = ds.createQueryRunner();
  await qr.connect();
  await qr.query(`SET search_path TO "${SCHEMA}", public`);

  await qr.query(
    `CREATE TABLE "users" ("id" int PRIMARY KEY, "username" varchar(64) NULL, "email" varchar(128) NULL)`,
  );
  // 211 的外键和 368 的回填依赖：在本 schema 建最小表，避免读写 public 的会话。
  await qr.query(`CREATE TABLE "executors" ("id" uuid PRIMARY KEY)`);
  await qr.query(
    `CREATE TABLE "agent_sessions" ("id" uuid PRIMARY KEY, "contextJson" jsonb, "createdBy" varchar(128))`,
  );
  for (const migration of [
    new CreateCapabilities1790000000103(),
    new AddCapabilityAttestation1790000000107(),
    new AddEmployeeTables1790000000209(),
    new AddEmployeeManagerGrade1790000000235(),
    new AddDigitalEmployeePhase1Tables1790000000211(),
    new CreateAuditAction1790000000212(),
    new AddThreadSessionCapabilities1790000000213(),
    new AddEmployeeGrantSystemPrincipal1790000000215(),
    new AddThreadSystemPrincipal1790000000217(),
    new AddEmployeeClone1790000000231(),
    new CreateBusinessObjectWorkItem1790000000233(),
    new CreateBudgetAllocation1790000000238(),
    new AddWorkItemBudgetReservation1790000000240(),
    new AddCapabilityContentHash1790000000248(),
    new CreateCapabilityVersions1790000000253(),
    new AddUserDepartmentAndCostSnapshots1790000000378(),
    new AddEmployeeAppointmentsAndLifecycle1790000000382(),
    new AddMemoryEpisodeKind1790000000260(),
    new AddMemoryImportanceAndStatus1790000000288(),
    new AddMemoryPendingReviewStatus1790000000291(),
    new AddMemoryVitality1790000000341(),
    new AddAgentSessionAssignedToUser1790000000376(),
    new AddAgentSessionAutoResumeCount1790000000074(),
    new AddAgentContextFoldLedger1790000000086(),
    new AddBacklogReenqueueCount1790000000099(),
    new AddSubagentTimeoutAt1790000000337(),
    new AddAgentSessionTitleMeta1790000000347(),
    new CreateAgentTurnDeliverables1790000000354(),
    new AddDeliverableOwnershipAndWorkItemExecution1790000000368(),
  ]) {
    await migration.up(qr);
  }
  // 幂等复跑（任务书 §2：up/down 可重复执行）。
  await new CreateBusinessObjectWorkItem1790000000233().up(qr);
  await new CreateBusinessObjectWorkItem1790000000233().up(qr);

  await exec(`INSERT INTO "users" ("id","username") VALUES ($1,'p2-owner')`, [
    OWNER,
  ]);
  await exec(`INSERT INTO "users" ("id","username") VALUES ($1,'p2-owner-2')`, [
    OWNER2,
  ]);
  fixtures.employeeId = randomUUID();
  fixtures.versionId = randomUUID();
  await exec(
    `INSERT INTO "employee"
       ("id","project_id","name","title","avatar","current_version_id","status","created_by","published_at")
     VALUES ($1,NULL,'对象小美','运营',NULL,$2,'published','e2e',now())`,
    [fixtures.employeeId, fixtures.versionId],
  );
  await exec(
    `INSERT INTO "employee_version"
       ("id","employee_id","version","persona_prompt","capability_set","memory_policy",
        "trigger_config","approval_policy","changelog","status","published_at")
     VALUES ($1,$2,1,'谨慎的运营助手','[]'::jsonb,'{}'::jsonb,'[]'::jsonb,
             '{}'::jsonb,NULL,'published',now())`,
    [fixtures.versionId, fixtures.employeeId],
  );
  fixtures.cloneId = randomUUID();
  fixtures.cloneId2 = randomUUID();
  await exec(
    `INSERT INTO "employee_clone"
       ("id","employee_id","employee_version_id","owner_user_id","status")
     VALUES ($1,$2,$3,$4,'active'), ($5,$2,$3,$6,'active')`,
    [
      fixtures.cloneId,
      fixtures.employeeId,
      fixtures.versionId,
      OWNER,
      fixtures.cloneId2,
      OWNER2,
    ],
  );

  objects = new BusinessObjectService(ds.getRepository(BusinessObject));
  workItems = new WorkItemService(
    ds.getRepository(WorkItem),
    ds.getRepository(Employee),
    objects,
    ds,
    { emit: jest.fn() } as never,
  );
  const created = await objects.create({
    objectType: "customer",
    externalRef: "C-P2A-001",
    name: "并发验收客户",
    ownerUserId: OWNER,
  });
  fixtures.objectId = created.id;
});

afterAll(async () => {
  if (!HAS_DB) return;
  try {
    if (qr && !qr.isReleased) await qr.release();
    if (ds?.isInitialized) await ds.destroy();
    if (admin?.isInitialized) {
      await admin.query(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`);
    }
  } finally {
    if (admin?.isInitialized) await admin.destroy();
  }
});

describeWithPg("P2-A 业务对象 + 工作项（真实 PG）", () => {
  it("(a) 20 并发同 expectedVersion → 1 成功 / 19 × 409，最终 version+1", async () => {
    const before = await objects.get(fixtures.objectId);
    expect(before.version).toBe(1);

    const results = await Promise.allSettled(
      Array.from({ length: 20 }, (_, i) =>
        objects.update(fixtures.objectId, {
          expectedVersion: before.version,
          name: `并发写-${i}`,
        }),
      ),
    );
    const ok = results.filter(
      (r): r is PromiseFulfilledResult<any> => r.status === "fulfilled",
    );
    const failed = results.filter(
      (r): r is PromiseRejectedResult => r.status === "rejected",
    );
    expect(ok).toHaveLength(1);
    expect(failed).toHaveLength(19);
    for (const failure of failed) {
      expect(failure.reason?.errorCode).toBe(
        "BUSINESS_OBJECT_VERSION_CONFLICT",
      );
      expect(failure.reason?.params?.currentVersion).toBe(before.version + 1);
    }

    const after = await objects.get(fixtures.objectId);
    expect(after.version).toBe(before.version + 1);
    expect(after.name).toBe(ok[0].value.name);
    const raw = await exec(
      `SELECT "version", "name" FROM "business_object" WHERE "id" = $1`,
      [fixtures.objectId],
    );
    expect(raw[0]).toMatchObject({
      version: before.version + 1,
      name: ok[0].value.name,
    });
  });

  it("(b) 20 次递增版本写全部成功，最终 version+20，updatedAt 单调", async () => {
    const before = await objects.get(fixtures.objectId);
    let previous = new Date(before.updatedAt).getTime();

    for (let i = 0; i < 20; i += 1) {
      const updated = await objects.update(fixtures.objectId, {
        expectedVersion: before.version + i,
        name: `递增写-${i}`,
      });
      expect(updated.version).toBe(before.version + i + 1);
      const current = new Date(updated.updatedAt).getTime();
      expect(current).toBeGreaterThanOrEqual(previous);
      previous = current;
    }

    const after = await objects.get(fixtures.objectId);
    expect(after.version).toBe(before.version + 20);
    expect(new Date(after.updatedAt).getTime()).toBeGreaterThanOrEqual(
      new Date(before.updatedAt).getTime(),
    );
    const raw = await exec(
      `SELECT "version" FROM "business_object" WHERE "id" = $1`,
      [fixtures.objectId],
    );
    expect(Number(raw[0].version)).toBe(before.version + 20);
  });

  it("(c) 同 dedupeKey 并发 10 次 → 只有 1 行，9 个 deduped=true", async () => {
    const results = await Promise.all(
      Array.from({ length: 10 }, () =>
        workItems.create({
          employeeId: fixtures.employeeId,
          businessObjectId: fixtures.objectId,
          source: "trigger",
          dedupeKey: "dedupe:concurrent",
          acceptanceCriteria: { done: "客户确认" },
        }),
      ),
    );
    expect(results.filter((r) => !r.deduped)).toHaveLength(1);
    expect(results.filter((r) => r.deduped)).toHaveLength(9);
    expect(new Set(results.map((r) => r.row.id)).size).toBe(1);

    const rows = await exec(
      `SELECT "id", "state" FROM "work_item"
        WHERE "employee_id" = $1 AND "dedupe_key" = $2`,
      [fixtures.employeeId, "dedupe:concurrent"],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].id).toBe(results[0].row.id);
    expect(rows[0].state).toBe("created");
  });

  it("(d) blocked 缺 slaAt → 400 WORK_ITEM_SLA_REQUIRED，不落库；DB CHECK 也拒绝", async () => {
    const created = await workItems.create({
      employeeId: fixtures.employeeId,
      businessObjectId: fixtures.objectId,
      dedupeKey: "dedupe:blocked-no-sla",
    });
    const id = created.row.id;
    // 先走到 running（blocked 的合法前态）。
    await workItems.transition(id, { to: "assigned" });
    await workItems.transition(id, { to: "running" });

    const err = await expectAppError(
      workItems.transition(id, { to: "blocked" }),
      "WORK_ITEM_SLA_REQUIRED",
    );
    expect(err.params).toMatchObject({ workItemId: id, to: "blocked" });

    const rows = await exec(
      `SELECT "state", "sla_at" FROM "work_item" WHERE "id" = $1`,
      [id],
    );
    expect(rows[0]).toMatchObject({ state: "running", sla_at: null });

    // 第二道闸：绕过服务层直接 INSERT 也必须被 chk_work_item_sla 拒绝。
    await expect(
      exec(
        `INSERT INTO "work_item"
           ("employee_id","business_object_id","source","state","sla_at")
         VALUES ($1,$2,'human','blocked',NULL)`,
        [fixtures.employeeId, fixtures.objectId],
      ),
    ).rejects.toMatchObject({
      driverError: expect.objectContaining({ code: "23514" }),
    });
  });

  it("状态机：非法迁移 409、to===from 幂等、blocked + slaAt 可落库", async () => {
    const created = await workItems.create({
      employeeId: fixtures.employeeId,
      businessObjectId: fixtures.objectId,
      dedupeKey: "dedupe:state-machine",
    });
    const id = created.row.id;

    await expectAppError(
      workItems.transition(id, { to: "running" }),
      "WORK_ITEM_STATE_INVALID",
    );

    const assigned = await workItems.transition(id, { to: "assigned" });
    expect(assigned.state).toBe("assigned");
    const idempotent = await workItems.transition(id, { to: "assigned" });
    expect(idempotent.state).toBe("assigned");

    const running = await workItems.transition(id, { to: "running" });
    expect(running.state).toBe("running");
    const blocked = await workItems.transition(id, {
      to: "blocked",
      slaAt: "2099-01-01T00:00:00.000Z",
    });
    expect(blocked.state).toBe("blocked");
    expect(blocked.slaExpired).toBe(false);

    const raw = await exec(
      `SELECT "state", "sla_at" FROM "work_item" WHERE "id" = $1`,
      [id],
    );
    expect(raw[0].state).toBe("blocked");
    expect(raw[0].sla_at).not.toBeNull();
  });

  it("P1.5 读模型：list/get/create 三字段与 DB 真值一致，缺 clone → null", async () => {
    const named = await objects.create({
      objectType: "customer",
      externalRef: `C-P15-${RUN}`,
      name: "P15 读模型对象",
      ownerUserId: OWNER,
    });
    const [withOwnerA, withOwnerB, noClone] = await Promise.all([
      workItems.create({
        employeeId: fixtures.employeeId,
        businessObjectId: named.id,
        cloneId: fixtures.cloneId,
        dedupeKey: `p15:read:a:${RUN}`,
      }),
      workItems.create({
        employeeId: fixtures.employeeId,
        businessObjectId: fixtures.objectId,
        cloneId: fixtures.cloneId2,
        dedupeKey: `p15:read:b:${RUN}`,
      }),
      workItems.create({
        employeeId: fixtures.employeeId,
        businessObjectId: fixtures.objectId,
        dedupeKey: `p15:read:none:${RUN}`,
      }),
    ]);
    const created = [withOwnerA, withOwnerB, noClone];
    const ids = created.map((row) => row.row.id);

    const truth = await exec(
      `SELECT w."id", b."name" AS "businessObjectName",
              e."name" AS "employeeName", u."username" AS "cloneOwnerName"
         FROM "work_item" w
         JOIN "business_object" b ON b."id" = w."business_object_id"
         JOIN "employee" e ON e."id" = w."employee_id"
         LEFT JOIN "employee_clone" c ON c."id" = w."clone_id"
         LEFT JOIN "users" u ON u."id" = c."owner_user_id"
        WHERE w."id" = ANY($1::uuid[])`,
      [ids],
    );
    expect(truth).toHaveLength(3);
    const byId = new Map(truth.map((row) => [row.id, row]));

    // create 响应：三字段来自真实 name / username，而非 id。
    expect(withOwnerA.row).toMatchObject({
      businessObjectName: "P15 读模型对象",
      employeeName: "对象小美",
      cloneOwnerName: "p2-owner",
    });
    expect(withOwnerB.row).toMatchObject({
      employeeName: "对象小美",
      cloneOwnerName: "p2-owner-2",
    });
    expect(noClone.row.cloneOwnerName).toBeNull();

    for (const item of created) {
      const expected = byId.get(item.row.id);
      expect(item.row.businessObjectName).toBe(expected.businessObjectName);
      expect(item.row.employeeName).toBe(expected.employeeName);
      expect(item.row.cloneOwnerName).toBe(expected.cloneOwnerName);

      const detail = await workItems.get(item.row.id);
      expect(detail.businessObjectName).toBe(expected.businessObjectName);
      expect(detail.employeeName).toBe(expected.employeeName);
      expect(detail.cloneOwnerName).toBe(expected.cloneOwnerName);
    }

    const list = await workItems.list({ page: 1, pageSize: 100 });
    for (const item of created) {
      const row = list.data.find((candidate) => candidate.id === item.row.id);
      expect(row).toBeDefined();
      const expected = byId.get(item.row.id);
      expect(row!.businessObjectName).toBe(expected.businessObjectName);
      expect(row!.employeeName).toBe(expected.employeeName);
      expect(row!.cloneOwnerName).toBe(expected.cloneOwnerName);
    }
  });

  it("迁移 233：down×2 / up×2 可重复执行（逆序拆索引/表）", async () => {
    const migration = new CreateBusinessObjectWorkItem1790000000233();
    await migration.down(qr);
    await migration.down(qr);
    await migration.up(qr);
    await migration.up(qr);

    const rows = await exec(
      `SELECT "tablename" FROM "pg_tables"
        WHERE "schemaname" = $1
          AND "tablename" IN ('business_object','work_item')
        ORDER BY "tablename"`,
      [SCHEMA],
    );
    expect(rows.map((r) => r.tablename)).toEqual([
      "business_object",
      "work_item",
    ]);
  });
});

/**
 * 真 PG 进程内集成（验收级别：真实 PG + 真 TypeORM + 真 EmployeeVersionService /
 * EmployeeTriggerService，不是 mock repo）。
 *
 * P2.3：发布落地的 ①新版本 published ②旧版 deprecated ③员工指针/状态 + 触发器
 * 重建必须包在同一次显式事务里，任一步失败整体回滚。本 spec 用真库直接查表断言
 * 回滚结果（不靠「接口返回 500」这类间接推断）：
 *
 *  - 失败注入点：事务内 `syncTriggers`（排在 ③ 之后）。先走真实同步在事务内写
 *    停用旧触发器 + 插入新行，再抛错强制事务 abort。
 *  - 回滚后直查：新版本仍是 `draft`、员工 `status`/`current_version_id` 未变、
 *    原 published 版本仍是 `published`（没被 deprecated）、`employee_trigger`
 *    没有新版本行、`audit_logs` 没有本次发布审计行。
 *  - 成功路径回归：①②③ 生效、触发器重建、审计落库。
 *
 * 门控：与 `config.advisory-lock.real-pg.spec.ts` 同口径——无 `DB_HOST` 自动 skip
 * （普通本地 `npm test` 不执行），提供 DB_HOST 的环境（本地真 PG / CI admin-api
 * job）才真跑。运行方式：
 *   `DB_HOST=127.0.0.1 DB_DATABASE=autoflow npm test -- --runTestsByPath <本文件>`
 *
 * 隔离：所有行用随机 UUID，afterAll 按 id 清理（审计行需 bypass append-only 守卫
 * 事务删除），不污染共用库。
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { randomUUID } from "node:crypto";
import * as dotenv from "dotenv";
import { DataSource, EntityManager, In, Repository } from "typeorm";
import { Employee } from "../entities/employee.entity";
import { EmployeeVersion } from "../entities/employee-version.entity";
import { EmployeeTrigger } from "../entities/employee-trigger.entity";
import { EmployeeGrant } from "../entities/employee-grant.entity";
import { AuditLog } from "../../audit/entities/audit-log.entity";
import { AuditService } from "../../audit/audit.service";
import { EmployeeVersionService } from "../employee-version.service";
import { EmployeeTriggerService } from "../trigger/employee-trigger.service";

function readRootEnv(): Record<string, string> {
  const file = path.resolve(__dirname, "../../../../../../.env");
  try {
    return fs.existsSync(file) ? dotenv.parse(fs.readFileSync(file)) : {};
  } catch {
    return {};
  }
}

const FILE_ENV = readRootEnv();

/** DB_PASSWORD：单测 setupFiles 会注入夹具 "test-db-password"，真 PG 必须用 .env。 */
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

jest.setTimeout(30_000);

const USER = {
  id: 1,
  username: "admin",
  email: "admin@autoflow.local",
  role: "admin",
  isActive: true,
} as const;

const CRON_CFG = {
  kind: "cron" as const,
  expression: "0 9 * * *",
  timezone: "Asia/Shanghai",
  params: { goal: "写日报" },
};

function makeDataSource(): DataSource {
  return new DataSource({
    type: "postgres",
    host: DB.host,
    port: DB.port,
    username: DB.username,
    password: DB.password,
    database: DB.database,
    entities: [
      Employee,
      EmployeeVersion,
      EmployeeTrigger,
      EmployeeGrant,
      AuditLog,
    ],
    synchronize: false,
    extra: { max: 2, connectionTimeoutMillis: 3000 },
  });
}

interface Seeded {
  employeeId: string;
  oldVersionId: string;
  newVersionId: string;
  oldTriggerId: string;
}

describeWithPg("真实 PG：发布落地事务原子性（P2.3）", () => {
  let ds: DataSource;
  let versionRepo: Repository<EmployeeVersion>;
  let employeeRepo: Repository<Employee>;
  let triggerRepo: Repository<EmployeeTrigger>;
  let auditRepo: Repository<AuditLog>;

  // 清理台账。
  const cleanup = {
    employeeIds: [] as string[],
    versionIds: [] as string[],
  };

  async function seedScenario(tag: string): Promise<Seeded> {
    const employeeId = randomUUID();
    const oldVersionId = randomUUID();
    const newVersionId = randomUUID();
    const oldTriggerId = randomUUID();

    await employeeRepo.save(
      employeeRepo.create({
        id: employeeId,
        name: `p23-${tag}-${randomUUID().slice(0, 8)}`,
        status: "draft",
        currentVersionId: null,
      }),
    );
    await versionRepo.save(
      versionRepo.create({
        id: oldVersionId,
        employeeId,
        version: 1,
        status: "published",
        triggerConfig: [],
      }),
    );
    await versionRepo.save(
      versionRepo.create({
        id: newVersionId,
        employeeId,
        version: 2,
        status: "draft",
        triggerConfig: [CRON_CFG],
      }),
    );
    await triggerRepo.save(
      triggerRepo.create({
        id: oldTriggerId,
        employeeId,
        employeeVersionId: oldVersionId,
        kind: "cron",
        cronExpression: "0 8 * * *",
        timezone: "Asia/Shanghai",
        params: {},
        enabled: true,
      }),
    );
    await employeeRepo.update(
      { id: employeeId },
      { status: "published", currentVersionId: oldVersionId },
    );

    cleanup.employeeIds.push(employeeId);
    cleanup.versionIds.push(oldVersionId, newVersionId);
    return { employeeId, oldVersionId, newVersionId, oldTriggerId };
  }

  async function snapshot(employeeId: string, newVersionId: string) {
    const emp = (
      await ds.query(
        `SELECT status, current_version_id AS "currentVersionId"
           FROM employee WHERE id = $1`,
        [employeeId],
      )
    )[0];
    const newVer = (
      await ds.query(`SELECT status FROM employee_version WHERE id = $1`, [
        newVersionId,
      ])
    )[0];
    const triggers = await ds.query(
      `SELECT id, employee_version_id AS "versionId", enabled
         FROM employee_trigger WHERE employee_id = $1 ORDER BY created_at`,
      [employeeId],
    );
    const auditRows = await ds.query(
      `SELECT id FROM audit_logs
        WHERE action = 'employee.version.publish' AND "resourceId" = $1`,
      [newVersionId],
    );
    return { emp, newVer, triggers, auditCount: auditRows.length };
  }

  beforeAll(async () => {
    ds = makeDataSource();
    await ds.initialize();
    versionRepo = ds.getRepository(EmployeeVersion);
    employeeRepo = ds.getRepository(Employee);
    triggerRepo = ds.getRepository(EmployeeTrigger);
    auditRepo = ds.getRepository(AuditLog);
  });

  afterAll(async () => {
    if (!ds) return;
    try {
      // 审计行 append-only：删除必须在 bypass 守卫事务内（与 AuditService.retentionDelete 同款）。
      if (cleanup.versionIds.length) {
        await ds.transaction(async (em) => {
          await em.query("SET LOCAL app.bypass_audit_guard = 'on'");
          await em.delete(AuditLog, { resourceId: In(cleanup.versionIds) });
        });
      }
      if (cleanup.employeeIds.length) {
        await triggerRepo.delete({ employeeId: In(cleanup.employeeIds) });
        await versionRepo.delete({ employeeId: In(cleanup.employeeIds) });
        await employeeRepo.delete({ id: In(cleanup.employeeIds) });
      }
    } finally {
      await ds.destroy();
    }
  });

  it("事务内 syncTriggers 抛错：①②③ 与触发器写入整体回滚，审计不落库", async () => {
    const seeded = await seedScenario("fail");
    const before = await snapshot(seeded.employeeId, seeded.newVersionId);

    // 失败注入：先走真实同步（在事务内写停用旧行 + 插入新行），再抛错强制 abort。
    const realTrigger = new EmployeeTriggerService(
      triggerRepo,
      employeeRepo,
      { execute: jest.fn(async () => ({ status: "ran" as const })) } as never,
      { getStats: jest.fn(() => ({ isLeader: true })) } as never,
      // triggerRuns 不参与 syncTriggers 路径
      {} as never,
    );
    const failingTrigger = {
      async syncTriggers(
        employee: Employee,
        version: EmployeeVersion,
        manager?: EntityManager,
      ): Promise<void> {
        await realTrigger.syncTriggers(employee, version, manager);
        throw new Error("injected trigger sync failure (P2.3 atomicity)");
      },
    };
    const audit = new AuditService(auditRepo, ds);
    const failingService = new EmployeeVersionService(
      versionRepo,
      employeeRepo,
      ds,
      audit,
      failingTrigger as never,
    );

    await expect(
      failingService.publish(
        seeded.employeeId,
        seeded.newVersionId,
        USER as never,
      ),
    ).rejects.toThrow("injected trigger sync failure");

    const after = await snapshot(seeded.employeeId, seeded.newVersionId);

    // ① 新版本仍是 draft（没被置 published）。
    expect(after.newVer.status).toBe("draft");
    // ③ 员工指针与状态未变（仍指旧版本、仍 published）。
    expect(after.emp.status).toBe(before.emp.status);
    expect(after.emp.currentVersionId).toBe(before.emp.currentVersionId);
    expect(after.emp.currentVersionId).toBe(seeded.oldVersionId);
    // ② 原 published 版本仍是 published（没被 deprecated）。
    const oldVer = (
      await ds.query(`SELECT status FROM employee_version WHERE id = $1`, [
        seeded.oldVersionId,
      ])
    )[0];
    expect(oldVer.status).toBe("published");

    // 触发器：旧行仍 enabled=true（停用被回滚），没有新版本行。
    const oldTrigger = after.triggers.find((t) => t.id === seeded.oldTriggerId);
    expect(oldTrigger?.enabled).toBe(true);
    expect(
      after.triggers.filter((t) => t.versionId === seeded.newVersionId),
    ).toHaveLength(0);

    // 审计：事务回滚 ⇒ 没有本次发布审计行。
    expect(after.auditCount).toBe(0);

    // 对照：失败前快照与失败后快照在被断言的字段上一致。
    expect(before.newVer.status).toBe("draft");
    expect(before.triggers).toHaveLength(1);
  });

  it("成功路径：①②③ 生效、触发器重建、审计落库（回归）", async () => {
    const seeded = await seedScenario("ok");
    const before = await snapshot(seeded.employeeId, seeded.newVersionId);

    const realTrigger = new EmployeeTriggerService(
      triggerRepo,
      employeeRepo,
      { execute: jest.fn(async () => ({ status: "ran" as const })) } as never,
      { getStats: jest.fn(() => ({ isLeader: true })) } as never,
      // triggerRuns 不参与 syncTriggers 路径
      {} as never,
    );
    const audit = new AuditService(auditRepo, ds);
    const okService = new EmployeeVersionService(
      versionRepo,
      employeeRepo,
      ds,
      audit,
      realTrigger,
    );

    await okService.publish(
      seeded.employeeId,
      seeded.newVersionId,
      USER as never,
    );

    const after = await snapshot(seeded.employeeId, seeded.newVersionId);

    // ① 新版本 published；② 旧版本 deprecated。
    expect(after.newVer.status).toBe("published");
    const oldVer = (
      await ds.query(`SELECT status FROM employee_version WHERE id = $1`, [
        seeded.oldVersionId,
      ])
    )[0];
    expect(oldVer.status).toBe("deprecated");
    // ③ 员工指针指向新版本、状态 published。
    expect(after.emp.status).toBe("published");
    expect(after.emp.currentVersionId).toBe(seeded.newVersionId);

    // 触发器：旧行停用，新版本一条 enabled 新行。
    const oldTrigger = after.triggers.find((t) => t.id === seeded.oldTriggerId);
    expect(oldTrigger?.enabled).toBe(false);
    const newTriggers = after.triggers.filter(
      (t) => t.versionId === seeded.newVersionId,
    );
    expect(newTriggers).toHaveLength(1);
    expect(newTriggers[0].enabled).toBe(true);

    // 审计落库一条。
    expect(after.auditCount).toBe(1);

    // 失败前快照：旧版 published、指针指旧版。
    expect(before.emp.currentVersionId).toBe(seeded.oldVersionId);
    expect(before.auditCount).toBe(0);
  });
});

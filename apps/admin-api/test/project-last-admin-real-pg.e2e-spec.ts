/**
 * R32-C1 · 项目最后 admin 不变式 —— 真 PG 并发验收（第 3 级：真实进程内集成）。
 *
 * 内存替身只证明分支逻辑；本 spec 用真 DataSource + 真 TypeORM Repository +
 * 真 `ProjectAccessService`（含 `repo.manager.transaction` 行锁路径）钉住：
 *  - 两个 admin，`Promise.all([removeMember(a), removeMember(b)])` ⇒ 恰一个
 *    成功、一个 409 PROJECT_LAST_ADMIN，表里恰剩 1 个 admin；
 *  - 两个 admin，`Promise.all([updateMember(a,'viewer'), updateMember(b,'viewer')])`
 *    ⇒ 同上；
 *  - 两个 admin，一个降级 + 一个移除并发 ⇒ 恰剩 1 个 admin；
 *  - 唯一 admin：remove/update/addMember upsert 降级 → 409 且行不变；
 *  - 非 admin 移除/降级不受影响。
 *
 * R33-C1 起「有效 admin」= role='admin' 且 users.isActive=true：已停用的 admin
 * 行不算有效 admin（不能掩盖唯一活跃 admin 的丢失），但清理已停用 admin 的
 * 成员行也不触发守卫（它本来就不是有效 admin）。
 *
 * 隔离：独立 schema `prjla_${RUN}`，只连 `*_test` 库，从 public LIKE 复制
 * projects / project_members / users DDL（含索引），结束时 DROP SCHEMA。
 *
 * 跑法：
 *   cd apps/admin-api && npx --node-options="--experimental-vm-modules --max-old-space-size=4096" \
 *     jest --config ./test/jest-e2e.json --runInBand project-last-admin-real-pg
 */
import { randomUUID } from "node:crypto";
import { DataSource } from "typeorm";
import { ProjectAccessService } from "../src/modules/project/project-access.service";
import { ProjectMember } from "../src/modules/project/entities/project-member.entity";
import { Project } from "../src/modules/project/project.entity";
import { User } from "../src/modules/users/entities/user.entity";
import { DB } from "./batch-write-real-pg.helpers";

jest.setTimeout(180_000);

const RUN = randomUUID().slice(0, 8);
const SCHEMA = `prjla_${RUN}`;

let admin: DataSource;
let db: DataSource;
let svc: ProjectAccessService;

async function createSchema(): Promise<void> {
  if (!/_test$/.test(DB.database)) {
    throw new Error(`只允许连 *_test 库（实际 ${DB.database}）`);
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
  }).initialize();
  await admin.query(`CREATE SCHEMA "${SCHEMA}"`);
  for (const table of ["projects", "project_members", "users"] as const) {
    await admin.query(
      `CREATE TABLE "${SCHEMA}"."${table}" (
         LIKE public."${table}" INCLUDING DEFAULTS INCLUDING CONSTRAINTS
           INCLUDING GENERATED INCLUDING IDENTITY INCLUDING STORAGE INCLUDING COMMENTS
       )`,
    );
    const indexes = (await admin.query(
      `SELECT indexdef FROM pg_indexes WHERE schemaname='public' AND tablename=$1 ORDER BY indexname`,
      [table],
    )) as { indexdef: string }[];
    for (const { indexdef } of indexes) {
      const m =
        /^CREATE (UNIQUE )?INDEX (\S+) ON (?:ONLY )?public\.(\S+) (.*)$/.exec(
          indexdef,
        );
      if (!m) throw new Error(`无法解析索引定义：${indexdef}`);
      const [, unique = "", name = "", rest = "", body = ""] = m;
      await admin.query(
        `CREATE ${unique}INDEX ${name} ON "${SCHEMA}".${rest} ${body}`,
      );
    }
  }
  db = await new DataSource({
    type: "postgres",
    host: DB.host,
    port: DB.port,
    username: DB.username,
    password: DB.password,
    database: DB.database,
    entities: [Project, ProjectMember, User],
    synchronize: false,
    extra: { options: `-c search_path=${SCHEMA},public` },
  }).initialize();
  svc = new ProjectAccessService(
    db.getRepository(ProjectMember) as never,
    null as never,
  );
}

async function ensureUser(id: number): Promise<void> {
  await db.query(
    `INSERT INTO users (id, username, email, password, role, "isActive")
     VALUES ($1, $2, $3, 'x', 'user', true)
     ON CONFLICT (id) DO NOTHING`,
    [id, `prjla-${RUN}-${id}`, `prjla-${RUN}-${id}@prjla.local`],
  );
}

async function setUserActive(id: number, isActive: boolean): Promise<void> {
  await ensureUser(id);
  await db.query(`UPDATE users SET "isActive" = $2 WHERE id = $1`, [
    id,
    isActive,
  ]);
}

async function seedProject(
  admins: number[],
  others: Array<[number, string]> = [],
) {
  const projectId = randomUUID();
  await db.query(`INSERT INTO projects (id, name) VALUES ($1, $2)`, [
    projectId,
    `prjla-${projectId.slice(0, 8)}`,
  ]);
  for (const userId of admins) {
    await ensureUser(userId);
    await db.query(
      `INSERT INTO project_members ("projectId", "userId", role) VALUES ($1, $2, 'admin')`,
      [projectId, userId],
    );
  }
  for (const [userId, role] of others) {
    await ensureUser(userId);
    await db.query(
      `INSERT INTO project_members ("projectId", "userId", role) VALUES ($1, $2, $3)`,
      [projectId, userId, role],
    );
  }
  return projectId;
}

async function adminIds(projectId: string): Promise<number[]> {
  const rows = (await db.query(
    `SELECT "userId" FROM project_members WHERE "projectId" = $1 AND role = 'admin' ORDER BY "userId"`,
    [projectId],
  )) as { userId: number }[];
  return rows.map((r) => r.userId);
}

async function roleOf(
  projectId: string,
  userId: number,
): Promise<string | null> {
  const rows = (await db.query(
    `SELECT role FROM project_members WHERE "projectId" = $1 AND "userId" = $2`,
    [projectId, userId],
  )) as { role: string }[];
  return rows[0]?.role ?? null;
}

const settle = <T>(p: Promise<T>) =>
  p.then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error }),
  );

const errOf = (r: { ok: boolean; error?: unknown }): unknown =>
  r.ok ? undefined : (r as { error?: unknown }).error;

const isLastAdmin = (error: unknown): boolean =>
  (error as { errorCode?: string }).errorCode === "PROJECT_LAST_ADMIN" &&
  (error as { status?: number }).status === 409;

beforeAll(async () => {
  await createSchema();
});

afterAll(async () => {
  try {
    if (db?.isInitialized) await db.destroy();
    if (admin?.isInitialized) {
      await admin.query(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`);
    }
  } finally {
    if (admin?.isInitialized) await admin.destroy();
  }
});

describe("R32-C1 项目最后 admin 不变式（真 PG）", () => {
  it("唯一 admin：remove/update/addMember upsert 降级 → 409 且行不变", async () => {
    const projectId = await seedProject([1], [[2, "editor"]]);

    const removed = await settle(svc.removeMember(projectId, 1));
    expect(removed.ok).toBe(false);
    expect(isLastAdmin(errOf(removed))).toBe(true);

    const updated = await settle(svc.updateMember(projectId, 1, "viewer"));
    expect(updated.ok).toBe(false);
    expect(isLastAdmin(errOf(updated))).toBe(true);

    const upserted = await settle(svc.addMember(projectId, 1, "viewer"));
    expect(upserted.ok).toBe(false);
    expect(isLastAdmin(errOf(upserted))).toBe(true);

    expect(await roleOf(projectId, 1)).toBe("admin");
    expect(await adminIds(projectId)).toEqual([1]);
  });

  it("非 admin 移除/降级不受影响（不计数）", async () => {
    const projectId = await seedProject(
      [1],
      [
        [2, "editor"],
        [3, "viewer"],
      ],
    );
    await expect(
      svc.updateMember(projectId, 2, "viewer"),
    ).resolves.toMatchObject({
      role: "viewer",
    });
    await expect(svc.removeMember(projectId, 3)).resolves.toEqual({
      deleted: true,
    });
    expect(await adminIds(projectId)).toEqual([1]);
  });

  it("两个 admin：并发 remove + remove ⇒ 恰一个成功，恰剩 1 个 admin（3 轮）", async () => {
    for (let round = 0; round < 3; round += 1) {
      const projectId = await seedProject([10, 11]);
      const [r1, r2] = await Promise.all([
        settle(svc.removeMember(projectId, 10)),
        settle(svc.removeMember(projectId, 11)),
      ]);
      const results = [r1, r2];
      expect(results.filter((r) => r.ok)).toHaveLength(1);
      expect(results.filter((r) => !r.ok)).toHaveLength(1);
      const failed = results.find((r) => !r.ok);
      expect(isLastAdmin(errOf(failed))).toBe(true);
      expect(await adminIds(projectId)).toHaveLength(1);
    }
  });

  it("两个 admin：并发 update 降级 + update 降级 ⇒ 恰一个成功，恰剩 1 个 admin（3 轮）", async () => {
    for (let round = 0; round < 3; round += 1) {
      const projectId = await seedProject([20, 21]);
      const [r1, r2] = await Promise.all([
        settle(svc.updateMember(projectId, 20, "viewer")),
        settle(svc.updateMember(projectId, 21, "viewer")),
      ]);
      const results = [r1, r2];
      expect(results.filter((r) => r.ok)).toHaveLength(1);
      const failed = results.find((r) => !r.ok);
      expect(isLastAdmin(errOf(failed))).toBe(true);
      expect(await adminIds(projectId)).toHaveLength(1);
    }
  });

  it("两个 admin：并发 remove + update 降级 ⇒ 恰一个成功，恰剩 1 个 admin（3 轮）", async () => {
    for (let round = 0; round < 3; round += 1) {
      const projectId = await seedProject([30, 31]);
      const [r1, r2] = await Promise.all([
        settle(svc.removeMember(projectId, 30)),
        settle(svc.updateMember(projectId, 31, "editor")),
      ]);
      const results = [r1, r2];
      expect(results.filter((r) => r.ok)).toHaveLength(1);
      const failed = results.find((r) => !r.ok);
      expect(isLastAdmin(errOf(failed))).toBe(true);
      expect(await adminIds(projectId)).toHaveLength(1);
    }
  });

  it("两个 admin：并发 addMember upsert 降级 + addMember upsert 降级 ⇒ 恰剩 1 个 admin（3 轮）", async () => {
    for (let round = 0; round < 3; round += 1) {
      const projectId = await seedProject([40, 41]);
      const [r1, r2] = await Promise.all([
        settle(svc.addMember(projectId, 40, "viewer")),
        settle(svc.addMember(projectId, 41, "viewer")),
      ]);
      const results = [r1, r2];
      expect(results.filter((r) => r.ok)).toHaveLength(1);
      const failed = results.find((r) => !r.ok);
      expect(isLastAdmin(errOf(failed))).toBe(true);
      expect(await adminIds(projectId)).toHaveLength(1);
    }
  });

  it("并发 addMember 同一新成员（撞唯一键）→ SAVEPOINT 回滚后幂等收敛，不 25P02、只一行", async () => {
    const projectId = await seedProject([60]);
    const [r1, r2] = await Promise.all([
      settle(svc.addMember(projectId, 61, "editor")),
      settle(svc.addMember(projectId, 61, "editor")),
    ]);
    expect([r1.ok, r2.ok]).toEqual([true, true]);
    const rows = (await db.query(
      `SELECT role FROM project_members WHERE "projectId" = $1 AND "userId" = 61`,
      [projectId],
    )) as { role: string }[];
    expect(rows).toEqual([{ role: "editor" }]);
  });

  it("admin→admin no-op 与把 editor 提升为 admin 允许", async () => {
    const projectId = await seedProject([50], [[51, "editor"]]);
    await expect(
      svc.updateMember(projectId, 50, "admin"),
    ).resolves.toMatchObject({
      role: "admin",
    });
    await expect(svc.addMember(projectId, 50, "admin")).resolves.toMatchObject({
      role: "admin",
    });
    await expect(svc.addMember(projectId, 51, "admin")).resolves.toMatchObject({
      role: "admin",
    });
    expect(await adminIds(projectId)).toEqual([50, 51]);
  });

  it("R33-C1 已停用 admin 不算有效 admin：唯一活跃 admin 的 remove/update/addMember 降级均 409", async () => {
    const projectId = await seedProject([70, 71]);
    await setUserActive(71, false);

    const removed = await settle(svc.removeMember(projectId, 70));
    expect(removed.ok).toBe(false);
    expect(isLastAdmin(errOf(removed))).toBe(true);

    const updated = await settle(svc.updateMember(projectId, 70, "viewer"));
    expect(updated.ok).toBe(false);
    expect(isLastAdmin(errOf(updated))).toBe(true);

    const upserted = await settle(svc.addMember(projectId, 70, "viewer"));
    expect(upserted.ok).toBe(false);
    expect(isLastAdmin(errOf(upserted))).toBe(true);

    expect(await roleOf(projectId, 70)).toBe("admin");
    expect(await adminIds(projectId)).toEqual([70, 71]);
  });

  it("R33-C1 已停用的 admin 行不是有效 admin：可被移除/降级，且不削弱对唯一活跃 admin 的保护", async () => {
    const p1 = await seedProject([72, 73]);
    await setUserActive(73, false);
    await expect(svc.removeMember(p1, 73)).resolves.toEqual({ deleted: true });
    expect(await adminIds(p1)).toEqual([72]);
    const guard1 = await settle(svc.removeMember(p1, 72));
    expect(isLastAdmin(errOf(guard1))).toBe(true);

    const p2 = await seedProject([74, 75]);
    await setUserActive(75, false);
    await expect(svc.updateMember(p2, 75, "viewer")).resolves.toMatchObject({
      role: "viewer",
    });
    expect(await adminIds(p2)).toEqual([74]);
    const guard2 = await settle(svc.updateMember(p2, 74, "viewer"));
    expect(isLastAdmin(errOf(guard2))).toBe(true);

    const p3 = await seedProject([76]);
    await setUserActive(76, false);
    await expect(svc.removeMember(p3, 76)).resolves.toEqual({ deleted: true });
    expect(await adminIds(p3)).toEqual([]);
  });

  it("R33-C1 并发：活跃 admin 的移除 + 已停用 admin 的清理 ⇒ 只有清理成功", async () => {
    const projectId = await seedProject([77, 78]);
    await setUserActive(78, false);
    const [r1, r2] = await Promise.all([
      settle(svc.removeMember(projectId, 77)),
      settle(svc.removeMember(projectId, 78)),
    ]);
    expect([r1.ok, r2.ok]).toEqual([false, true]);
    expect(isLastAdmin(errOf(r1))).toBe(true);
    expect(await adminIds(projectId)).toEqual([77]);
  });
});

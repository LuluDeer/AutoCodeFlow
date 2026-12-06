/**
 * SOFTDEL-TX-01 · 真 PG 进程内集成（验收级别：第 3 级「真实进程内集成」）。
 *
 * 验证 TaskService.remove() 把「status=DELETED」与「softDelete 写 deletedAt」
 * 两步放进同一个 `dataSource.transaction` 的原子性：
 *
 *  - 正常路径：真任务行 → remove() → raw SQL 断言 status='deleted' 且
 *    "deletedAt" 非空；
 *  - 回滚路径：用真 PG 的 BEFORE UPDATE 触发器在**第二步 softDelete** 上人为
 *    RAISE EXCEPTION（第一步只改 status，不动 deletedAt，不会被触发器拦），
 *    于是真事务 ROLLBACK ⇒ status 仍 'active'、deletedAt 仍 NULL。这正是旧实现
 *    （两步无事务）会留下「status=deleted + deletedAt=NULL」中间态的反证。
 *    额外断言 updatedAt 逐字未变——补偿式 UPDATE 也会刷新 updatedAt，只有真
 *    DB 事务回滚才能保持原值，以此区分「真回滚」与「内存口径的假回滚」。
 *
 * 夹具复用 `dependency-fanout-real-pg.helpers` 的独立 schema `r9dep_<run>`：
 * 真 Repository + 真 DataSource（`buildService()`），其余构造器依赖按该 helper
 * 的窄替身装配；不写 public，结束 DROP SCHEMA。
 *
 * Run via:
 *   cd apps/admin-api && NODE_OPTIONS="--experimental-vm-modules --max-old-space-size=4096" \
 *     npx jest --runInBand --config ./test/jest-e2e.json test/task-soft-delete-tx.e2e-spec.ts
 */
import { UserRole } from "../src/modules/users/entities/user.entity";
import { TaskStatus } from "../src/modules/task/entities/task.entity";
import {
  TAG,
  SCHEMA,
  db,
  seedTasks,
  buildService,
  setupFixtureDb,
  teardownFixtureDb,
} from "./dependency-fanout-real-pg.helpers";

jest.setTimeout(120_000);

/** ADMIN 走 assertCanWriteProjectAware 的全量放行分支（行 ownerUserId 可为 NULL）。 */
const ADMIN = { id: 1, role: UserRole.ADMIN } as const;

interface RawTaskRow {
  status: string;
  deletedAt: Date | null;
  updatedAt: Date;
}

/** 必须走 raw SQL：TypeORM Repository 会自动过滤软删行，读不到被测结果。 */
async function readTaskRaw(id: string): Promise<RawTaskRow> {
  const rows = (await db.query(
    `SELECT status, "deletedAt", "updatedAt" FROM "${SCHEMA}"."tasks" WHERE id = $1`,
    [id],
  )) as RawTaskRow[];
  if (rows.length !== 1) throw new Error(`夹具库里找不到 task ${id}`);
  return rows[0];
}

beforeAll(async () => {
  await setupFixtureDb();
});

afterAll(async () => {
  await teardownFixtureDb();
});

describe("SOFTDEL-TX-01 · remove() 两步同事务（真 PG）", () => {
  it("正常路径：remove 成功后 status=DELETED 且 deletedAt 非空", async () => {
    const [id] = await seedTasks(`${TAG}-softdel-ok`, 1);
    const before = await readTaskRaw(id);
    expect(before.status).toBe(TaskStatus.ACTIVE);
    expect(before.deletedAt).toBeNull();

    const { service } = buildService();
    await expect(service.remove(id, ADMIN)).resolves.toEqual({ deleted: true });

    const after = await readTaskRaw(id);
    expect(after.status).toBe(TaskStatus.DELETED);
    expect(after.deletedAt).toBeInstanceOf(Date);
  });

  it("回滚路径：softDelete 抛错 ⇒ 真事务回滚，status 仍 ACTIVE、deletedAt 仍 NULL", async () => {
    const [id] = await seedTasks(`${TAG}-softdel-fail`, 1);
    const before = await readTaskRaw(id);
    expect(before.status).toBe(TaskStatus.ACTIVE);
    expect(before.deletedAt).toBeNull();

    // 注入点：只对 softdel-fail 夹具行、且仅在 deletedAt 从 NULL → 非 NULL 时抛。
    // 第一步 transitionTaskStatus 只写 status（deletedAt 保持 NULL），能通过；
    // 第二步 taskRepo.softDelete(id) 写 deletedAt，命中触发器 ⇒ 真事务回滚。
    await db.query(`
      CREATE OR REPLACE FUNCTION "${SCHEMA}".softdel_tx_inject_fail()
      RETURNS trigger AS $$
      BEGIN
        IF NEW.name LIKE '%softdel-fail%'
           AND NEW."deletedAt" IS NOT NULL
           AND OLD."deletedAt" IS NULL THEN
          RAISE EXCEPTION 'SOFTDEL-TX-INJECT: injected softDelete failure';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql
    `);
    await db.query(`
      CREATE TRIGGER trg_softdel_tx_inject_fail
      BEFORE UPDATE ON "${SCHEMA}"."tasks"
      FOR EACH ROW EXECUTE FUNCTION "${SCHEMA}".softdel_tx_inject_fail()
    `);

    try {
      const { service } = buildService();
      await expect(service.remove(id, ADMIN)).rejects.toThrow(
        /SOFTDEL-TX-INJECT/,
      );

      const after = await readTaskRaw(id);
      // 核心反证：没有停在「status=deleted + deletedAt=NULL」中间态。
      expect(after.status).toBe(TaskStatus.ACTIVE);
      expect(after.deletedAt).toBeNull();
      // 更强证据：第一步写的 updatedAt 也被回滚（补偿式 UPDATE 会刷新它，
      // 只有真 DB 事务回滚才能逐字保留原值）。
      expect(after.updatedAt.toISOString()).toBe(
        before.updatedAt.toISOString(),
      );
    } finally {
      await db.query(
        `DROP TRIGGER IF EXISTS trg_softdel_tx_inject_fail ON "${SCHEMA}"."tasks"`,
      );
      await db.query(
        `DROP FUNCTION IF EXISTS "${SCHEMA}".softdel_tx_inject_fail()`,
      );
    }
  });
});

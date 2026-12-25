import * as fs from "fs";
import * as path from "path";

/**
 * DB-005 回归防护：migrations 目录不允许重复 timestamp。
 * TypeORM（0.3.x）按类名后 13 位解析 timestamp 并据此排序执行；
 * timestamp 重复时执行顺序退化为文件名字母序，跨平台不可靠。
 */

const MIGRATIONS_DIR = path.join(__dirname);
const STAMP_RE = /^(\d{13})-[\w-]+\.ts$/;

const migrationFiles = (): { file: string; stamp: string }[] =>
  fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((f) => STAMP_RE.test(f))
    .map((f) => ({ file: f, stamp: f.match(STAMP_RE)![1] }))
    .sort((a, b) => a.stamp.localeCompare(b.stamp));

// TypeORM 以 glob `migrations/*{.ts,.js}` 加载迁移（data-source.ts /
// app.module.ts），本 spec 文件也会被 require。在非 jest 环境（如
// `npm run migration:run` 的 ts-node CLI）describe/it 未定义，顶层注册
// 用例会直接 ReferenceError 并中断迁移。
// 另外，e2e worker（jest --config test/jest-e2e.json）在 beforeAll 中
// bootstrap AppModule 时同样会 require 本文件——此时 describe/it 已定义，
// 但 jest 处于运行期，注册用例会抛 "Cannot add a test after tests have
// started running" 并使整个 e2e suite 失败。因此仅当"本文件正是当前
// 正在执行的测试文件"（即 unit runner 收集用例）时才注册。
// 测试断言逻辑本身不受影响。
const isCurrentTestFile = (): boolean => {
  try {
    const state = (globalThis as any).expect?.getState?.();
    return (
      typeof state?.testPath === "string" &&
      path.resolve(state.testPath) === path.resolve(__filename)
    );
  } catch {
    return false;
  }
};

if (
  typeof describe === "function" &&
  typeof it === "function" &&
  isCurrentTestFile()
) {
  describe("migrations（DB-005 回归防护）", () => {
    it("不存在重复 timestamp", () => {
      const files = migrationFiles();
      expect(files.length).toBeGreaterThan(0);
      const stamps = files.map((f) => f.stamp);
      const duplicates = stamps.filter((s, i) => stamps.indexOf(s) !== i);
      expect(duplicates).toEqual([]);
    });

    it("每个迁移类名后缀 timestamp 与文件名一致", () => {
      for (const { file, stamp } of migrationFiles()) {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const mod = require(path.join(MIGRATIONS_DIR, file));
        const classes = Object.values(mod).filter(
          (v: any) => typeof v === "function" && typeof v?.name === "string",
        ) as { name: string }[];
        expect(classes.length).toBeGreaterThan(0);
        const className = classes[0].name;
        expect(`${file}: ${className}`).toBe(`${file}: ${className}`);
        expect(className.endsWith(stamp)).toBe(true);
      }
    });

    it("timestamp 按文件名排序严格递增（执行顺序确定）", () => {
      const files = migrationFiles();
      for (let i = 1; i < files.length; i++) {
        expect(Number(files[i].stamp)).toBeGreaterThan(
          Number(files[i - 1].stamp),
        );
      }
    });

    it("新建 Stream D 迁移类名可被 TypeORM 解析（name 属性与类名一致）", () => {
      const streamD = migrationFiles().filter((f) =>
        [
          "1717473142701",
          "1717473142702",
          "1717473142703",
          "1717473142704",
        ].includes(f.stamp),
      );
      expect(streamD).toHaveLength(4);
      for (const { file } of streamD) {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const mod = require(path.join(MIGRATIONS_DIR, file));

        const proto = Object.values(mod)[0] as any;
        const instance = new proto();
        expect(instance.name).toBe(proto.name);
        expect(typeof instance.up).toBe("function");
        expect(typeof instance.down).toBe("function");
      }
    });

    it("R6: tasks.executorId pinning 迁移存在且可被 TypeORM 解析", () => {
      const m = migrationFiles().find((f) =>
        /-AddTaskExecutorId\.ts$/.test(f.file),
      );
      expect(m).toBeDefined();
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const mod = require(path.join(MIGRATIONS_DIR, m!.file));

      const proto = Object.values(mod)[0] as any;
      const instance = new proto();
      expect(instance.name).toBe(proto.name);
      expect(proto.name.endsWith(m!.stamp)).toBe(true);
      expect(typeof instance.up).toBe("function");
      expect(typeof instance.down).toBe("function");
    });

    // 改动2（可观测性补齐）：task_executions.exitCode 溯源列迁移。
    it("exitCode 溯源迁移存在、可解析且幂等（IF [NOT] EXISTS）", () => {
      const m = migrationFiles().find((f) =>
        /-AddExecutionExitCode\.ts$/.test(f.file),
      );
      expect(m).toBeDefined();
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const mod = require(path.join(MIGRATIONS_DIR, m!.file));

      const proto = Object.values(mod)[0] as any;
      const instance = new proto();
      expect(instance.name).toBe(proto.name);
      expect(proto.name.endsWith(m!.stamp)).toBe(true);
      expect(proto.name).toBe(`AddExecutionExitCode${m!.stamp}`);
      expect(typeof instance.up).toBe("function");
      expect(typeof instance.down).toBe("function");
      const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, m!.file), "utf8");
      expect(sql).toContain('ADD COLUMN IF NOT EXISTS "exitCode"');
      expect(sql).toContain('DROP COLUMN IF EXISTS "exitCode"');
    });

    // R5: deploy() 在途守卫 TOCTOU —— applicationId 上的部分唯一索引迁移。
    it("R5: 在途部署部分唯一索引迁移存在、可解析且幂等（IF [NOT] EXISTS）", () => {
      const m = migrationFiles().find((f) =>
        /-AddAppDeploymentsInFlightUniqueIndex\.ts$/.test(f.file),
      );
      expect(m).toBeDefined();
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const mod = require(path.join(MIGRATIONS_DIR, m!.file));

      const proto = Object.values(mod)[0] as any;
      const instance = new proto();
      expect(instance.name).toBe(proto.name);
      expect(proto.name.endsWith(m!.stamp)).toBe(true);
      expect(proto.name).toBe(
        `AddAppDeploymentsInFlightUniqueIndex${m!.stamp}`,
      );
      expect(typeof instance.up).toBe("function");
      expect(typeof instance.down).toBe("function");
      const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, m!.file), "utf8");
      // 幂等语义：up 用 IF NOT EXISTS，down 用 DROP IF EXISTS
      expect(sql).toContain(
        'CREATE UNIQUE INDEX IF NOT EXISTS "uq_app_deployments_application_in_flight"',
      );
      expect(sql).toContain(
        'DROP INDEX IF EXISTS "uq_app_deployments_application_in_flight"',
      );
      // 约束范围仅限在途状态（pending/deploying），不影响 running 等历史行
      expect(sql).toContain("WHERE \"status\" IN ('pending', 'deploying')");
      // 存量脏数据去重先行（否则同一应用多行在途时索引创建失败）
      expect(sql).toContain("ROW_NUMBER()");
    });

    // OBS-03: execution_log_lines.level 检索列迁移——存在、可解析且幂等。
    it("OBS-03: 日志行 level 列迁移存在、可解析且幂等（IF [NOT] EXISTS）", () => {
      const m = migrationFiles().find((f) =>
        /-AddExecutionLogLineLevel\.ts$/.test(f.file),
      );
      expect(m).toBeDefined();
      // 时间戳基线：晚于并行会话在途的最后迁移（1789100000000 通知族 /
      // 1789200000000 维护窗口），保证排序确定。
      expect(Number(m!.stamp)).toBeGreaterThan(1789200000000);
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const mod = require(path.join(MIGRATIONS_DIR, m!.file));

      const proto = Object.values(mod)[0] as any;
      const instance = new proto();
      expect(instance.name).toBe(proto.name);
      expect(proto.name.endsWith(m!.stamp)).toBe(true);
      expect(proto.name).toBe(`AddExecutionLogLineLevel${m!.stamp}`);
      expect(typeof instance.up).toBe("function");
      expect(typeof instance.down).toBe("function");
      const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, m!.file), "utf8");
      // 幂等语义：up 用 IF NOT EXISTS，down 用 DROP IF EXISTS
      expect(sql).toContain('ADD COLUMN IF NOT EXISTS "level" VARCHAR(8)');
      expect(sql).toContain(
        'CREATE INDEX IF NOT EXISTS "IDX_execution_log_lines_execId_level_lineNumber"',
      );
      expect(sql).toContain(
        'DROP INDEX IF EXISTS "IDX_execution_log_lines_execId_level_lineNumber"',
      );
      expect(sql).toContain('DROP COLUMN IF EXISTS "level"');
    });

    // PK-01（DEEP_REVIEW 0ef3bbe）：PG enum 值域与 TS 枚举对齐——
    // task_blockstrategy_enum 补 cover_early / execution_status_enum 补 cancelled。
    it("PK-01: enum 补值迁移存在、可解析且含两条 ADD VALUE IF NOT EXISTS", () => {
      const m = migrationFiles().find((f) =>
        /-AddCoverEarlyAndCancelledEnumValues\.ts$/.test(f.file),
      );
      expect(m).toBeDefined();
      // 排序基线：晚于此前的最新迁移（1790000000019 dispatchMode），保证顺序确定
      expect(Number(m!.stamp)).toBeGreaterThan(1790000000019);
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const mod = require(path.join(MIGRATIONS_DIR, m!.file));

      const proto = Object.values(mod)[0] as any;
      const instance = new proto();
      expect(instance.name).toBe(proto.name);
      expect(proto.name).toBe(`AddCoverEarlyAndCancelledEnumValues${m!.stamp}`);
      expect(typeof instance.up).toBe("function");
      expect(typeof instance.down).toBe("function");
      const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, m!.file), "utf8");
      expect(sql).toContain(
        `ALTER TYPE "task_blockstrategy_enum" ADD VALUE IF NOT EXISTS 'cover_early'`,
      );
      expect(sql).toContain(
        `ALTER TYPE "execution_status_enum" ADD VALUE IF NOT EXISTS 'cancelled'`,
      );
    });

    // ADR-017 阶段 3：deviceFingerprint 提升为定位键的迁移存在、可解析，
    // 且含「回填 legacy 键 + SET NOT NULL + address 唯一收窄为 push 行」。
    it("ADR-017 阶段 3: 指纹定位迁移存在、可解析且四步齐全", () => {
      const m = migrationFiles().find((f) =>
        /-AddExecutorDeviceFingerprintIdentity\.ts$/.test(f.file),
      );
      expect(m).toBeDefined();
      expect(Number(m!.stamp)).toBeGreaterThan(1790000000053);
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const mod = require(path.join(MIGRATIONS_DIR, m!.file));
      const proto = Object.values(mod)[0] as any;
      const instance = new proto();
      expect(instance.name).toBe(proto.name);
      expect(proto.name).toBe(
        `AddExecutorDeviceFingerprintIdentity${m!.stamp}`,
      );
      expect(typeof instance.up).toBe("function");
      expect(typeof instance.down).toBe("function");
      const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, m!.file), "utf8");
      const upPart = sql.split("public async down")[0];
      // 1) 加宽列；2) 回填走 legacyExecutorIdentity；3) NOT NULL；4) partial 唯一
      expect(upPart).toContain(
        'ALTER TABLE "executors" ALTER COLUMN "deviceFingerprint" TYPE VARCHAR(80)',
      );
      expect(upPart).toContain("legacyExecutorIdentity(row.address)");
      expect(upPart).toContain(
        'ALTER TABLE "executors" ALTER COLUMN "deviceFingerprint" SET NOT NULL',
      );
      expect(upPart).toContain(
        `CREATE UNIQUE INDEX IF NOT EXISTS "uq_executors_address" ON "executors" ("address") WHERE "dispatchMode" = 'push'`,
      );
    });

    // C6（Wave 29）：发送幂等键——agent_steps 的 clientMessageId 列 + 部分唯一索引。
    it("C6: 发送幂等键迁移存在、可解析且幂等（部分唯一索引 + 可回滚）", () => {
      const m = migrationFiles().find((f) =>
        /-AddAgentStepClientMessageId\.ts$/.test(f.file),
      );
      expect(m).toBeDefined();
      // 排序基线：晚于此前的最新迁移（1790000000361 employee_local_file_access.scope），
      // 保证执行顺序确定、不与他轮抢同一个 timestamp。
      expect(Number(m!.stamp)).toBeGreaterThan(1790000000361);
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const mod = require(path.join(MIGRATIONS_DIR, m!.file));
      const proto = Object.values(mod)[0] as any;
      const instance = new proto();
      expect(instance.name).toBe(proto.name);
      expect(proto.name).toBe(`AddAgentStepClientMessageId${m!.stamp}`);
      expect(typeof instance.up).toBe("function");
      expect(typeof instance.down).toBe("function");
      const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, m!.file), "utf8");
      // 幂等语义：up 用 IF NOT EXISTS，down 用 DROP IF EXISTS
      expect(sql).toContain(
        'ADD COLUMN IF NOT EXISTS "clientMessageId" varchar(64)',
      );
      // 部分唯一索引：只覆盖「客户端声明了幂等键」的行（NULL 行不参与唯一域）
      expect(sql).toContain(
        'CREATE UNIQUE INDEX IF NOT EXISTS "uq_agent_steps_client_message" ON "agent_steps" ("sessionId", "clientMessageId") WHERE "clientMessageId" IS NOT NULL',
      );
      expect(sql).toContain(
        'DROP INDEX IF EXISTS "uq_agent_steps_client_message"',
      );
      expect(sql).toContain('DROP COLUMN IF EXISTS "clientMessageId"');
      // 迁移事务内不允许并发建索引（同批执行会直接失败）；判据只看代码，
      // 注释里出现该词不算（本迁移的注释就在解释「为什么不用」）。
      const code = sql
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/\/\/.*$/gm, "");
      expect(code).not.toContain("CONCURRENTLY");
      expect(code).toContain("CREATE UNIQUE INDEX IF NOT EXISTS");
    });
  });
}

/**
 * 真 PG 进程内集成（验收级别：真实 PG + 真 TypeORM + 真 SystemConfigService +
 * 真实临时目录；**不是** mock 锁）。
 *
 * P2-2：`ArtifactUploadLock` 只有进程内 Promise 链，多副本并发上传同一 execId
 * 会各自读到「19 < 20」后一起落盘（21 个文件）。修复把「权威计数预检 + rename」
 * 包进 `SystemConfigService.withAdvisoryLock('artifacts.upload.<execId>')`。
 *
 * Round 254：writeFile(tmp) 移到 advisory lock **之外**（锁内只 readdir + rename）。
 * 并发语义不变：两个副本都可以先各自把 tmp 写完，但后到者的权威预检必须等先到者
 * 发布（rename）后才能发生，从而看到 20 并被拒；被拒者清理自己的 tmp。
 *
 * 本 spec 用**两个 ArtifactsService 实例**模拟两个副本：各自持独立的进程内锁，
 * 各自持独立的 DataSource（= 两个 PG 会话，等价于两个进程），共享同一个产物
 * 临时目录。
 *
 * 门控：与 `config.advisory-lock.real-pg.spec.ts` 同口径——无 `DB_HOST` 自动
 * skip（普通本地 `npm test` 不执行），CI 的 admin-api job 提供 DB_HOST 即真跑。
 * 运行方式：`DB_HOST=127.0.0.1 npm test -- src/modules/artifacts --runInBand`。
 */
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as dotenv from "dotenv";
import { ConfigService } from "@nestjs/config";
import { DataSource, type Repository } from "typeorm";
import { ArtifactsService } from "../artifacts.service";
import { SystemConfigService } from "../../config/config.service";
import { SystemConfig } from "../../config/entities/system-config.entity";
import { ConfigHistory } from "../../config/entities/config-history.entity";
import { TaskExecution } from "../../task/entities/task-execution.entity";
import { ExecutorService } from "../../executor/executor.service";
import { MAX_ARTIFACT_COUNT } from "../artifacts.constants";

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
  database: process.env.DB_DATABASE ?? "autoflow_test",
};

const HAS_DB = Boolean(process.env.DB_HOST);
const describeWithPg = HAS_DB ? describe : describe.skip;

jest.setTimeout(30_000);

const EXEC_ID = "f47ac10b-58cc-4372-a567-0e02b2c3d479";
const LOCK_KEY = `artifacts.upload.${EXEC_ID}`;

function makeDataSource(): DataSource {
  return new DataSource({
    type: "postgres",
    host: DB.host,
    port: DB.port,
    username: DB.username,
    password: DB.password,
    database: DB.database,
    entities: [SystemConfig, ConfigHistory],
    synchronize: false,
    extra: { max: 2, connectionTimeoutMillis: 3000 },
  });
}

/** 一个副本 = 一个 DataSource（独立 PG 会话）+ 一个 ArtifactsService 实例。 */
function buildReplica(ds: DataSource): ArtifactsService {
  const systemConfig = new SystemConfigService(
    ds.getRepository(SystemConfig),
    ds.getRepository(ConfigHistory),
  );
  return new ArtifactsService(
    {} as unknown as Repository<TaskExecution>,
    null,
    { get: () => undefined } as unknown as ConfigService,
    systemConfig,
    {} as unknown as ExecutorService,
  );
}

describeWithPg(
  "真实 PG：两个副本并发上传同一 execId（P2-2 跨实例配额）",
  () => {
    let dsA: DataSource;
    let dsB: DataSource;
    let root: string;
    const originalLogArtifactDir = process.env.LOG_ARTIFACT_DIR;

    beforeAll(async () => {
      root = fs.mkdtempSync(path.join(os.tmpdir(), "acf-artifact-quota-pg-"));
      process.env.LOG_ARTIFACT_DIR = root;
      dsA = makeDataSource();
      dsB = makeDataSource();
      await Promise.all([dsA.initialize(), dsB.initialize()]);
    });

    afterAll(async () => {
      await Promise.all([
        dsA?.isInitialized ? dsA.destroy() : Promise.resolve(),
        dsB?.isInitialized ? dsB.destroy() : Promise.resolve(),
      ]);
      fs.rmSync(root, { recursive: true, force: true });
      if (originalLogArtifactDir === undefined) {
        delete process.env.LOG_ARTIFACT_DIR;
      } else {
        process.env.LOG_ARTIFACT_DIR = originalLogArtifactDir;
      }
    });

    it("19 个已存在 + 两副本各传 1 个：只成功 1 个，目录恰好 20 个", async () => {
      const execDir = path.join(root, EXEC_ID);
      fs.mkdirSync(execDir, { recursive: true });
      for (let i = 0; i < MAX_ARTIFACT_COUNT - 1; i += 1) {
        fs.writeFileSync(
          path.join(execDir, `seed-${String(i).padStart(2, "0")}.bin`),
          "x",
        );
      }

      const replicaA = buildReplica(dsA);
      const replicaB = buildReplica(dsB);

      const [resA, resB] = await Promise.allSettled([
        replicaA.saveArtifact(EXEC_ID, "a.bin", Buffer.from("a")),
        replicaB.saveArtifact(EXEC_ID, "b.bin", Buffer.from("b")),
      ]);

      const fulfilled = [resA, resB].filter((r) => r.status === "fulfilled");
      const rejected = [resA, resB].filter((r) => r.status === "rejected");
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      if (rejected[0].status === "rejected") {
        expect(rejected[0].reason).toMatchObject({
          errorCode: "ARTIFACT_COUNT_LIMIT_REACHED",
        });
      }
      // 副作用断言：磁盘上恰好 20 个文件（旧实现是 21）
      const files = fs.readdirSync(execDir).filter((f) => !f.startsWith("."));
      expect(files).toHaveLength(MAX_ARTIFACT_COUNT);
      // 被拒副本已清理自己锁外写出的 tmp：目录里没有隐藏残留
      expect(fs.readdirSync(execDir).filter((f) => f.startsWith("."))).toEqual(
        [],
      );
    });

    it("锁在 finally 释放：满额后再次上传立即被拒（不会卡在 advisory lock 上）", async () => {
      const execDir = path.join(root, EXEC_ID);
      expect(
        fs.readdirSync(execDir).filter((f) => !f.startsWith(".")),
      ).toHaveLength(MAX_ARTIFACT_COUNT);

      const replica = buildReplica(dsB);
      const started = Date.now();
      await expect(
        replica.saveArtifact(EXEC_ID, "c.bin", Buffer.from("c")),
      ).rejects.toMatchObject({ errorCode: "ARTIFACT_COUNT_LIMIT_REACHED" });
      // 锁泄漏（unlock 未执行）时这里会一直等到 jest 超时；正常应在毫秒级返回。
      expect(Date.now() - started).toBeLessThan(5000);
      // 锁外写出的 tmp 也随失败清理
      expect(fs.readdirSync(execDir).filter((f) => f.startsWith("."))).toEqual(
        [],
      );

      // 会话级 advisory lock 未残留：同一 key 的锁计数为 0。
      const lockKey = SystemConfigService.advisoryLockKey(LOCK_KEY);
      const rows = await dsA.query(
        `SELECT count(*)::int AS n FROM pg_locks
        WHERE locktype = 'advisory' AND objid = $1`,
        [lockKey],
      );
      expect(rows[0].n).toBe(0);
    });

    it("满 20 后同名重传仍成功（不占新名额），目录恰好 20", async () => {
      const execDir = path.join(root, EXEC_ID);
      const target = "seed-00.bin";
      expect(fs.existsSync(path.join(execDir, target))).toBe(true);

      const replica = buildReplica(dsA);
      const stored = await replica.saveArtifact(
        EXEC_ID,
        target,
        Buffer.from("replaced"),
      );

      expect(stored).toMatchObject({ name: target, size: 8 });
      expect(fs.readFileSync(path.join(execDir, target), "utf8")).toBe(
        "replaced",
      );
      expect(
        fs.readdirSync(execDir).filter((f) => !f.startsWith(".")),
      ).toHaveLength(MAX_ARTIFACT_COUNT);
      expect(fs.readdirSync(execDir).filter((f) => f.startsWith("."))).toEqual(
        [],
      );
    });
  },
);

import { join } from "node:path";
import { migrateFixtureUp } from "./executions-export-real-pg.migrate-worker";

const RUN = "a".repeat(32);
const SECRET = "b".repeat(64);
const CONNECTION = Object.freeze({
  host: "127.0.0.1",
  port: 32775,
  database: `acf_fixture_${RUN}`,
  role: `acf_role_${RUN}`,
  password: SECRET,
  runId: RUN,
});
const OWNED = {
  database: CONNECTION.database,
  role: CONNECTION.role,
  sessionRole: CONNECTION.role,
  runId: RUN,
  pg16: true,
};
const IDENTITY = `SELECT pg_catalog.current_database() AS "database",
  current_user AS "role", session_user AS "sessionRole",
  pg_catalog.current_setting('acf_fixture.run_id', true) AS "runId",
  pg_catalog.current_setting('server_version_num')::int BETWEEN 160000 AND 169999 AS "pg16"`;
const EXTENSION =
  'CREATE EXTENSION IF NOT EXISTS "uuid-ossp" WITH SCHEMA public';
const CLEANUP = ["release", "close"];
const SUCCESS = ["open", "identity", "extension", "executor", "UP", ...CLEANUP];

type Fault =
  "open" | "identity" | "extension" | "executor" | "UP" | "release" | "close";

function fake({
  rows = [OWNED],
  faults = [],
  activeAt,
}: {
  rows?: unknown;
  faults?: Fault[];
  activeAt?: "verify" | "UP";
} = {}) {
  const events: string[] = [];
  const source = Object.freeze({ brand: "isolated source" });
  let extensionRan = false;
  let correctOptions = false;
  let correctExecutorObjects = false;
  let correctMode = false;
  const step = (event: Fault) => {
    events.push(event);
    if (faults.includes(event))
      throw new Error(`raw driver diagnostic ${SECRET}`);
  };
  const runner = {
    get isTransactionActive() {
      return activeAt === "verify" || (activeAt === "UP" && extensionRan);
    },
    async query(sql: string): Promise<unknown> {
      if (sql === IDENTITY) {
        step("identity");
        return rows;
      }
      if (sql === EXTENSION) {
        step("extension");
        extensionRan = true;
        return [];
      }
      events.push("unexpected-sql");
      throw new Error("unexpected SQL");
    },
    async release(): Promise<void> {
      step("release");
    },
  };
  type Ports = Parameters<
    typeof migrateFixtureUp<typeof source, typeof runner>
  >[1];
  const ports: Ports = {
    async openCandidate(options) {
      step("open");
      correctOptions =
        options.type === "postgres" &&
        options.host === CONNECTION.host &&
        options.port === CONNECTION.port &&
        options.database === CONNECTION.database &&
        options.username === CONNECTION.role &&
        options.password === SECRET &&
        options.schema === "public" &&
        options.ssl === false &&
        options.poolSize === 1 &&
        options.entities?.length === 0 &&
        Array.isArray(options.migrations) &&
        options.migrations.length === 1 &&
        options.migrations[0] === join(__dirname, "../src/migrations/*.ts") &&
        options.migrationsTableName === "migrations" &&
        options.migrationsTransactionMode === "each" &&
        options.installExtensions === false &&
        options.synchronize === false &&
        options.migrationsRun === false &&
        options.dropSchema === false &&
        options.logging === false &&
        !!options.logger &&
        typeof options.logger === "object" &&
        typeof options.logger.logMigration === "function" &&
        options.extra?.options ===
          "-c search_path=public,pg_catalog -c TimeZone=UTC" &&
        !("url" in options) &&
        !("replication" in options) &&
        options.extra?.replication === "false";
      if (typeof options.logger === "object")
        options.logger.logMigration(`ignored ${SECRET}`);
      return {
        source,
        runner,
        async closeSource() {
          step("close");
        },
      };
    },
    createMigrationExecutor(candidateSource, candidateRunner) {
      step("executor");
      correctExecutorObjects =
        candidateSource === source && candidateRunner === runner;
      return {
        transaction: "all",
        fake: true,
        async executePendingMigrations() {
          correctMode = this.transaction === "each" && this.fake === false;
          step("UP");
          return [];
        },
      };
    },
  };
  return {
    events,
    run: (connection: unknown = CONNECTION) =>
      migrateFixtureUp(connection, ports),
    verifiedOptions: () => correctOptions,
    verifiedExecutor: () => correctExecutorObjects,
    verifiedMode: () => correctMode,
  };
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected a fixed migration failure");
}

function safeError(error: unknown, code: string): void {
  expect(
    error instanceof Error &&
      error.message === `CSV fixture migration: ${code}` &&
      !("cause" in error) &&
      !error.stack?.includes(SECRET),
  ).toBe(true);
}

describe("fixture-only migration stage (in-memory ports)", () => {
  it("validates the complete fixture tuple before acquiring any resource", async () => {
    for (const invalid of [
      null,
      {},
      [],
      { ...CONNECTION, extra: true },
      { ...CONNECTION, [Symbol("extra")]: true },
      Object.create(CONNECTION),
      { ...CONNECTION, database: "autoflow" },
      { ...CONNECTION, role: "postgres" },
      { ...CONNECTION, host: "localhost" },
      { ...CONNECTION, port: 5432 },
      { ...CONNECTION, port: "32775" },
      { ...CONNECTION, port: 65_536 },
      { ...CONNECTION, runId: RUN.toUpperCase() },
      { ...CONNECTION, password: "invalid" },
    ]) {
      const f = fake();
      safeError(await rejection(f.run(invalid)), "invalid-connection");
      expect(f.events).toEqual([]);
    }
  });

  it("rejects mismatched identity before DDL or executor creation", async () => {
    for (const rows of [
      null,
      [],
      [OWNED, OWNED],
      [{ ...OWNED, database: "wrong" }],
      [{ ...OWNED, role: "wrong" }],
      [{ ...OWNED, sessionRole: "wrong" }],
      [{ ...OWNED, runId: null }],
      [{ ...OWNED, pg16: "true" }],
    ]) {
      const f = fake({ rows });
      safeError(await rejection(f.run()), "identity-mismatch");
      expect(f.events).toEqual(["open", "identity", ...CLEANUP]);
    }
  });

  it("uses one candidate with fixed non-mutating options and the checked runner for real-UP semantics", async () => {
    const f = fake();
    await f.run();
    expect(f.events).toEqual(SUCCESS);
    expect(f.verifiedOptions()).toBe(true);
    expect(f.verifiedExecutor()).toBe(true);
    expect(f.verifiedMode()).toBe(true);
  });

  it("does not allow an outer transaction before the extension or UP", async () => {
    const active = fake({ activeAt: "verify" });
    safeError(await rejection(active.run()), "outer-transaction");
    expect(active.events).toEqual(["open", "identity", ...CLEANUP]);
    const changed = fake({ activeAt: "UP" });
    safeError(await rejection(changed.run()), "outer-transaction");
    expect(changed.events).toEqual([
      "open",
      "identity",
      "extension",
      ...CLEANUP,
    ]);
  });

  it.each([
    ["open", "open-failed", ["open"]],
    ["identity", "identity-check-failed", ["open", "identity", ...CLEANUP]],
    [
      "extension",
      "extension-failed",
      ["open", "identity", "extension", ...CLEANUP],
    ],
    [
      "executor",
      "migration-failed",
      ["open", "identity", "extension", "executor", ...CLEANUP],
    ],
    ["UP", "migration-failed", SUCCESS],
    ["release", "runner-release-failed", SUCCESS],
    ["close", "source-close-failed", SUCCESS],
  ] as const)(
    "sanitizes %s failure and still disposes each acquired resource",
    async (fault, code, events) => {
      const f = fake({ faults: [fault] });
      safeError(await rejection(f.run()), code);
      expect(f.events).toEqual(events);
    },
  );

  it("reports primary and cleanup failures separately without raw driver text", async () => {
    const f = fake({ faults: ["UP", "release", "close"] });
    const error = await rejection(f.run());
    safeError(error, "multiple failures");
    expect(error instanceof AggregateError).toBe(true);
    if (!(error instanceof AggregateError))
      throw new Error("missing failure group");
    const errors: unknown[] = error.errors;
    expect(errors).toHaveLength(3);
    safeError(errors[0], "migration-failed");
    safeError(errors[1], "runner-release-failed");
    safeError(errors[2], "source-close-failed");
    expect(f.events).toEqual(SUCCESS);
  });
});

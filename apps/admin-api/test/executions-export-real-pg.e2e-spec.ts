import { DataSource, type Logger, type QueryRunner } from "typeorm";
import { Application } from "../src/modules/application/entities/application.entity";
import { Project } from "../src/modules/project/project.entity";
import { TaskExecution } from "../src/modules/task/entities/task-execution.entity";
import { Task } from "../src/modules/task/entities/task.entity";
import { executionListSelectColumns } from "../src/modules/task/execution-list-projection";
import { ExecutionRead } from "../src/modules/task/execution-read.collaborator";

// Dedicated trusted runner handoff. This spec cannot prove Docker socket ownership;
// it independently checks that every session reaches the expected provisioned PG.
const OPT_IN = "ACF_CSV_REAL_PG";
const HANDOFF = "ACF_CSV_REAL_PG_FIXTURE";
const HOST = "127.0.0.1";
const SESSION_OPTIONS = "-c search_path=public,pg_catalog -c TimeZone=UTC";
const STARTUP_OPTIONS = {
  options: SESSION_OPTIONS,
  sslnegotiation: "postgres",
  // pg takes its PGREPLICATION fallback on a falsy config value. PostgreSQL
  // accepts the literal "false" in the startup packet for ordinary sessions.
  replication: "false",
  client_encoding: "UTF8",
  application_name: "acf-csv-fixture",
  statement_timeout: 5_000,
};
const REQUIRED_MIGRATIONS = [
  "InitialSchema1717473142678",
  "TaskExecutionForeignKey1717473142679",
  "AddExecutionExitCode1788800000000",
  "AddTaskExecutionDeclaredIndexes1790000000029",
  "AddExecutionTaskCreatedAtIndex1790000000049",
  "AddTaskExecutionsExecutorId1790000000055",
  "AddExecutionSynthetic1790000000091",
  "AddExecutionTriggerProvenance1790000000230",
  "AddTaskExecutionsClaimAck1790000000367",
];
const REQUIRED_INDEXES = [
  "idx_task_executions_status_created_at",
  "idx_task_executions_task_id_created_at_id",
];
const HEADER =
  "id,taskId,taskName,status,triggerType,executorId,executorAddress,createdAt,startTime,endTime,durationMs,retryCount,exitCode,failureReason,errorMessage\n";
const FILTER_LIMIT = 2_250;
const PYTHON_TASK = "bbbbbbbb-bbbb-4bbb-8bbb-000000000001";
const NODE_TASK = "bbbbbbbb-bbbb-4bbb-8bbb-000000000002";
const SQL_SAMPLE_MAX = 24;

interface FixtureConnection {
  host: typeof HOST;
  port: number;
  database: string;
  role: string;
  password: string;
  runId: string;
}
interface SqlReader {
  query<T>(sql: string, params?: unknown[]): Promise<T[]>;
}
interface RawPgClient {
  connect(): Promise<void>;
  query<T>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
  end(): Promise<void>;
}
interface RawPgOptions {
  host: typeof HOST;
  port: number;
  database: string;
  user: string;
  password: string;
  ssl: false;
  connectionTimeoutMillis: number;
  query_timeout: number;
  options: string;
  sslnegotiation: string;
  replication: string;
  client_encoding: string;
  application_name: string;
  statement_timeout: number;
}
interface CapturedSql {
  sql: string;
  params: unknown[];
}

class FixtureError extends Error {}

function requireFixture(
  condition: unknown,
  message: string,
): asserts condition {
  if (!condition) throw new FixtureError(message);
}

async function dbStep<T>(
  message: string,
  execute: () => Promise<T>,
): Promise<T> {
  try {
    return await execute();
  } catch (error) {
    if (error instanceof FixtureError) throw error;
    // Driver errors may embed connection parameters or a server diagnostic.
    throw new FixtureError(message);
  }
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function exactHex(value: unknown, length: number): value is string {
  return (
    typeof value === "string" &&
    value.length === length &&
    /^[a-f0-9]+$/.test(value)
  );
}

function readHandoff(
  mode: string | undefined,
  raw: string | undefined,
): FixtureConnection {
  requireFixture(mode === "1", "CSV PG fixture: explicit opt-in must be 1");
  requireFixture(
    typeof raw === "string" && raw.length <= 512,
    "CSV PG fixture: missing or invalid handoff",
  );
  let token: unknown;
  try {
    token = JSON.parse(raw);
  } catch {
    throw new FixtureError("CSV PG fixture: missing or invalid handoff");
  }
  requireFixture(
    record(token) &&
      Object.keys(token).sort().join(",") ===
        "database,host,password,port,role,runId",
    "CSV PG fixture: missing or invalid handoff",
  );
  const { host, port, database, role, password, runId } = token;
  requireFixture(
    host === HOST &&
      typeof port === "number" &&
      Number.isInteger(port) &&
      port >= 1024 &&
      port <= 65_535 &&
      port !== 5432 &&
      exactHex(runId, 32) &&
      exactHex(password, 64) &&
      database === `acf_fixture_${runId}` &&
      role === `acf_role_${runId}`,
    "CSV PG fixture: missing or invalid handoff",
  );
  return Object.freeze({ host, port, database, role, password, runId });
}

function requireCleanPgStartup(): void {
  // Absent in the runner's dedicated child environment. Don't let libpq defaults
  // or a caller-supplied session/replication mode take part in this handoff.
  requireFixture(
    process.env.PGOPTIONS === undefined &&
      process.env.PGREPLICATION === undefined,
    "CSV PG fixture: inherited database startup settings are not allowed",
  );
}

// No generic DB_* / DATABASE_URL / .env input. pg's endpoint fields and the
// startup options that affect auth/target/session are explicit and non-fallback.
async function requireOwnedSession(
  db: SqlReader,
  fixture: FixtureConnection,
): Promise<void> {
  const [row] = await db.query<{
    database: string;
    role: string;
    sessionRole: string;
    runId: string | null;
    pg16: boolean;
  }>(
    `SELECT pg_catalog.current_database() AS "database", current_user AS "role", session_user AS "sessionRole",
            pg_catalog.current_setting('acf_fixture.run_id', true) AS "runId",
            pg_catalog.current_setting('server_version_num')::int BETWEEN 160000 AND 169999 AS "pg16"`,
  );
  // The run marker must be installed by the container server, never by the client's options.
  requireFixture(
    row?.database === fixture.database &&
      row.role === fixture.role &&
      row.sessionRole === fixture.role &&
      row.runId === fixture.runId &&
      row.pg16 === true,
    "CSV PG fixture: session identity mismatch",
  );
}

async function requireMigratedFixture(db: SqlReader): Promise<void> {
  const [tables] = await db.query<{ migratedTables: boolean }>(
    `SELECT pg_catalog.to_regclass('public.migrations') IS NOT NULL
            AND pg_catalog.to_regclass('public.tasks') IS NOT NULL
            AND pg_catalog.to_regclass('public.task_executions') IS NOT NULL AS "migratedTables"`,
  );
  requireFixture(
    tables?.migratedTables === true,
    "CSV PG fixture: migration relations missing",
  );
  const migrations = await db.query<{ name: string }>(
    "SELECT name FROM public.migrations WHERE name = ANY($1::text[])",
    [REQUIRED_MIGRATIONS],
  );
  const indexes = await db.query<{ name: string }>(
    `SELECT i.relname AS name FROM pg_catalog.pg_index x
     JOIN pg_catalog.pg_class i ON i.oid = x.indexrelid
     WHERE x.indrelid = 'public.task_executions'::regclass AND x.indisvalid AND x.indisready
       AND i.relname::text = ANY($1::text[])`,
    [REQUIRED_INDEXES],
  );
  requireFixture(
    REQUIRED_MIGRATIONS.every((name) =>
      migrations.some((row) => row.name === name),
    ) &&
      REQUIRED_INDEXES.every((name) =>
        indexes.some((row) => row.name === name),
      ),
    "CSV PG fixture: migrations or required indexes are incomplete",
  );
}

async function rawPreflight(fixture: FixtureConnection): Promise<void> {
  // The bundled pg lacks declarations. Type only the narrow surface used here,
  // and load the module only after the dedicated handoff has been validated.
  const { Client } = (await import("pg")) as unknown as {
    Client: new (options: RawPgOptions) => RawPgClient;
  };
  const client = new Client({
    host: fixture.host,
    port: fixture.port,
    database: fixture.database,
    user: fixture.role,
    password: fixture.password,
    ssl: false,
    connectionTimeoutMillis: 2_000,
    query_timeout: 5_500,
    ...STARTUP_OPTIONS,
  });
  const sql: SqlReader = {
    query: async <T>(statement: string, params?: unknown[]) =>
      (await client.query<T>(statement, params)).rows,
  };
  try {
    await client.connect();
    await requireOwnedSession(sql, fixture);
    await requireMigratedFixture(sql);
  } finally {
    await client.end();
  }
}

class CaptureLogger implements Logger {
  private active = false;
  private statements: CapturedSql[] = [];
  begin(): void {
    this.statements = [];
    this.active = true;
  }
  end(): CapturedSql[] {
    this.active = false;
    return this.statements;
  }
  logQuery(sql: string, parameters?: unknown[]): void {
    if (!this.active) return;
    requireFixture(
      this.statements.length < SQL_SAMPLE_MAX,
      "CSV export exceeded the fixture query budget",
    );
    this.statements.push({ sql, params: [...(parameters ?? [])] });
  }
  logQueryError(): void {}
  logQuerySlow(): void {}
  logSchemaBuild(): void {}
  logMigration(): void {}
  log(): void {}
}

function fixtureSource(
  fixture: FixtureConnection,
  logger: CaptureLogger,
): DataSource {
  return new DataSource({
    type: "postgres",
    host: fixture.host,
    port: fixture.port,
    database: fixture.database,
    username: fixture.role,
    password: fixture.password,
    ssl: false,
    schema: "public",
    entities: [TaskExecution, Task, Project, Application],
    synchronize: false,
    migrationsRun: false,
    dropSchema: false,
    installExtensions: false,
    poolSize: 1,
    connectTimeoutMS: 2_000,
    poolErrorHandler: () => undefined,
    extra: { ...STARTUP_OPTIONS, query_timeout: 5_500 },
    logging: false,
    logger,
  });
}

function reader(runner: QueryRunner): SqlReader {
  // EntityManager.query<T> is TypeORM's generic raw-query boundary and retains
  // the QueryRunner. Do not use DataSource.query here (which can pick a pool connection).
  return {
    query: <T>(statement: string, params?: unknown[]) =>
      runner.manager.query<T[]>(statement, params),
  };
}

async function inFixtureTransaction(
  dataSource: DataSource,
  fixture: FixtureConnection,
  run: (runner: QueryRunner, db: SqlReader) => Promise<void>,
): Promise<void> {
  const runner = dataSource.createQueryRunner();
  const db = reader(runner);
  try {
    await dbStep("CSV PG fixture: write session preflight failed", async () => {
      await runner.connect();
      await requireOwnedSession(db, fixture);
      await runner.startTransaction();
      await requireMigratedFixture(db);
      const [empty] = await db.query<{ clean: boolean }>(
        `SELECT NOT EXISTS (SELECT 1 FROM public.tasks)
                AND NOT EXISTS (SELECT 1 FROM public.task_executions) AS clean`,
      );
      requireFixture(
        empty?.clean === true,
        "CSV PG fixture: task tables are not empty",
      );
      const executionColumns = executionListSelectColumns(
        runner.manager.getRepository(TaskExecution),
      );
      const columns = await db.query<{ name: string }>(
        `SELECT column_name AS name FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'task_executions'`,
      );
      // Database names may differ from property names; metadata maps the real projection.
      const names = runner.manager
        .getRepository(TaskExecution)
        .metadata.columns.filter((column) =>
          executionColumns.includes(column.propertyName),
        )
        .map((column) => column.databaseName);
      requireFixture(
        names.every((name) => columns.some((column) => column.name === name)),
        "CSV PG fixture: production projection columns are missing",
      );
    });
    await run(runner, db);
  } finally {
    try {
      if (runner.isTransactionActive) {
        await dbStep("CSV PG fixture: rollback failed", () =>
          runner.rollbackTransaction(),
        );
      }
    } finally {
      await dbStep("CSV PG fixture: session release failed", () =>
        runner.release(),
      );
    }
  }
}

function executionId(rank: number): string {
  const block = Math.floor(rank / 1_600);
  const suffix = (block + 1) * 2_000 - (rank % 1_600);
  return `aaaaaaaa-aaaa-4aaa-8aaa-${String(suffix).padStart(12, "0")}`;
}

function timestamp(rank: number): string {
  const fraction = ["000900", "000400", "000200", "000100"][
    Math.floor(rank / 1_600)
  ];
  return `2026-01-01 00:00:00.${fraction}`;
}

function matchingRank(selected: number): number {
  return 8 * Math.floor(selected / 5) + (selected % 5);
}

async function seedExecutions(
  db: SqlReader,
  count: 1_000 | 5_000,
): Promise<void> {
  const rows = Array.from(
    { length: count + (count === 1_000 ? 1 : 0) },
    (_, rank) => {
      const lane = rank % 8;
      const wrongTask = count === 1_000 ? rank === 1_000 : lane === 7;
      return {
        id: executionId(rank),
        task_id: wrongTask ? NODE_TASK : PYTHON_TASK,
        created_at: timestamp(rank),
        status: count === 5_000 && lane === 6 ? "success" : "failed",
        trigger_type: count === 5_000 && lane === 5 ? "manual" : "cron",
      };
    },
  ).reverse();
  await dbStep("CSV PG fixture: deterministic seed failed", async () => {
    await db.query(
      `INSERT INTO public.tasks (id, name, status, "triggerType", runtime)
       VALUES ($1, 'csv fixture python', 'active', 'api', 'python'),
              ($2, 'csv fixture node', 'active', 'api', 'node')`,
      [PYTHON_TASK, NODE_TASK],
    );
    await db.query(
      `INSERT INTO public.task_executions (id, "taskId", "taskName", status, "triggerType", "createdAt")
       SELECT id, task_id, 'csv fixture', status::public.execution_status_enum, trigger_type, created_at::timestamp
       FROM jsonb_to_recordset($1::jsonb) AS s(id uuid, task_id uuid, status text, trigger_type text, created_at text)`,
      [JSON.stringify(rows)],
    );
  });
}

async function assertMicrosecondBoundary(db: SqlReader): Promise<void> {
  const [row] = await dbStep(
    "CSV PG fixture: timestamp evidence query failed",
    () =>
      db.query<{
        sameMillisecond: boolean;
        differentMicros: boolean;
        oppositeUuid: boolean;
        exactTie: boolean;
      }>(
        `SELECT date_trunc('milliseconds', a."createdAt") = date_trunc('milliseconds', b."createdAt") AS "sameMillisecond",
            a."createdAt" > b."createdAt" AS "differentMicros", a.id < b.id AS "oppositeUuid",
            b."createdAt" = c."createdAt" AS "exactTie"
       FROM public.task_executions a, public.task_executions b, public.task_executions c
      WHERE a.id = $1 AND b.id = $2 AND c.id = $3`,
        [
          executionId(matchingRank(999)),
          executionId(matchingRank(1_000)),
          executionId(matchingRank(1_001)),
        ],
      ),
  );
  expect(row).toEqual({
    sameMillisecond: true,
    differentMicros: true,
    oppositeUuid: true,
    exactTie: true,
  });
}

function normalizedSql(sql: string): string {
  return sql.replace(/"/g, "").replace(/\s+/g, " ").trim().toLowerCase();
}

async function assertSqlSamples(
  db: SqlReader,
  statements: CapturedSql[],
  withJoin: boolean,
): Promise<void> {
  const queries = statements.map((query) => ({
    ...query,
    shape: normalizedSql(query.sql),
  }));
  expect(queries.length).toBeGreaterThan(1);
  for (const { sql, shape } of queries) {
    // Test predicates on the actual executed SQL; don't pin TypeORM's nested
    // DISTINCT/hydration query count for `.take()` with a join.
    requireFixture(
      /^\s*SELECT\b/i.test(sql) &&
        !/[;\u0000]|--|\/\*|\*\//.test(sql) &&
        /\bfrom (?:public\.)?task_executions\b/.test(shape) &&
        !/\b(insert|update|delete|into|alter|drop|truncate|create)\b/.test(
          shape,
        ),
      "CSV PG fixture: captured query is not a replayable execution SELECT",
    );
    expect(/\boffset\b/.test(shape)).toBe(false);
    expect(/\bjoin (?:public\.)?tasks\b/.test(shape)).toBe(withJoin);
    expect(/\be\.taskid\s*=\s*\$\d+\b/.test(shape)).toBe(!withJoin);
    if (withJoin) {
      expect(
        ["e\\.status", "e\\.triggertype", "t\\.runtime"].every((field) =>
          new RegExp(`\\b${field}\\s*=\\s*\\$\\d+\\b`).test(shape),
        ),
      ).toBe(true);
    }
  }
  const cursor = queries.find(({ shape }) =>
    /\(e\.createdat, e\.id\) < \(select c\.createdat, c\.id from (?:public\.)?task_executions c where c\.id = \$\d+\)/.test(
      shape,
    ),
  );
  requireFixture(
    cursor,
    "CSV export didn't issue an exact database-side continuation",
  );
  // Two bounded SELECT samples; no ANALYZE, plan-node, performance or timing gate.
  // Use original SQL + parameters, not a duplicate query or printed diagnostics.
  for (const sample of [queries[0], cursor]) {
    const [plan] = await dbStep("CSV PG fixture: EXPLAIN sample failed", () =>
      db.query<{ "QUERY PLAN": Array<{ Plan?: unknown }> }>(
        `EXPLAIN (FORMAT JSON, COSTS OFF) ${sample.sql}`,
        sample.params,
      ),
    );
    expect(record(plan?.["QUERY PLAN"]?.[0]?.Plan)).toBe(true);
  }
}

async function exportCase(
  runner: QueryRunner,
  db: SqlReader,
  logger: CaptureLogger,
  count: 1_000 | 5_000,
): Promise<void> {
  await seedExecutions(db, count);
  const withJoin = count === 5_000;
  if (withJoin) await assertMicrosecondBoundary(db);
  const execution = new ExecutionRead({
    execRepo: runner.manager.getRepository(TaskExecution),
    taskRepo: runner.manager.getRepository(Task),
    reportRepo: null,
  });
  const chunks: string[] = [];
  logger.begin();
  let statements: CapturedSql[];
  const result = await dbStep(
    "CSV PG fixture: execution export failed",
    async () => {
      try {
        return await execution.streamExecutionsCsv(
          withJoin
            ? { runtime: "python", status: "failed", triggerType: "cron" }
            : { taskId: PYTHON_TASK },
          async (chunk) => {
            chunks.push(chunk);
          },
          withJoin ? { limit: FILTER_LIMIT } : {},
        );
      } finally {
        statements = logger.end();
      }
    },
  );
  const total = withJoin ? FILTER_LIMIT : 1_000;
  expect(result).toEqual({ rows: total, truncated: withJoin });
  expect(chunks[0]).toBe(HEADER);
  const marker = `# truncated at ${FILTER_LIMIT} rows\n`;
  const output = chunks.slice(1);
  if (withJoin) expect(output.pop()).toBe(marker);
  else expect(output).not.toContain(marker);
  const actual: string[] = [];
  for (const block of output) {
    expect(block.endsWith("\n")).toBe(true);
    for (const line of block.slice(0, -1).split("\n")) {
      // Our synthetic values have no comma, quotes or embedded newline.
      const [id, taskId, , status, trigger] = line.split(",");
      expect(
        taskId === PYTHON_TASK && status === "failed" && trigger === "cron",
      ).toBe(true);
      actual.push(id);
    }
  }
  const expected = Array.from({ length: total }, (_, index) =>
    executionId(withJoin ? matchingRank(index) : index),
  );
  expect(new Set(actual).size).toBe(total);
  expect(actual).toEqual(expected);
  await assertSqlSamples(db, statements, withJoin);
}

const mode = process.env[OPT_IN];
const suite = mode === undefined ? describe.skip : describe;
suite("execution CSV on a provisioned isolated PostgreSQL fixture", () => {
  const logger = new CaptureLogger();
  let fixture: FixtureConnection;
  let dataSource: DataSource | undefined;
  beforeAll(async () => {
    fixture = readHandoff(mode, process.env[HANDOFF]);
    requireCleanPgStartup();
    await dbStep("CSV PG fixture: raw preflight failed", () =>
      rawPreflight(fixture),
    );
    await dbStep("CSV PG fixture: TypeORM initialization failed", async () => {
      dataSource = fixtureSource(fixture, logger);
      await dataSource.initialize();
    });
  });
  afterAll(async () => {
    if (dataSource?.isInitialized)
      await dbStep("CSV PG fixture: pool cleanup failed", () =>
        dataSource.destroy(),
      );
  });

  it("exports exactly 1,000 task-scoped rows without a join or truncation", async () => {
    requireFixture(
      dataSource,
      "CSV PG fixture: missing initialized data source",
    );
    await inFixtureTransaction(dataSource, fixture, (runner, db) =>
      exportCase(runner, db, logger, 1_000),
    );
  });
  it("exports the ordered 2,250-row prefix for a 5,000-row filtered source", async () => {
    requireFixture(
      dataSource,
      "CSV PG fixture: missing initialized data source",
    );
    await inFixtureTransaction(dataSource, fixture, (runner, db) =>
      exportCase(runner, db, logger, 5_000),
    );
  });
});

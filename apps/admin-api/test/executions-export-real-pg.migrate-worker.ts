import { join } from "node:path";
import type { DataSourceOptions, Logger, MigrationExecutor } from "typeorm";

const IDENTITY_SQL = `SELECT pg_catalog.current_database() AS "database",
  current_user AS "role", session_user AS "sessionRole",
  pg_catalog.current_setting('acf_fixture.run_id', true) AS "runId",
  pg_catalog.current_setting('server_version_num')::int BETWEEN 160000 AND 169999 AS "pg16"`;
const UUID_EXTENSION_SQL =
  'CREATE EXTENSION IF NOT EXISTS "uuid-ossp" WITH SCHEMA public';
const CONNECTION_KEYS = [
  "database",
  "host",
  "password",
  "port",
  "role",
  "runId",
];

const SILENT_LOGGER: Logger = Object.freeze({
  logQuery(): void {},
  logQueryError(): void {},
  logQuerySlow(): void {},
  logSchemaBuild(): void {},
  logMigration(): void {},
  log(): void {},
});

interface FixtureConnection {
  readonly host: "127.0.0.1";
  readonly port: number;
  readonly database: string;
  readonly role: string;
  readonly password: string;
  readonly runId: string;
}

type FixtureMigrationOptions = Extract<DataSourceOptions, { type: "postgres" }>;

interface CandidateRunner {
  readonly isTransactionActive: boolean;
  query(sql: string): Promise<unknown>;
  release(): Promise<void>;
}

type FixtureExecutor = Pick<MigrationExecutor, "transaction" | "fake"> & {
  executePendingMigrations(): Promise<unknown>;
};

interface MigrationPorts<Source, Runner extends CandidateRunner> {
  /** Opens exactly one candidate, with no writes or reconnect: stage verifies it. */
  openCandidate(options: FixtureMigrationOptions): Promise<{
    source: Source;
    runner: Runner;
    closeSource(): Promise<void>;
  }>;
  /** The real caller must bind TypeORM's public MigrationExecutor to this runner. */
  createMigrationExecutor(source: Source, runner: Runner): FixtureExecutor;
}

type FailureCode =
  | "invalid-connection"
  | "open-failed"
  | "identity-check-failed"
  | "identity-mismatch"
  | "outer-transaction"
  | "extension-failed"
  | "migration-failed"
  | "runner-release-failed"
  | "source-close-failed";

function failure(code: FailureCode): Error {
  return new Error(`CSV fixture migration: ${code}`);
}

async function safeStep<T>(
  code: FailureCode,
  run: () => T | Promise<T>,
): Promise<T> {
  try {
    return await run();
  } catch {
    // Neither causes, driver SQL/parameters, nor adapter diagnostics cross this boundary.
    throw failure(code);
  }
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function lowerHex(value: unknown, length: number): value is string {
  return (
    typeof value === "string" &&
    value.length === length &&
    /^[a-f0-9]+$/.test(value)
  );
}

function validateConnection(value: unknown): FixtureConnection {
  if (!record(value)) throw failure("invalid-connection");
  const keys = Reflect.ownKeys(value);
  if (
    keys.length !== CONNECTION_KEYS.length ||
    !CONNECTION_KEYS.every((key) => keys.includes(key))
  ) {
    throw failure("invalid-connection");
  }
  const { host, port, database, role, password, runId } = value;
  if (
    host !== "127.0.0.1" ||
    typeof port !== "number" ||
    !Number.isInteger(port) ||
    port < 1024 ||
    port > 65_535 ||
    port === 5432 ||
    !lowerHex(runId, 32) ||
    !lowerHex(password, 64) ||
    database !== `acf_fixture_${runId}` ||
    role !== `acf_role_${runId}`
  ) {
    throw failure("invalid-connection");
  }
  return Object.freeze({ host, port, database, role, password, runId });
}

function migrationOptions(fixture: FixtureConnection): FixtureMigrationOptions {
  return {
    type: "postgres",
    host: fixture.host,
    port: fixture.port,
    database: fixture.database,
    username: fixture.role,
    password: fixture.password,
    ssl: false,
    schema: "public",
    entities: [],
    migrations: [join(__dirname, "../src/migrations/*.ts")],
    migrationsTableName: "migrations",
    migrationsTransactionMode: "each",
    poolSize: 1,
    installExtensions: false,
    synchronize: false,
    migrationsRun: false,
    dropSchema: false,
    connectTimeoutMS: 2_000,
    poolErrorHandler: () => undefined,
    extra: {
      options: "-c search_path=public,pg_catalog -c TimeZone=UTC",
      replication: "false",
      sslnegotiation: "postgres",
      client_encoding: "UTF8",
      application_name: "acf-csv-fixture-migration",
    },
    logging: false,
    logger: SILENT_LOGGER,
  };
}

function ownsSession(rows: unknown, fixture: FixtureConnection): boolean {
  if (!Array.isArray(rows) || rows.length !== 1 || !record(rows[0]))
    return false;
  const row = rows[0];
  return (
    row.database === fixture.database &&
    row.role === fixture.role &&
    row.sessionRole === fixture.role &&
    row.runId === fixture.runId &&
    row.pg16 === true
  );
}

/**
 * Fixed UP stage, not a CLI. The trusted launcher supplies a single-use,
 * exclusive session and explicit options without ambient configuration. If
 * openCandidate fails before delivering a lease, it owns partial cleanup.
 * Any shipped adapter must independently pin the endpoint, bound/await its
 * own effects, and never replace the verified runner.
 */
export async function migrateFixtureUp<Source, Runner extends CandidateRunner>(
  connection: unknown,
  ports: MigrationPorts<Source, Runner>,
): Promise<void> {
  const fixture = await safeStep("invalid-connection", () =>
    validateConnection(connection),
  );
  const lease = await safeStep("open-failed", () =>
    ports.openCandidate(migrationOptions(fixture)),
  );
  const { source, runner } = lease;
  const failures: Error[] = [];
  try {
    const owned = await safeStep("identity-check-failed", async () =>
      ownsSession(await runner.query(IDENTITY_SQL), fixture),
    );
    if (!owned) throw failure("identity-mismatch");
    if (
      !(await safeStep(
        "outer-transaction",
        () => runner.isTransactionActive === false,
      ))
    ) {
      throw failure("outer-transaction");
    }
    // Existing production migrations expect uuid_generate_v4(). Bootstrap its
    // extension explicitly after ownership instead of enabling ORM auto-DDL.
    await safeStep("extension-failed", () => runner.query(UUID_EXTENSION_SQL));
    if (
      !(await safeStep(
        "outer-transaction",
        () => runner.isTransactionActive === false,
      ))
    ) {
      throw failure("outer-transaction");
    }
    await safeStep("migration-failed", async () => {
      const executor = ports.createMigrationExecutor(source, runner);
      executor.transaction = "each";
      executor.fake = false;
      await executor.executePendingMigrations();
    });
  } catch (error) {
    // Only errors from failure()/safeStep() can reach this catch.
    if (error instanceof Error) failures.push(error);
    else failures.push(failure("migration-failed"));
  } finally {
    try {
      await runner.release();
    } catch {
      failures.push(failure("runner-release-failed"));
    }
    try {
      await lease.closeSource();
    } catch {
      failures.push(failure("source-close-failed"));
    }
  }
  if (failures.length > 1)
    throw new AggregateError(
      failures,
      "CSV fixture migration: multiple failures",
    );
  if (failures.length === 1) throw failures[0];
}

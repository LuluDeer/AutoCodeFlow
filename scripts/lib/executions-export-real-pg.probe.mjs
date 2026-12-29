const MAX_TIMEOUT_MS = 2_000;
const HOST = "127.0.0.1";
const CONNECTION_KEYS = ["host", "port", "database", "role", "password", "runId"];
const SESSION_OPTIONS = "-c search_path=public,pg_catalog -c TimeZone=UTC";
const STARTUP_TRANSIENT = new Set(["ECONNREFUSED", "57P03"]);
const IDENTITY_SQL = `SELECT pg_catalog.current_database() AS "database",
  current_user AS "role", session_user AS "sessionRole",
  pg_catalog.current_setting('acf_fixture.run_id', true) AS "runId",
  pg_catalog.current_setting('server_version_num')::int BETWEEN 160000 AND 169999 AS "pg16"`;

const REAL_CLOCK = Object.freeze({
  now: () => performance.now(),
  arm: (expire, ms) => setTimeout(expire, Math.ceil(ms)),
  clear: (timer) => clearTimeout(timer),
});

function failure(code) {
  return new Error(`CSV fixture PG probe: ${code}`);
}

function perform(code, run) {
  try { return run(); } catch { throw failure(code); }
}

function requireShape(condition, code) {
  if (!condition) throw failure(code);
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function lowerHex(value, length) {
  return typeof value === "string" && value.length === length && /^[a-f0-9]+$/.test(value);
}

function validatedConnection(connection) {
  try {
    if (!isRecord(connection)) return null;
    const keys = Reflect.ownKeys(connection);
    if (keys.length !== CONNECTION_KEYS.length || !CONNECTION_KEYS.every((key) => keys.includes(key))) return null;
    const { host, port, database, role, password, runId } = connection;
    if (host !== HOST || !Number.isInteger(port) || port < 1024 || port > 65_535 || port === 5432 ||
      !lowerHex(runId, 32) || !lowerHex(password, 64) || database !== `acf_fixture_${runId}` || role !== `acf_role_${runId}`) {
      return null;
    }
    return { host, port, database, role, password, runId };
  } catch {
    return null;
  }
}

function optionsFor(fixture) {
  return Object.freeze({
    host: HOST, port: fixture.port, database: fixture.database, user: fixture.role, password: fixture.password,
    ssl: false, sslnegotiation: "postgres", replication: "false", client_encoding: "UTF8",
    application_name: "acf-csv-fixture-probe", options: SESSION_OPTIONS,
  });
}

function ownsSession(result, fixture) {
  if (!isRecord(result) || !Array.isArray(result.rows) || result.rows.length !== 1 || !isRecord(result.rows[0])) return false;
  const row = result.rows[0];
  return row.database === fixture.database && row.role === fixture.role && row.sessionRole === fixture.role &&
    row.runId === fixture.runId && row.pg16 === true;
}

function isRetryableStartup(error) {
  try {
    return STARTUP_TRANSIENT.has(error?.code);
  } catch {
    return false;
  }
}

/**
 * Builds the frozen local fixture adapter's `(connection, timeoutMs)` callback.
 * openClient(options) is a trusted synchronous factory for a single inert lease,
 * with no connection yet. It must use only the given PG options, a dedicated
 * bounded JavaScript client, and no env, DSN or ambient endpoint selection.
 * It owns partial allocation if it cannot return a lease.
 *
 * The same {deadlineAt, signal} goes to connect(budget), query(sql,budget), and
 * close(budget). deadlineAt is in the performance.now() domain. Only this one
 * fixed readonly identity query is passed to the lease. Connect/query must
 * honor abort and settle only after the in-flight effect stops; close must
 * always run, even with an already-aborted signal (a force-close hint), and
 * resolve only after actual local closure. An uncooperative lease cannot be
 * made bounded by this coordinator: it always awaits completion, never races.
 * clockForTest is a trusted fake monotonic {now,arm,clear}, not a caller option.
 */
export function createExecutionsExportRealPgProbe({ openClient, clockForTest } = {}) {
  requireShape(typeof openClient === "function", "client-factory-required");
  const clock = clockForTest ?? REAL_CLOCK;
  requireShape(["now", "arm", "clear"].every((name) => typeof clock[name] === "function"), "invalid-clock");

  return async function probeOwnedPostgres(connection, timeoutMs) {
    const fixture = validatedConnection(connection);
    requireShape(fixture, "invalid-connection");
    requireShape(Number.isFinite(timeoutMs) && timeoutMs > 0 && timeoutMs <= MAX_TIMEOUT_MS, "invalid-timeout");

    const controller = new AbortController();
    let lastTime = -Infinity;
    function readTime() {
      const time = perform("invalid-clock", () => clock.now());
      requireShape(Number.isFinite(time) && time >= lastTime, "invalid-clock");
      lastTime = time;
      return time;
    }
    const deadlineAt = readTime() + timeoutMs;
    requireShape(Number.isFinite(deadlineAt) && deadlineAt > lastTime, "invalid-clock");
    const budget = Object.freeze({ deadlineAt, signal: controller.signal });
    const isExpired = () => {
      if (controller.signal.aborted) return true;
      if (readTime() < deadlineAt) return false;
      controller.abort();
      return true;
    };

    let armed = false;
    let timer;
    let lease;
    let close;
    let primary;
    let cleanup;
    let clockFailure;
    let result;
    const requireTime = () => requireShape(!isExpired(), "deadline-exceeded");
    try {
      const remaining = Math.max(0, deadlineAt - readTime());
      timer = perform("clock-arm-failed", () => clock.arm(() => controller.abort(), remaining));
      armed = true;
      requireTime();
      lease = perform("client-open-failed", () => openClient(optionsFor(fixture)));
      // Capture cleanup before touching the rest of the trusted lease shape.
      close = perform("invalid-client", () => lease?.close);
      const valid = perform("invalid-client", () => typeof close === "function" &&
        typeof lease.connect === "function" && typeof lease.query === "function");
      requireShape(valid, "invalid-client");
      requireTime();

      let connected = false;
      try {
        await lease.connect(budget);
        connected = true;
      } catch (error) {
        if (isExpired()) throw failure("deadline-exceeded");
        if (!isRetryableStartup(error)) throw failure("connect-failed");
        result = null;
      }
      requireTime();
      if (connected) {
        let observed;
        try { observed = await lease.query(IDENTITY_SQL, budget); } catch {
          requireTime();
          throw failure("query-failed");
        }
        requireTime();
        requireShape(perform("identity-mismatch", () => ownsSession(observed, fixture)), "identity-mismatch");
        result = Object.freeze({ database: fixture.database, role: fixture.role, runId: fixture.runId });
      }
    } catch (error) {
      // Only fixed failures leave the clock/factory/method boundaries above.
      primary = error;
    } finally {
      if (typeof close === "function") {
        try { await close.call(lease, budget); } catch { cleanup = failure("close-failed"); }
      }
      // Keep the timer live through close, and check the clock even if a delayed
      // timer did not dispatch. Never turn a primary stage failure into success.
      try {
        const expired = isExpired();
        if (expired && !primary) primary = failure("deadline-exceeded");
      } catch {
        if (!primary) clockFailure = failure("invalid-clock");
      }
      if (armed) {
        try { clock.clear(timer); } catch { clockFailure ??= failure("clock-clear-failed"); }
      }
    }

    const failures = [primary, cleanup, clockFailure].filter(Boolean);
    if (failures.length > 1) throw new AggregateError(failures, "CSV fixture PG probe: multiple failures");
    if (failures.length === 1) throw failures[0];
    return result;
  };
}

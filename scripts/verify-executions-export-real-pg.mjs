import { openIsolatedPostgresFixture } from "./lib/isolated-postgres-fixture.mjs";

const CSV_SPEC_PATH = "apps/admin-api/test/executions-export-real-pg.e2e-spec.ts";
const FIXTURE_OPERATIONS = [
  "resolveCachedPg16", "createPg16", "inspectContainer", "startContainer",
  "probePostgres", "removeContainer", "now", "sleep",
];
const ABORT_GATED_OPERATIONS = new Set([
  "resolveCachedPg16", "createPg16", "startContainer", "probePostgres", "sleep",
]);

function hasOperations(ops, names) {
  return ops != null && names.every((name) => typeof ops[name] === "function");
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function abortBeforeEffect(signal, onAbort) {
  if (signal?.aborted) {
    onAbort();
    // Never use signal.reason or relay an adapter exception.
    throw new Error("CSV PG verification aborted");
  }
}

function fixtureOperations(ops, signal, onAbort, onCreateUnconfirmed) {
  return Object.fromEntries(FIXTURE_OPERATIONS.map((name) => [name, (...args) => {
    if (ABORT_GATED_OPERATIONS.has(name)) abortBeforeEffect(signal, onAbort);
    // Do not check after create: the helper needs the full returned ID even when
    // the effect was already in flight at cancellation. Inspection and removal
    // remain available to the helper's cleanup when the signal is aborted.
    if (name === "createPg16") {
      onCreateUnconfirmed(true);
      return (async () => {
        const id = await ops.createPg16(...args);
        if (isLowerHex(id, 64)) onCreateUnconfirmed(false);
        return id;
      })();
    }
    return ops[name](...args);
  }]));
}

function isLowerHex(value, length) {
  return typeof value === "string" && value.length === length && /^[a-f0-9]+$/.test(value);
}

function ownsConnection(observed, connection) {
  return isRecord(observed) && observed.database === connection.database &&
    observed.role === connection.role && observed.runId === connection.runId;
}

function validateReport(report) {
  return isRecord(report) && report.specPath === CSV_SPEC_PATH && report.suites === 1 &&
    Number.isSafeInteger(report.passed) && report.passed > 0 &&
    report.total === report.passed && report.failed === 0 && report.skipped === 0;
}

/**
 * The inert orchestration layer for the one executions CSV/Postgres integration test.
 * No default adapter or executable entry point: the future trusted adapter supplies
 * bounded operations, already pinned to the authorized local fixture, not argv or SQL.
 *
 * - csvSpecExists(repoRelativeSpecPath) returns true only for the fixed file.
 * - newFixtureIdentity() returns fresh runId/password for the common PG helper.
 * - fixtureOps is the common helper's semantic PG16 lifecycle adapter.
 * - verifyOwnership(connection, signal) returns the live {database, role, runId}.
 * - migrateUp(connection, signal) resolves on successful fixed UP, rejects otherwise.
 * - runCsvSpec(repoRelativeSpecPath, connection, signal) returns actual {specPath,
 *   suites, total, passed, failed, skipped}; paths use the fixed repo-relative form.
 *
 * Each operation must settle only once its effects have stopped, including on abort.
 * Cancellation never races an in-flight promise or disables cleanup. A rejection
 * before an abort checkpoint is a stage failure, not automatically a cancellation.
 * Diagnostics are fixed status/stage/code fields and flags only; no connection,
 * abort reason or causes escape. possibleResidue means create did not confirm an ID.
 */
export async function verifyExecutionsExportRealPg(ops, { enabled = false, signal } = {}) {
  if (enabled !== true) return { status: "skipped", code: "not-enabled" };
  if (signal !== undefined && !(signal instanceof AbortSignal)) {
    return { status: "failed", stage: "preflight", code: "invalid-signal" };
  }
  if (signal?.aborted) return { status: "aborted", stage: "preflight" };

  let stage = "preflight";
  let code = "operation-failed";
  let observedAbort = false;
  let lease;
  let result;
  let cleanupFailed = false;
  let possibleResidue = false;
  const onAbort = () => { observedAbort = true; };
  const checkAbort = () => abortBeforeEffect(signal, onAbort);

  try {
    if (!hasOperations(ops, ["csvSpecExists", "newFixtureIdentity", "verifyOwnership", "migrateUp", "runCsvSpec"])) {
      return { status: "failed", stage, code: "invalid-adapter" };
    }
    const fixtureOps = ops.fixtureOps;
    if (!hasOperations(fixtureOps, FIXTURE_OPERATIONS)) {
      return { status: "failed", stage, code: "invalid-adapter" };
    }
    checkAbort();
    const exists = await ops.csvSpecExists(CSV_SPEC_PATH);
    checkAbort();
    if (exists !== true) return { status: "failed", stage, code: "missing-spec" };

    stage = "identity";
    checkAbort();
    const identity = await ops.newFixtureIdentity();
    checkAbort();
    const runId = identity?.runId;
    const password = identity?.password;
    if (!isLowerHex(runId, 32) || !isLowerHex(password, 64)) {
      return { status: "failed", stage, code: "invalid-identity" };
    }

    stage = "fixture";
    checkAbort();
    lease = await openIsolatedPostgresFixture(
      fixtureOperations(fixtureOps, signal, onAbort, (unconfirmed) => { possibleResidue = unconfirmed; }),
      { runId, password },
    );
    checkAbort();

    stage = "ownership";
    checkAbort();
    const observed = await ops.verifyOwnership(lease.connection, signal);
    checkAbort();
    if (!ownsConnection(observed, lease.connection)) {
      code = "identity-mismatch";
      throw new Error();
    }

    stage = "migration";
    checkAbort();
    await ops.migrateUp(lease.connection, signal);
    checkAbort();

    stage = "csv-spec";
    checkAbort();
    const report = await ops.runCsvSpec(CSV_SPEC_PATH, lease.connection, signal);
    checkAbort();
    if (!validateReport(report)) {
      code = "invalid-spec-result";
      throw new Error();
    }
    result = { status: "passed", passed: report.passed };
  } catch (error) {
    // An aggregate from the existing helper means startup + its internal
    // cleanup both failed. Never copy its errors or any raw rejection outward.
    if (stage === "fixture" && !lease && error instanceof AggregateError) cleanupFailed = true;
    result = observedAbort ? { status: "aborted", stage } : { status: "failed", stage, code };
  } finally {
    if (lease) {
      try {
        await lease.close();
      } catch {
        cleanupFailed = true;
      }
    }
  }

  if (result.status === "passed") {
    if (cleanupFailed) return { status: "failed", stage: "cleanup", code: "cleanup-failed" };
    if (signal?.aborted) return { status: "aborted", stage: "cleanup" };
  }
  if (possibleResidue) return { ...result, possibleResidue: true };
  return cleanupFailed ? { ...result, cleanupFailed: true } : result;
}

function isCanonicalSocketPath(path) {
  if (typeof path !== "string" || !path.startsWith("/") || /[\p{Cc}:\\]/u.test(path)) return false;
  return path.slice(1).split("/").every((segment) => segment !== "" && segment !== "." && segment !== "..");
}

/**
 * Library entry only. Accepts an explicit argument tail, never process state.
 * The socket path is checked lexically, not resolved or authorized here. A
 * trusted createOps must verify the local endpoint before any real operations
 * and own any factory-side effects until it settles.
 */
export async function runExecutionsExportRealPgEntry(args, options = {}) {
  const failed = (code) => ({ status: "failed", stage: "preflight", code });
  let socketPath;
  try {
    if (Array.isArray(args) && args.length === 0) return { status: "skipped", code: "not-enabled" };
    if (!Array.isArray(args) || args.length !== 3 || args[0] !== "--enable" || args[1] !== "--socket-path") {
      return failed("invalid-arguments");
    }
    socketPath = args[2];
    if (!isCanonicalSocketPath(socketPath)) return failed("invalid-arguments");
  } catch {
    return failed("invalid-arguments");
  }

  let signal;
  let createOps;
  try {
    signal = options?.signal;
    if (signal !== undefined && !(signal instanceof AbortSignal)) return failed("invalid-signal");
    if (signal?.aborted) return { status: "aborted", stage: "preflight" };
    createOps = options?.createOps;
    if (signal?.aborted) return { status: "aborted", stage: "preflight" };
  } catch {
    return failed("invalid-entry-options");
  }
  if (createOps === undefined) return failed("runtime-unavailable");
  if (typeof createOps !== "function") return failed("invalid-entry-options");

  let ops;
  try {
    ops = await createOps(Object.freeze({ socketPath }));
    if (signal?.aborted) return { status: "aborted", stage: "preflight" };
  } catch {
    // No factory errors, raw args, or abort reason may leave the boundary.
    return failed("factory-failed");
  }
  return verifyExecutionsExportRealPg(ops, { enabled: true, signal });
}

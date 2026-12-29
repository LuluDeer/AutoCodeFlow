// This module owns the PG16 fixture lifecycle, not a Docker or PostgreSQL client.
// All effects are narrow operations supplied by a trusted runner. Loading it is inert.

const PG16_DIGEST = "sha256:0cefaabd882e42bcb2a2f3dc56d3ce4770560ba62fd7f197f1a2e008fd5731ab";
export const CACHED_PG16_REFERENCE = `docker.io/library/postgres@${PG16_DIGEST}`;
export const PG_FIXTURE_RUN_LABEL = "org.autocodeflow.fixture.run-id";

const CACHE_REPO_DIGESTS = new Set([
  CACHED_PG16_REFERENCE,
  `postgres@${PG16_DIGEST}`,
]);
const CONTAINER_ID = /^[a-f0-9]{64}$/;
const IMAGE_ID = /^sha256:[a-f0-9]{64}$/;
const RUN_ID = /^[a-f0-9]{32}$/;
const HOST = "127.0.0.1";
const PG_PORT_KEY = "5432/tcp";
const READINESS_WINDOW_MS = 30_000;
const PROBE_TIMEOUT_MS = 2_000;
const RETRY_MS = 500;
const MAX_PROBES = 60;

function requireShape(condition, message) {
  if (!condition) throw new Error(message);
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

async function step(stage, effect) {
  try {
    return await effect();
  } catch {
    // Adapter errors may contain command arguments or credentials. Report only
    // the safe stage label rather than exporting a raw error or nested cause.
    throw new Error(`PG fixture ${stage} failed`);
  }
}

function assertOwned(state, identity) {
  requireShape(
    isRecord(state) && state.id === identity.id &&
      state.imageId === identity.imageId && state.runLabel === identity.runId,
    "PG fixture container ownership could not be verified",
  );
}

function boundPort(state) {
  requireShape(
    state.status === "running" && state.running === true,
    "PG fixture container is not running",
  );
  const ports = state.ports;
  const bindings = isRecord(ports) && Object.hasOwn(ports, PG_PORT_KEY)
    ? ports[PG_PORT_KEY]
    : null;
  const binding = Array.isArray(bindings) && bindings.length === 1 ? bindings[0] : null;
  requireShape(
    isRecord(binding) && Object.keys(ports).length === 1 && binding.hostIp === HOST &&
      typeof binding.hostPort === "string" && /^[1-9][0-9]{3,4}$/.test(binding.hostPort),
    "PG fixture requires exactly one IPv4 loopback port binding",
  );
  const port = Number(binding.hostPort);
  requireShape(
    String(port) === binding.hostPort && port >= 1024 && port <= 65_535 && port !== 5432,
    "PG fixture requires a non-default dynamic host port",
  );
  return port;
}

async function waitForOwnedPostgres(ops, connection) {
  let lastTime = -Infinity;
  const now = () => {
    let time;
    try {
      time = ops.now();
    } catch {
      throw new Error("PG fixture clock failed");
    }
    requireShape(Number.isFinite(time) && time >= lastTime, "Invalid PG fixture clock");
    lastTime = time;
    return time;
  };
  const deadline = now() + READINESS_WINDOW_MS;
  for (let attempt = 1; attempt <= MAX_PROBES; attempt++) {
    const remaining = deadline - now();
    if (remaining <= 0) break;
    // The runner must impose this deadline on the TCP/SQL operation including connect.
    const observed = await step("readiness probe", () =>
      ops.probePostgres(connection, Math.min(remaining, PROBE_TIMEOUT_MS)));
    const timeLeft = deadline - now();
    if (timeLeft <= 0) break;
    if (observed !== null) {
      requireShape(
        isRecord(observed) && observed.database === connection.database &&
          observed.role === connection.role && observed.runId === connection.runId,
        "PG fixture readiness identity does not match the target database, role and run",
      );
      return;
    }
    if (attempt < MAX_PROBES) {
      await step("readiness delay", () => ops.sleep(Math.min(timeLeft, RETRY_MS)));
    }
  }
  throw new Error("PG fixture did not become ready within its time and attempt budget");
}

/**
 * Open a short-lived PG16 fixture. The runner generates a fresh 32-hex run ID and a
 * separate 64-hex password and supplies only trusted operations:
 * - resolveCachedPg16() -> { imageId, repoDigests }; fixed, offline lookup only.
 * - createPg16({ imageId, runId, database, role, password }) -> full container ID;
 *   use PG_FIXTURE_RUN_LABEL, a server-side run marker, and a Docker-assigned IPv4
 *   loopback binding for 5432/tcp. Return the ID from create, not a later name lookup.
 * - inspectContainer(id) -> { id, imageId, runLabel, status, running, ports } where
 *   status/running are normalized from Docker's .State.Status/.State.Running and ports
 *   maps container port/protocol keys to arrays of { hostIp, hostPort: string }.
 *   Return null only for a positively identified "no such container"; reject on
 *   inspection or transport errors. Cleanup accepts null, startup does not. A
 *   successful removal is followed by this same check, which must return null.
 * - startContainer(id), removeContainer(id): act on that full ID only.
 * - probePostgres(connection, timeoutMs) -> { database, role, runId } from the
 *   connected database session; null only for retryable startup, never a boolean.
 * - now(), sleep(ms): monotonic clock and delay. All effects must be bounded by the
 *   runner and reject without logging secrets. No command/SQL access is passed out.
 *   Adapter errors are reported only by stage; raw diagnostics stay in the runner.
 *
 * Returns read-only connection data and an idempotent close(). The runner should
 * retain close() and pass only connection data to the test process.
 */
export async function openIsolatedPostgresFixture(ops, { runId, password }) {
  requireShape(
    typeof runId === "string" && runId.length === 32 && RUN_ID.test(runId),
    "Invalid PG fixture run ID",
  );
  requireShape(
    typeof password === "string" && password.length === 64 && CONTAINER_ID.test(password),
    "Invalid PG fixture password shape",
  );
  requireShape(
    isRecord(ops) && [
      "resolveCachedPg16", "createPg16", "inspectContainer", "startContainer",
      "probePostgres", "removeContainer", "now", "sleep",
    ].every((name) => typeof ops[name] === "function"),
    "Missing required PG fixture operations",
  );

  const cached = await step("cached image lookup", () => ops.resolveCachedPg16());
  requireShape(
    isRecord(cached) && typeof cached.imageId === "string" && cached.imageId.length === 71 &&
      IMAGE_ID.test(cached.imageId) && Array.isArray(cached.repoDigests) &&
      cached.repoDigests.some((value) => CACHE_REPO_DIGESTS.has(value)),
    "Fixed PG16 image is not available in the trusted local cache",
  );
  const { imageId } = cached;
  const database = `acf_fixture_${runId}`;
  const role = `acf_role_${runId}`;
  const id = await step("creation (cleanup not attempted; possible residue)", () =>
    ops.createPg16(Object.freeze({ imageId, runId, database, role, password })));
  requireShape(
    typeof id === "string" && id.length === 64 && CONTAINER_ID.test(id),
    "PG fixture creation did not return a full container ID; cleanup not attempted; possible residue",
  );
  const identity = Object.freeze({ id, imageId, runId });
  let closing;
  const close = () => {
    if (!closing) {
      closing = (async () => {
        const state = await step("cleanup inspection", () => ops.inspectContainer(id));
        if (state === null) return;
        assertOwned(state, identity);
        await step("removal", () => ops.removeContainer(id));
        requireShape(
          await step("post-removal inspection", () => ops.inspectContainer(id)) === null,
          "PG fixture removal was not confirmed",
        );
      })();
    }
    return closing;
  };

  try {
    const created = await step("pre-start inspection", () => ops.inspectContainer(id));
    assertOwned(created, identity);
    requireShape(
      created.status === "created" && created.running === false,
      "PG fixture container is not in the created state",
    );
    await step("start", () => ops.startContainer(id));
    const state = await step("post-start inspection", () => ops.inspectContainer(id));
    assertOwned(state, identity);
    const port = boundPort(state);
    const connection = Object.freeze({ host: HOST, port, database, role, password, runId });
    await waitForOwnedPostgres(ops, connection);
    return Object.freeze({ connection, close });
  } catch (error) {
    try {
      await close();
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], "PG fixture startup and cleanup failed", {
        cause: error,
      });
    }
    throw error;
  }
}

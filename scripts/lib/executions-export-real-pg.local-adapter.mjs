import { lstat, realpath } from "node:fs/promises";
import { request as nodeRequest } from "node:http";
import { posix } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { CACHED_PG16_REFERENCE, PG_FIXTURE_RUN_LABEL } from "./isolated-postgres-fixture.mjs";

const API = "/v1.57";
const LOOPBACK = "127.0.0.1";
const PG_PORT = "5432/tcp";
const RUN_SETTING = "acf_fixture.run_id";
const MAX_BODY_BYTES = 1024 * 1024;
const MAX_HEADER_BYTES = 16 * 1024;
const REQUEST_DEADLINE_MS = 5_000;
const CONTAINER_STATES = ["created", "running", "paused", "restarting", "removing", "exited", "dead"];
const PINNED_DIGEST = CACHED_PG16_REFERENCE.slice(CACHED_PG16_REFERENCE.indexOf("@") + 1);
const SHORT_REFERENCE = `postgres@${PINNED_DIGEST}`;
const LIBRARY_REFERENCE = `library/postgres@${PINNED_DIGEST}`;

function reject(code) {
  throw new Error(`Local CSV PG adapter: ${code}`);
}

function requireCondition(condition, code) {
  if (!condition) reject(code);
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function fullHex(value, size) {
  return typeof value === "string" && value.length === size && /^[a-f0-9]+$/.test(value);
}

function isLocalSocketPath(socketPath) {
  return typeof socketPath === "string" && socketPath.startsWith("/") &&
    !socketPath.startsWith("//") && !socketPath.endsWith("/") && socketPath !== "/" &&
    !/[\p{Cc}:\\]/u.test(socketPath) && posix.normalize(socketPath) === socketPath;
}

async function checkLocalSocket(socketPath) {
  try {
    if (await realpath(socketPath) === socketPath && (await lstat(socketPath)).isSocket()) return true;
  } catch {
    // Never expose raw FS paths or platform messages through the adapter.
  }
  return false;
}

/** Private transport: callers of the fixtureOps never control the method, path, socket, or body. */
function exchange(request, { socketPath, method, path, body, deadlineMs }) {
  return new Promise((resolve, fail) => {
    let req;
    let response;
    let done = false;
    let responseDone = false;
    let responseClosed = false;
    let reqClosed = false;
    let failed;
    let result;
    let size = 0;
    const chunks = [];
    const started = performance.now();
    const timer = setTimeout(() => stop("request-deadline"), deadlineMs);

    function unlistenResponse() {
      if (!response) return;
      response.off("data", onData);
      response.off("end", onEnd);
      response.off("aborted", onAborted);
      response.off("error", onResponseError);
      response.off("close", onResponseClose);
    }
    function finish() {
      // With agent:false, the request owns its socket. Never settle a timed-out
      // mutation while its local request is still open. This cannot cancel a
      // mutation the daemon already received; the caller must not guess/retry.
      if (done || !reqClosed || (response && !responseClosed) || (!failed && !responseDone)) return;
      done = true;
      clearTimeout(timer);
      unlistenResponse();
      if (req) {
        req.off("error", onRequestError);
        req.off("close", onRequestClose);
        req.off("response", onResponse);
      }
      if (failed) fail(new Error(`Local CSV PG adapter: ${failed}`));
      else resolve(result);
    }
    function stop(code) {
      if (done || failed) return;
      failed = code;
      if (response && !response.destroyed) response.destroy();
      if (req && !req.destroyed) req.destroy();
      finish();
    }
    function onRequestError() { stop("request-failed"); }
    function onRequestClose() {
      reqClosed = true;
      // An existing IncomingMessage has its own terminal events. In particular,
      // don't infer that its body ended (or failed) from the request close order.
      if (!failed && !response) stop("request-incomplete");
      finish();
    }
    function onResponseError() { stop("response-failed"); }
    function onAborted() { stop("response-incomplete"); }
    function onResponseClose() {
      responseClosed = true;
      if (!responseDone) stop("response-incomplete");
      finish();
    }
    function onData(chunk) {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) { stop("response-too-large"); return; }
      chunks.push(chunk);
    }
    function onEnd() {
      if (failed) return;
      if (response.complete !== true) { stop("response-incomplete"); return; }
      if (performance.now() - started >= deadlineMs) { stop("request-deadline"); return; }
      responseDone = true;
      result = { status: response.statusCode, body: Buffer.concat(chunks).toString("utf8") };
      finish();
    }
    function onResponse(incoming) {
      response = incoming;
      response.on("error", onResponseError);
      response.on("aborted", onAborted);
      response.on("close", onResponseClose);
      if (failed) { response.destroy(); return; }
      const length = response.headers["content-length"];
      if (length !== undefined && (typeof length !== "string" || !/^[0-9]+$/.test(length))) {
        stop("invalid-response-length");
        return;
      }
      if (length !== undefined && Number(length) > MAX_BODY_BYTES) {
        stop("response-too-large");
        return;
      }
      response.on("data", onData);
      response.on("end", onEnd);
    }

    try {
      req = request({ socketPath, method, path, agent: false, maxHeaderSize: MAX_HEADER_BYTES,
        headers: body === undefined ? undefined : { "content-type": "application/json", "content-length": Buffer.byteLength(body) },
      });
      req.on("error", onRequestError);
      req.on("close", onRequestClose);
      req.on("response", onResponse);
      req.end(body);
    } catch {
      if (req === undefined) reqClosed = true;
      stop("request-failed");
    }
  });
}

function decodeObject(response, status, code) {
  requireCondition(response.status === status, code);
  let value;
  try { value = JSON.parse(response.body); } catch { reject(code); }
  requireCondition(isRecord(value), code);
  return value;
}

function publishedPorts(raw) {
  if (!isRecord(raw) || Object.keys(raw).length !== 1 || !Object.hasOwn(raw, PG_PORT)) return {};
  const entries = raw[PG_PORT];
  if (!Array.isArray(entries) || entries.length !== 1) return {};
  const entry = entries[0];
  if (!isRecord(entry) || entry.HostIp !== LOOPBACK || typeof entry.HostPort !== "string" ||
    !/^[1-9][0-9]{3,4}$/.test(entry.HostPort)) return {};
  const port = Number(entry.HostPort);
  if (String(port) !== entry.HostPort || port < 1024 || port > 65_535 || port === 5432) return {};
  return { [PG_PORT]: [{ hostIp: LOOPBACK, hostPort: entry.HostPort }] };
}

/**
 * A single-use fixtureOps implementation for the existing CSV verification helper.
 * Import/factory are inert. The trusted caller supplies its independently authorized
 * absolute Unix socket path; no defaults, environment, URI, or context lookup. The
 * real validator rejects paths resolved to a different target and checks the Unix
 * socket type. It is a path check, not daemon authentication: the caller is
 * responsible for trusting the socket and its directory. The exchange deadline
 * covers the HTTP request/response, not the preceding local FS path check.
 * Transport destruction relies on node:http's normal close events (including
 * in stubs); a local close does not guarantee cancellation inside the daemon.
 * probeOwnedPostgres is a trusted, bounded semantic probe, not a SQL executor; it
 * must wait for its own effects to settle before returning. No PG client is built here.
 * testTransport is an optional trusted pair { validateSocket, requestLocal } for
 * offline testing, not CLI input; requestLocal follows the node:http request API.
 */
export function createExecutionsExportRealPgLocalFixtureOps({
  socketPath, probeOwnedPostgres, testTransport,
} = {}) {
  requireCondition(isLocalSocketPath(socketPath), "invalid-local-socket-path");
  requireCondition(typeof probeOwnedPostgres === "function", "probe-required");
  requireCondition(testTransport === undefined || (typeof testTransport?.requestLocal === "function" &&
    typeof testTransport.validateSocket === "function" &&
    (testTransport.deadlineMs === undefined || (Number.isSafeInteger(testTransport.deadlineMs) &&
      testTransport.deadlineMs > 0 && testTransport.deadlineMs <= REQUEST_DEADLINE_MS))), "invalid-test-transport");
  const validateSocket = testTransport === undefined ? checkLocalSocket : testTransport.validateSocket;
  const requestLocal = testTransport === undefined ? nodeRequest : testTransport.requestLocal;
  const deadlineMs = testTransport?.deadlineMs ?? REQUEST_DEADLINE_MS;

  let cachedId;
  let createAttempted = false;
  let startAttempted = false;
  let removeAttempted = false;
  let owned;
  let verifiedPort;

  async function call(method, path, body) {
    let valid;
    try { valid = await validateSocket(socketPath); } catch { reject("authorized-socket-unavailable"); }
    requireCondition(valid === true, "authorized-socket-unavailable");
    return exchange(requestLocal, { socketPath, method, path, body, deadlineMs });
  }

  function assertCreatedId(id) {
    requireCondition(fullHex(id, 64) && id === owned?.id, "unowned-container-id");
  }

  async function inspectContainer(id) {
    assertCreatedId(id);
    verifiedPort = undefined;
    const response = await call("GET", `${API}/containers/${id}/json`);
    if (response.status === 404) {
      const data = decodeObject(response, 404, "container-inspect-failed");
      requireCondition(data.message === `No such container: ${id}`, "container-absence-unconfirmed");
      return null;
    }
    const raw = decodeObject(response, 200, "container-inspect-failed");
    requireCondition(raw.Id === owned.id && raw.Image === owned.imageId &&
      raw.Config?.Labels?.[PG_FIXTURE_RUN_LABEL] === owned.runId, "container-ownership-mismatch");
    requireCondition(CONTAINER_STATES.includes(raw.State?.Status) && typeof raw.State?.Running === "boolean",
      "invalid-container-state");
    const ports = publishedPorts(raw.NetworkSettings?.Ports);
    if (raw.State.Status === "running" && raw.State.Running && ports[PG_PORT]) {
      verifiedPort = Number(ports[PG_PORT][0].hostPort);
    }
    return { id: raw.Id, imageId: raw.Image, runLabel: owned.runId,
      status: raw.State.Status, running: raw.State.Running, ports };
  }

  return Object.freeze({
    async resolveCachedPg16() {
      requireCondition(!createAttempted, "cache-lookup-after-create");
      cachedId = undefined;
      const data = decodeObject(await call("GET", `${API}/images/${CACHED_PG16_REFERENCE}/json`), 200, "fixed-image-unavailable");
      const repoDigests = Array.isArray(data.RepoDigests)
        ? [...new Set(data.RepoDigests.flatMap((value) => {
          if (value === LIBRARY_REFERENCE) return [CACHED_PG16_REFERENCE];
          return value === CACHED_PG16_REFERENCE || value === SHORT_REFERENCE ? [value] : [];
        }))] : [];
      // Scope of the verified local deployment: Linux/arm64 only. Do not infer an
      // amd64 cache or compatibility from the multi-platform registry digest.
      requireCondition(typeof data.Id === "string" && data.Id.startsWith("sha256:") && fullHex(data.Id.slice(7), 64) &&
        data.Os === "linux" && data.Architecture === "arm64" && repoDigests.length > 0, "fixed-image-identity-mismatch");
      cachedId = data.Id;
      return { imageId: data.Id, repoDigests };
    },
    async createPg16(identity) {
      requireCondition(!createAttempted, "create-already-attempted");
      const { imageId, runId, database, role, password } = identity ?? {};
      requireCondition(cachedId !== undefined && imageId === cachedId && fullHex(runId, 32) && fullHex(password, 64) &&
        database === `acf_fixture_${runId}` && role === `acf_role_${runId}`, "invalid-create-identity");
      createAttempted = true;
      // No registry operations, host mounts, named volumes, or Docker socket mount.
      // The image's default anonymous PG data volume is included in removal below.
      const payload = {
        Image: imageId,
        Env: [`POSTGRES_DB=${database}`, `POSTGRES_USER=${role}`, `POSTGRES_PASSWORD=${password}`],
        Cmd: ["postgres", "-c", `${RUN_SETTING}=${runId}`],
        Labels: { [PG_FIXTURE_RUN_LABEL]: runId },
        ExposedPorts: { [PG_PORT]: {} },
        HostConfig: { NetworkMode: "bridge", PublishAllPorts: false, AutoRemove: false,
          PortBindings: { [PG_PORT]: [{ HostIp: LOOPBACK, HostPort: "" }] } },
      };
      const data = decodeObject(await call("POST", `${API}/containers/create`, JSON.stringify(payload)), 201,
        "create-unconfirmed");
      requireCondition(fullHex(data.Id, 64), "create-unconfirmed");
      owned = { id: data.Id, imageId, runId, database, role, password };
      return data.Id;
    },
    inspectContainer,
    async startContainer(id) {
      assertCreatedId(id);
      requireCondition(!startAttempted && !removeAttempted, "start-already-attempted");
      startAttempted = true;
      const state = await inspectContainer(id);
      requireCondition(state?.status === "created" && state.running === false && !removeAttempted, "start-ownership-unconfirmed");
      const result = await call("POST", `${API}/containers/${id}/start`);
      requireCondition(result.status === 204, "start-failed");
    },
    async removeContainer(id) {
      assertCreatedId(id);
      requireCondition(!removeAttempted, "removal-already-attempted");
      removeAttempted = true;
      // Identity for inspection/removal doesn't need to retain the password.
      owned.password = undefined;
      if (await inspectContainer(id) === null) return;
      verifiedPort = undefined;
      const result = await call("DELETE", `${API}/containers/${id}?force=1&v=1`);
      requireCondition(result.status === 204, "removal-failed");
    },
    async probePostgres(connection, timeoutMs) {
      // The verified binding is the latest trusted inspect snapshot, not proof
      // that this TCP endpoint is live. Only a matching live PG session may
      // authorize readiness, via the narrow callback below.
      requireCondition(owned && !removeAttempted && verifiedPort !== undefined &&
        connection?.host === LOOPBACK && connection.port === verifiedPort && connection.database === owned.database &&
        connection.role === owned.role && connection.password === owned.password && connection.runId === owned.runId &&
        Number.isFinite(timeoutMs) && timeoutMs > 0 && timeoutMs <= 2_000, "probe-ownership-unconfirmed");
      const input = Object.freeze({ host: LOOPBACK, port: verifiedPort, database: owned.database,
        role: owned.role, password: owned.password, runId: owned.runId });
      let observed;
      try { observed = await probeOwnedPostgres(input, timeoutMs); } catch { reject("probe-failed"); }
      if (observed === null) return null;
      requireCondition(isRecord(observed) && observed.database === owned.database && observed.role === owned.role &&
        observed.runId === owned.runId, "probe-identity-mismatch");
      return { database: owned.database, role: owned.role, runId: owned.runId };
    },
    now: () => performance.now(),
    sleep: (ms) => delay(ms),
  });
}

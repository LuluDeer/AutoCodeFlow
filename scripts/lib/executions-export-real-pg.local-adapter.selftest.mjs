import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import { createExecutionsExportRealPgLocalFixtureOps } from "./executions-export-real-pg.local-adapter.mjs";
import { openIsolatedPostgresFixture } from "./isolated-postgres-fixture.mjs";

const SOCKET = "/tmp/acf-test/docker.sock";
const BASE = "/v1.57";
const DIGEST = "sha256:0cefaabd882e42bcb2a2f3dc56d3ce4770560ba62fd7f197f1a2e008fd5731ab";
const REF = `docker.io/library/postgres@${DIGEST}`;
const IMAGE = `sha256:${"a".repeat(64)}`; // deliberately not the registry digest
const ID = "b".repeat(64);
const FOREIGN = "c".repeat(64);
const RUN = "d".repeat(32);
const PASS = "e".repeat(64);
const LABEL = "org.autocodeflow.fixture.run-id";
const WHO = { database: `acf_fixture_${RUN}`, role: `acf_role_${RUN}`, runId: RUN };
const CREATE = { imageId: IMAGE, ...WHO, password: PASS };
const CACHE = `${BASE}/images/${REF}/json`;
const CONTAINER = `${BASE}/containers/${ID}`;
const INSPECT = `${CONTAINER}/json`;
const CREATE_PATH = `${BASE}/containers/create`;
const START = `${CONTAINER}/start`;
const REMOVE = `${CONTAINER}?force=1&v=1`;
const PORTS = { "5432/tcp": [{ HostIp: "127.0.0.1", HostPort: "39231" }] };

function assertStage(promise, stage) {
  return assert.rejects(promise, (error) => error instanceof Error &&
    error.message === `Local CSV PG adapter: ${stage}` && !Object.hasOwn(error, "cause"));
}

function fake(options = {}) {
  const requests = [];
  const validations = [];
  const objects = [];
  const probes = [];
  let status = "created";
  let exists = false;
  let matchedPayload;
  let requestsDestroyed = 0;
  let responsesDestroyed = 0;
  const routes = () => requests.map(({ method, path }) => [method, path]);
  function answer(method, path, body) {
    const override = options.answer?.({ method, path, status, exists });
    if (override !== undefined) return override;
    if (method === "GET" && path === CACHE) return { status: 200, body: {
      Id: IMAGE, RepoDigests: [`postgres@${DIGEST}`], Os: "linux", Architecture: "arm64",
    } };
    if (method === "POST" && path === CREATE_PATH) {
      const payload = JSON.parse(body);
      matchedPayload = { ...payload, Env: payload.Env.map((entry) => entry.startsWith("POSTGRES_PASSWORD=")
        ? { passwordMatches: entry === `POSTGRES_PASSWORD=${PASS}` } : entry) };
      exists = true;
      return { status: 201, body: { Id: ID } };
    }
    if (method === "GET" && path === INSPECT) {
      if (!exists) return { status: 404, body: { message: `No such container: ${ID}` } };
      const inspected = { Id: ID, Image: IMAGE, Config: { Labels: { [LABEL]: RUN } }, State: {
        Status: status, Running: status === "running",
      }, NetworkSettings: { Ports: status === "running" ? PORTS : null } };
      return { status: 200, body: options.inspect?.(inspected) ?? inspected };
    }
    if (method === "POST" && path === START) { status = "running"; return { status: 204 }; }
    if (method === "DELETE" && path === REMOVE) { exists = false; return { status: 204 }; }
    throw new Error("unexpected wire operation");
  }
  function requestLocal(requestOptions) {
    requests.push(requestOptions);
    const req = new EventEmitter();
    objects.push(req);
    let res;
    let closed = false;
    let responseClosed = false;
    const closeRequest = () => {
      if (closed) return;
      closed = true;
      req.emit("close");
    };
    const closeResponse = () => {
      if (responseClosed) return;
      responseClosed = true;
      res.emit("close");
    };
    req.destroy = () => {
      if (req.destroyed) return;
      req.destroyed = true;
      requestsDestroyed++;
      queueMicrotask(closeRequest);
    };
    req.end = (body) => {
      const result = answer(requestOptions.method, requestOptions.path, body);
      queueMicrotask(() => {
        if (result.hangBeforeResponse) return;
        if (result.transportError) { req.emit("error", new Error(PASS)); return; }
        res = new EventEmitter();
        objects.push(res);
        res.headers = result.headers ?? {};
        res.statusCode = result.status;
        res.destroy = () => {
          if (res.destroyed) return;
          res.destroyed = true;
          responsesDestroyed++;
          queueMicrotask(closeResponse);
        };
        req.emit("response", res);
        if (res.destroyed) return;
        if (result.incomplete) { res.emit("aborted"); return; }
        const chunks = result.chunks ?? (result.body === undefined ? [] : [Buffer.from(JSON.stringify(result.body))]);
        for (const chunk of chunks) {
          res.emit("data", chunk);
          if (res.destroyed) return;
        }
        if (result.hangAfterBody) return;
        if (result.requestCloseFirst) closeRequest();
        res.complete = result.complete !== false;
        res.emit("end");
        if (result.requestCloseAfterEndFirst) closeRequest();
        closeResponse();
        closeRequest();
      });
    };
    return req;
  }
  const probeOwnedPostgres = async ({ password, ...connection }, timeoutMs) => {
    probes.push({ connection, timeoutMs, passwordMatches: password === PASS });
    return options.probe ? options.probe() : WHO;
  };
  const adapter = createExecutionsExportRealPgLocalFixtureOps({ socketPath: SOCKET, probeOwnedPostgres,
    host: "ignored.invalid", hostname: "ignored.invalid", port: 5432, path: "/ignored",
    testTransport: {
      async validateSocket(path) {
        validations.push(path);
        return options.validate ? options.validate() : true;
      },
      requestLocal,
      deadlineMs: options.deadlineMs,
    },
  });
  return { adapter, requests, validations, routes, probes, objects, payload: () => matchedPayload,
    destroyed: () => [requestsDestroyed, responsesDestroyed] };
}

const baseOps = ["createPg16", "inspectContainer", "now", "probePostgres", "removeContainer", "resolveCachedPg16", "sleep", "startContainer"];

test("fake full lifecycle uses the unchanged common helper and only its pinned local endpoints", async () => {
  const f = fake();
  assert.deepEqual(Object.keys(f.adapter).sort(), baseOps);
  assert.deepEqual(f.validations, []);
  assert.deepEqual(f.routes(), []);
  const { close } = await openIsolatedPostgresFixture(f.adapter, { runId: RUN, password: PASS });
  assert.deepEqual(f.probes.map(({ timeoutMs, ...rest }) => ({ ...rest, bounded: timeoutMs > 0 && timeoutMs <= 2_000 })), [
    { connection: { host: "127.0.0.1", port: 39231, ...WHO }, passwordMatches: true, bounded: true },
  ]);
  await close();
  await close();
  assert.deepEqual(f.routes(), [
    ["GET", CACHE], ["POST", CREATE_PATH], ["GET", INSPECT], ["GET", INSPECT], ["POST", START],
    ["GET", INSPECT], ["GET", INSPECT], ["GET", INSPECT], ["DELETE", REMOVE], ["GET", INSPECT],
  ]);
  assert.equal(f.validations.length, f.requests.length);
  assert(f.validations.every((path) => path === SOCKET));
  assert(f.requests.every((o) => o.socketPath === SOCKET && o.agent === false && o.maxHeaderSize === 16 * 1024));
  assert(f.requests.every((o) => ["host", "hostname", "port", "createConnection", "lookup", "protocol", "href", "socket"]
    .every((name) => !Object.hasOwn(o, name))), "no endpoint overrides reach the request transport");
  assert.deepEqual(f.payload(), {
    Image: IMAGE, Env: [`POSTGRES_DB=${WHO.database}`, `POSTGRES_USER=${WHO.role}`, { passwordMatches: true }],
    Cmd: ["postgres", "-c", `acf_fixture.run_id=${RUN}`], Labels: { [LABEL]: RUN }, ExposedPorts: { "5432/tcp": {} },
    HostConfig: { NetworkMode: "bridge", PublishAllPorts: false, AutoRemove: false,
      PortBindings: { "5432/tcp": [{ HostIp: "127.0.0.1", HostPort: "" }] } },
  });
  assert(f.objects.every((emitter) => emitter.eventNames().length === 0), "owned transport listeners must be removed");
});

test("lexically invalid socket paths and validator failure have zero request effects", async () => {
  for (const socketPath of [undefined, "/", "relative.sock", "unix:///tmp/a", "//remote/a",
    "/tmp/../tmp/a", "/tmp//a", "/tmp/a/", "/tmp/a\n", "/tmp/a\\b", "/tmp/a\0"]) {
    assert.throws(() => createExecutionsExportRealPgLocalFixtureOps({ socketPath, probeOwnedPostgres: () => null }),
      /invalid-local-socket-path/);
  }
  const f = fake({ validate: () => { throw new Error(PASS); } });
  await assertStage(f.adapter.resolveCachedPg16(), "authorized-socket-unavailable");
  assert.deepEqual(f.validations, [SOCKET]);
  assert.deepEqual(f.routes(), []);
});

test("cache accepts only returned matching official RepoDigest aliases, never synthesizing missing evidence", async () => {
  const data = { Id: IMAGE, RepoDigests: [`library/postgres@${DIGEST}`], Os: "linux", Architecture: "arm64" };
  const alias = fake({ answer: () => ({ status: 200, body: data }) });
  assert.deepEqual(await alias.adapter.resolveCachedPg16(), { imageId: IMAGE, repoDigests: [REF] });
  for (const invalid of [{ RepoDigests: [] }, { RepoDigests: ["postgres:16-alpine"] }, { RepoDigests: [`foreign.invalid/postgres@${DIGEST}`] },
    { RepoDigests: [`postgres@sha256:${"0".repeat(64)}`] }, { Id: "sha256:abc" }, { Architecture: "amd64" }]) {
    const f = fake({ answer: () => ({ status: 200, body: { ...data, ...invalid } }) });
    await assertStage(f.adapter.resolveCachedPg16(), "fixed-image-identity-mismatch");
    await assertStage(f.adapter.createPg16(CREATE), "invalid-create-identity");
    assert.deepEqual(f.routes(), [["GET", CACHE]]);
  }
  const missing = fake({ answer: () => ({ status: 404, body: { message: PASS } }) });
  await assertStage(missing.adapter.resolveCachedPg16(), "fixed-image-unavailable");
  assert.deepEqual(missing.routes(), [["GET", CACHE]]);
});

test("arbitrary IDs and arbitrary probes are refused before any transport or probe callback", async () => {
  const f = fake();
  for (const id of [ID, FOREIGN, "../x", ID.slice(0, 12), `${ID}\n`]) {
    for (const method of ["inspectContainer", "startContainer", "removeContainer"]) {
      await assertStage(f.adapter[method](id), "unowned-container-id");
    }
  }
  await assertStage(f.adapter.probePostgres({ host: "localhost", port: 5432 }, 100), "probe-ownership-unconfirmed");
  assert.deepEqual(f.routes(), []);
  assert.deepEqual(f.probes, []);
  await f.adapter.resolveCachedPg16();
  await f.adapter.createPg16(CREATE);
  await assertStage(f.adapter.removeContainer(FOREIGN), "unowned-container-id");
  assert.deepEqual(f.routes(), [["GET", CACHE], ["POST", CREATE_PATH]]);
});

test("failed or ambiguous create cannot be retried or cause speculative deletion", async () => {
  for (const outcome of [{ transportError: true }, { status: 201, body: { Id: "too-short" } },
    { status: 500, body: { message: PASS } }]) {
    const f = fake({ answer: ({ path }) => path === CREATE_PATH ? outcome : undefined });
    await f.adapter.resolveCachedPg16();
    const created = f.adapter.createPg16(CREATE);
    await assertStage(f.adapter.createPg16(CREATE), "create-already-attempted");
    await assertStage(created, outcome.transportError ? "request-failed" : "create-unconfirmed");
    await assertStage(f.adapter.removeContainer(ID), "unowned-container-id");
    assert.deepEqual(f.routes(), [["GET", CACHE], ["POST", CREATE_PATH]]);
  }
});

test("fresh inspection must match full ID, immutable image ID and run label before start or delete", async () => {
  for (const patch of [{ Id: FOREIGN }, { Image: `sha256:${"0".repeat(64)}` }, { Config: { Labels: { [LABEL]: "wrong" } } }]) {
    const f = fake({ inspect: (doc) => ({ ...doc, ...patch }) });
    await f.adapter.resolveCachedPg16();
    await f.adapter.createPg16(CREATE);
    await assertStage(f.adapter.startContainer(ID), "container-ownership-mismatch");
    await assertStage(f.adapter.removeContainer(ID), "container-ownership-mismatch");
    assert.deepEqual(f.routes(), [["GET", CACHE], ["POST", CREATE_PATH], ["GET", INSPECT], ["GET", INSPECT]]);
  }
});

test("wrong or extra publications cannot authorize probe but do not prevent own cleanup", async () => {
  for (const Ports of [{ ...PORTS, "1234/tcp": null }, { "5432/tcp": [...PORTS["5432/tcp"], ...PORTS["5432/tcp"]] },
    { "5432/tcp": [{ HostIp: "0.0.0.0", HostPort: "39231" }] }, { "5432/tcp": [{ HostIp: "::1", HostPort: "39231" }] },
    { "5432/tcp": [{ HostIp: "127.0.0.1", HostPort: "5432" }] }]) {
    const f = fake({ inspect: (doc) => ({ ...doc, NetworkSettings: { Ports } }) });
    await assert.rejects(openIsolatedPostgresFixture(f.adapter, { runId: RUN, password: PASS }),
      /exactly one IPv4 loopback port binding/);
    assert.deepEqual(f.probes, []);
    assert.deepEqual(f.routes().slice(-2), [["DELETE", REMOVE], ["GET", INSPECT]]);
  }
});

test("container absence is only recognized for its exact structured 404; delete errors stay safe", async () => {
  for (const response of [{ status: 404, body: { message: `No such container: ${FOREIGN}` } },
    { status: 404, body: { message: `No such container: ${ID.slice(0, 12)}` } },
    { status: 404, chunks: [Buffer.from(`No such container: ${ID}`)] }, { status: 403, body: { message: PASS } }]) {
    const f = fake({ answer: ({ path }) => path === INSPECT ? response : undefined });
    await f.adapter.resolveCachedPg16();
    await f.adapter.createPg16(CREATE);
    await assert.rejects(f.adapter.inspectContainer(ID), /container-(?:inspect-failed|absence-unconfirmed)/);
    await assert.rejects(f.adapter.removeContainer(ID), /container-(?:inspect-failed|absence-unconfirmed)/);
    assert(!f.routes().some(([method]) => method === "DELETE"));
  }
  const f = fake({ answer: ({ path }) => path === REMOVE ? { status: 500, body: { message: PASS } } : undefined });
  await f.adapter.resolveCachedPg16();
  await f.adapter.createPg16(CREATE);
  await assertStage(f.adapter.removeContainer(ID), "removal-failed");
  await assertStage(f.adapter.removeContainer(ID), "removal-already-attempted");
  assert.equal(f.routes().filter(([method]) => method === "DELETE").length, 1);
});

test("probe only forwards a matched identity and reports callback errors without secrets", async () => {
  const f = fake({ probe: () => { throw new Error(PASS); } });
  await f.adapter.resolveCachedPg16();
  await f.adapter.createPg16(CREATE);
  await f.adapter.startContainer(ID);
  await f.adapter.inspectContainer(ID);
  const connection = { host: "127.0.0.1", port: 39231, ...WHO, password: PASS };
  await assertStage(f.adapter.probePostgres({ ...connection, port: 39232 }, 100), "probe-ownership-unconfirmed");
  await assertStage(f.adapter.probePostgres(connection, 2_001), "probe-ownership-unconfirmed");
  assert.deepEqual(f.probes, []);
  await assertStage(f.adapter.probePostgres(connection, 100), "probe-failed");
  assert.equal(f.probes.length, 1);
  await f.adapter.removeContainer(ID);
  await assertStage(f.adapter.probePostgres(connection, 100), "probe-ownership-unconfirmed");
});

test("response bounds or partial framing destroy both handles and retain no listeners", async () => {
  for (const [response, code] of [
    [{ status: 200, headers: { "content-length": String(1024 ** 2 + 1) } }, "response-too-large"],
    [{ status: 200, chunks: [Buffer.alloc(700_000), Buffer.alloc(700_000)] }, "response-too-large"],
    [{ status: 200, incomplete: true }, "response-incomplete"],
    [{ status: 200, complete: false }, "response-incomplete"],
    [{ status: 200, chunks: [Buffer.from("{")] }, "fixed-image-unavailable"],
  ]) {
    const f = fake({ answer: () => response });
    await assertStage(f.adapter.resolveCachedPg16(), code);
    assert.deepEqual(f.destroyed(), code === "fixed-image-unavailable" ? [0, 0] : [1, 1]);
    assert(f.objects.every((emitter) => emitter.eventNames().length === 0));
  }
});

test("request and response may close in either order; only a complete end yields success", async () => {
  for (const order of [{}, { requestCloseFirst: true }, { requestCloseAfterEndFirst: true }]) {
    const response = { status: 200, ...order, body: {
      Id: IMAGE, RepoDigests: [`postgres@${DIGEST}`], Os: "linux", Architecture: "arm64",
    } };
    const ok = fake({ answer: () => response });
    await ok.adapter.resolveCachedPg16();
    assert.deepEqual(ok.destroyed(), [0, 0]);
    assert(ok.objects.every((emitter) => emitter.eventNames().length === 0));
    const incomplete = fake({ answer: () => ({ ...response, complete: false }) });
    await assertStage(incomplete.adapter.resolveCachedPg16(), "response-incomplete");
  }
});

test("absolute deadline bounds both headers and an unfinished response body", async () => {
  for (const [response, destroyed] of [[{ hangBeforeResponse: true }, [1, 0]],
    [{ status: 200, chunks: [Buffer.from("{")], hangAfterBody: true }, [1, 1]]]) {
    const f = fake({ answer: () => response, deadlineMs: 20 });
    await assertStage(f.adapter.resolveCachedPg16(), "request-deadline");
    assert.deepEqual(f.destroyed(), destroyed);
    assert(f.objects.every((emitter) => emitter.eventNames().length === 0));
  }
});

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CACHED_PG16_REFERENCE, PG_FIXTURE_RUN_LABEL, openIsolatedPostgresFixture,
} from "./isolated-postgres-fixture.mjs";

const RUN = "a".repeat(32);
const PASS = "b".repeat(64);
const ID = "c".repeat(64);
const IMAGE = `sha256:${"d".repeat(64)}`;
const OTHER_ID = "e".repeat(64);
const OTHER_IMAGE = `sha256:${"f".repeat(64)}`;
// Independent hold against an accidental change to the helper's exported reference.
const REF = "docker.io/library/postgres@sha256:0cefaabd882e42bcb2a2f3dc56d3ce4770560ba62fd7f197f1a2e008fd5731ab";
const CONNECTION = Object.freeze({
  host: "127.0.0.1", port: 32774, database: `acf_fixture_${RUN}`,
  role: `acf_role_${RUN}`, password: PASS, runId: RUN,
});
const VERIFIED = Object.freeze({ database: CONNECTION.database, role: CONNECTION.role, runId: RUN });
const ports = () => ({ "5432/tcp": [{ hostIp: "127.0.0.1", hostPort: "32774" }] });
const owned = (phase) => ({
  id: ID, imageId: IMAGE, runLabel: RUN, status: phase, running: phase === "running",
  ports: phase === "running" ? ports() : {},
});

function fixture({ inspect, probe, start, remove, resolve, create, advance = true } = {}) {
  const calls = [];
  let now = 0;
  let phase = "created";
  let removed = false;
  let inspections = 0;
  let probes = 0;
  const ops = {
    async resolveCachedPg16() {
      calls.push(["cache"]);
      return resolve ? resolve() : { imageId: IMAGE, repoDigests: [REF] };
    },
    async createPg16(input) {
      calls.push(["create", input]);
      return create ? create() : ID;
    },
    async inspectContainer(id) {
      calls.push(["inspect", id]);
      const n = ++inspections;
      const state = removed ? null : owned(phase);
      return inspect ? inspect(n, state) : state;
    },
    async startContainer(id) {
      calls.push(["start", id]);
      if (start) await start();
      phase = "running";
    },
    async probePostgres(connection, timeoutMs) {
      calls.push(["probe", connection, timeoutMs]);
      const n = ++probes;
      return probe ? probe(n, (ms) => { now += ms; }) : VERIFIED;
    },
    async removeContainer(id) {
      calls.push(["remove", id]);
      if (remove) await remove();
      removed = true;
    },
    now: () => now,
    async sleep(ms) {
      calls.push(["sleep", ms]);
      if (advance) now += ms;
    },
  };
  return {
    calls, ops, kinds: () => calls.map(([kind]) => kind),
    open: (identity = { runId: RUN, password: PASS }) => openIsolatedPostgresFixture(ops, identity),
  };
}

function assertOnlyOwnContainer(f) {
  for (const [kind, id] of f.calls) {
    if (["inspect", "start", "remove"].includes(kind)) assert.equal(id, ID);
  }
}

function redactConnection({ password, ...fields }) {
  // The boolean asserts the exact secret without echoing it on assertion failure.
  return { ...fields, passwordMatches: password === PASS };
}

async function captureError(promise) {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  assert.fail("expected rejection");
}

function assertSafeError(error, message) {
  assert(error instanceof Error, "expected an Error");
  assert(error.message === message, "unexpected stage diagnostic");
  assert(!Object.hasOwn(error, "cause"), "raw adapter cause escaped the boundary");
}

const CLEANED = ["inspect", "remove", "inspect"];

test("uses the fixed cache digest and passes only the verified loopback endpoint", async () => {
  assert.equal(CACHED_PG16_REFERENCE, REF);
  assert.equal(PG_FIXTURE_RUN_LABEL, "org.autocodeflow.fixture.run-id");
  const f = fixture({ probe: (n) => n === 1 ? null : VERIFIED });
  const opened = await f.open();
  assert.deepEqual(Object.keys(opened).sort(), ["close", "connection"]);
  assert.deepEqual(redactConnection(opened.connection), redactConnection(CONNECTION));
  assert(Object.isFrozen(opened.connection));
  const safeCalls = f.calls.map(([kind, value, ...rest]) =>
    ["create", "probe"].includes(kind)
      ? [kind, redactConnection(value), ...rest]
      : [kind, ...(value === undefined ? [] : [value]), ...rest],
  );
  assert.deepEqual(safeCalls, [
    ["cache"], ["create", { imageId: IMAGE, runId: RUN, database: CONNECTION.database,
      role: CONNECTION.role, passwordMatches: true }],
    ["inspect", ID], ["start", ID], ["inspect", ID],
    ["probe", redactConnection(CONNECTION), 2_000], ["sleep", 500],
    ["probe", redactConnection(CONNECTION), 2_000],
  ]);
  const closing = opened.close();
  assert.equal(opened.close(), closing);
  await closing;
  await opened.close();
  assert.deepEqual(f.calls.slice(-3), [["inspect", ID], ["remove", ID], ["inspect", ID]]);
  assert.equal(f.kinds().filter((k) => k === "remove").length, 1);
  assertOnlyOwnContainer(f);
});

test("rejects bad run identity, password and missing operations before effects", async () => {
  const f = fixture();
  await assert.rejects(f.open({ runId: "x".repeat(32), password: PASS }), /run ID/);
  assertSafeError(await captureError(f.open({ runId: RUN, password: `${PASS}\n` })),
    "Invalid PG fixture password shape");
  await assert.rejects(openIsolatedPostgresFixture({ ...f.ops, removeContainer: null },
    { runId: RUN, password: PASS }), /required PG fixture operations/);
  assert.deepEqual(f.calls, []);
});

test("cache miss, wrong cache digest and abbreviated image ID never create", async () => {
  for (const entry of [null, { imageId: IMAGE, repoDigests: ["postgres:16-alpine"] },
    { imageId: "sha256:abc", repoDigests: [REF] }]) {
    const f = fixture({ resolve: () => entry });
    await assert.rejects(f.open(), /trusted local cache/);
    assert.deepEqual(f.kinds(), ["cache"]);
  }
});

test("a failed create or incomplete returned ID never guesses a cleanup target", async () => {
  const failure = new Error(`docker create --env POSTGRES_PASSWORD=${PASS}`);
  const thrown = fixture({ create: () => { throw failure; } });
  assertSafeError(await captureError(thrown.open()),
    "PG fixture creation (cleanup not attempted; possible residue) failed");
  assert.deepEqual(thrown.kinds(), ["cache", "create"]);
  for (const id of [null, true, ID.slice(0, 12), ID.toUpperCase(), `${ID}\n`]) {
    const f = fixture({ create: () => id });
    await assert.rejects(f.open(), /full container ID/);
    assert.deepEqual(f.kinds(), ["cache", "create"]);
  }
});

test("ID, image and label mismatch all deny start, probe and removal", async () => {
  for (const patch of [{ id: OTHER_ID }, { imageId: OTHER_IMAGE }, { runLabel: "wrong" }]) {
    const f = fixture({ inspect: (_, state) => ({ ...state, ...patch }) });
    await assert.rejects(f.open(), (error) => error instanceof AggregateError &&
      /ownership/.test(error.cause.message) && /ownership/.test(error.errors[1].message));
    assert.deepEqual(f.kinds(), ["cache", "create", "inspect", "inspect"]);
    assertOnlyOwnContainer(f);
  }
});

test("a confirmed missing container fails startup and is safe to skip during cleanup", async () => {
  const f = fixture({ inspect: () => null });
  await assert.rejects(f.open(), (error) => !(error instanceof AggregateError) &&
    /ownership/.test(error.message));
  assert.deepEqual(f.kinds(), ["cache", "create", "inspect", "inspect"]);
});

test("a verified container still has to be newly created before start", async () => {
  const f = fixture({ inspect: (n, state) => n === 1 ? owned("running") : state });
  await assert.rejects(f.open(), /not in the created state/);
  assert.deepEqual(f.kinds(), ["cache", "create", "inspect", ...CLEANED]);
  assertOnlyOwnContainer(f);
});

test("a second identity verification is required after starting", async () => {
  const f = fixture({ inspect: (n, state) => n >= 2 ? { ...state, imageId: OTHER_IMAGE } : state });
  await assert.rejects(f.open(), (error) => error instanceof AggregateError &&
    /ownership/.test(error.cause.message));
  assert.deepEqual(f.kinds(), ["cache", "create", "inspect", "start", "inspect", "inspect"]);
  assertOnlyOwnContainer(f);
});

test("non-running or ambiguous published ports never authorize a probe", async () => {
  const loopback = ports()["5432/tcp"][0];
  const cases = [
    { status: "paused", running: true }, { running: "true" }, { ports: {} },
    { ports: { "5432/tcp": [loopback, loopback] } },
    { ports: { ...ports(), "9090/tcp": [{ ...loopback, hostPort: "32775" }] } },
    ...["localhost", "0.0.0.0", "::1", "192.0.2.2"].map((hostIp) => ({
      ports: { "5432/tcp": [{ ...loopback, hostIp }] },
    })),
    ...[5432, "5432", "0", "1023", "65536", "32774\n", "03277", "32e74"].map((hostPort) => ({
      ports: { "5432/tcp": [{ ...loopback, hostPort }] },
    })),
  ];
  for (const patch of cases) {
    const f = fixture({ inspect: (n, state) => n === 2 ? { ...state, ...patch } : state });
    await assert.rejects(f.open(), /not running|port binding|dynamic host port/);
    assert.deepEqual(f.kinds(), ["cache", "create", "inspect", "start", "inspect", ...CLEANED]);
    assertOnlyOwnContainer(f);
  }
});

test("boolean or wrong database, role, or marker cannot authorize readiness", async () => {
  for (const observation of [true, false, undefined, {}, { ...VERIFIED, database: "postgres" },
    { ...VERIFIED, role: "other" }, { ...VERIFIED, runId: "wrong" }]) {
    const f = fixture({ probe: () => observation });
    await assert.rejects(f.open(), (error) => /readiness identity/.test(error.message) &&
      !error.message.includes(PASS));
    assert.deepEqual(f.kinds().slice(-4), ["probe", ...CLEANED]);
    assert.equal(f.kinds().filter((k) => k === "probe").length, 1);
  }
});

test("bounded attempts work even with a clock that does not advance", async () => {
  const f = fixture({ probe: () => null, advance: false });
  await assert.rejects(f.open(), /time and attempt budget/);
  assert.equal(f.kinds().filter((k) => k === "probe").length, 60);
  assert.equal(f.kinds().filter((k) => k === "sleep").length, 59);
  assert.deepEqual(f.kinds().slice(-3), CLEANED);
});

test("probe timeout is capped by remaining time and late success does not authorize", async () => {
  const f = fixture({ probe: (n, advance) => {
    if (n === 1) { advance(29_000); return null; }
    advance(500);
    return VERIFIED;
  } });
  await assert.rejects(f.open(), /time and attempt budget/);
  assert.deepEqual(f.calls.filter(([kind]) => kind === "probe").map(([, , ms]) => ms), [2_000, 500]);
  assert.deepEqual(f.kinds().slice(-3), CLEANED);
});

test("cleanup uses a fresh ID, image and label check but needs no running state or port", async () => {
  const f = fixture({ inspect: (n, state) => n === 3 ? owned("exited") : state });
  const opened = await f.open();
  await opened.close();
  assert.deepEqual(f.calls.slice(-3), [["inspect", ID], ["remove", ID], ["inspect", ID]]);
  for (const patch of [{ id: OTHER_ID }, { imageId: OTHER_IMAGE }, { runLabel: "wrong" }]) {
    const mismatch = fixture({ inspect: (n, state) => n === 3 ? { ...state, ...patch } : state });
    const handle = await mismatch.open();
    await assert.rejects(handle.close(), /ownership/);
    assert.deepEqual(mismatch.kinds().slice(-2), ["probe", "inspect"]);
    assertOnlyOwnContainer(mismatch);
  }
});

test("missing is the only absent cleanup result accepted as success", async () => {
  const missing = fixture({ inspect: (n, state) => n === 3 ? null : state });
  const opened = await missing.open();
  const closing = opened.close();
  await closing;
  assert.equal(opened.close(), closing);
  assert.deepEqual(missing.kinds().slice(-2), ["probe", "inspect"]);
  const invalid = fixture({ inspect: (n, state) => n === 3 ? undefined : state });
  const invalidOpen = await invalid.open();
  await assert.rejects(invalidOpen.close(), /ownership/);
  assert.deepEqual(invalid.kinds().slice(-2), ["probe", "inspect"]);
});

test("startup failure is preserved and cleanup failure is reported separately", async () => {
  const primary = new Error(`start failed: arbitrary argv contains ${PASS}`);
  const secondary = new Error(`remove failed: arbitrary argv contains ${PASS}`);
  const failStart = () => { throw primary; };
  const clean = fixture({ start: failStart });
  assertSafeError(await captureError(clean.open()), "PG fixture start failed");
  assert.deepEqual(clean.kinds(), ["cache", "create", "inspect", "start", ...CLEANED]);
  assertOnlyOwnContainer(clean);
  const dirty = fixture({ start: failStart, remove: () => { throw secondary; } });
  const error = await captureError(dirty.open());
  assert(error instanceof AggregateError, "expected both failure stages");
  assert.equal(error.message, "PG fixture startup and cleanup failed");
  assert(error.cause === error.errors[0], "startup stage must remain primary");
  assertSafeError(error.errors[0], "PG fixture start failed");
  assertSafeError(error.errors[1], "PG fixture removal failed");
  assert.deepEqual(dirty.kinds(), clean.kinds().slice(0, -1));
  assertOnlyOwnContainer(dirty);
});

test("cleanup transport failure is surfaced and close does not retry deletion", async () => {
  const failure = new Error("inspect transport error");
  const f = fixture({ inspect: (n, state) => {
    if (n === 3) throw failure;
    return state;
  } });
  const opened = await f.open();
  const closing = opened.close();
  assertSafeError(await captureError(closing), "PG fixture cleanup inspection failed");
  assert.equal(opened.close(), closing);
  assert.deepEqual(f.kinds().slice(-2), ["probe", "inspect"]);
});

test("a cleanup acknowledgement is not enough if removal is not confirmed", async () => {
  for (const residual of [owned("exited"), undefined, { ...owned("exited"), id: OTHER_ID }]) {
    const f = fixture({ inspect: (n, state) => n === 4 ? residual : state });
    const opened = await f.open();
    const closing = opened.close();
    await assert.rejects(closing, /removal was not confirmed/);
    assert.equal(opened.close(), closing);
    assert.deepEqual(f.kinds().slice(-3), CLEANED);
    assertOnlyOwnContainer(f);
  }
  const failure = new Error(`post-removal error: ${PASS}`);
  const f = fixture({ inspect: (n, state) => {
    if (n === 4) throw failure;
    return state;
  } });
  const opened = await f.open();
  assertSafeError(await captureError(opened.close()), "PG fixture post-removal inspection failed");
  assert.deepEqual(f.kinds().slice(-3), CLEANED);
});

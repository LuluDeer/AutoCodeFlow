import assert from "node:assert/strict";
import { test } from "node:test";
import {
  runExecutionsExportRealPgEntry,
  verifyExecutionsExportRealPg,
} from "../verify-executions-export-real-pg.mjs";

const SPEC = "apps/admin-api/test/executions-export-real-pg.e2e-spec.ts";
const DIGEST = "docker.io/library/postgres@sha256:0cefaabd882e42bcb2a2f3dc56d3ce4770560ba62fd7f197f1a2e008fd5731ab";
const ID = "c".repeat(64);
const IMAGE = `sha256:${"d".repeat(64)}`;
const RUN = "a".repeat(32);
const PASSWORD = "b".repeat(64);
const OBSERVED = Object.freeze({ database: `acf_fixture_${RUN}`, role: `acf_role_${RUN}`, runId: RUN });
const REPORT = Object.freeze({ specPath: SPEC, suites: 1, total: 2, passed: 2, failed: 0, skipped: 0 });
const OPENED = ["exists", "identity", "cache", "create", "inspect", "start", "inspect", "probe"];
const CLEANED = ["inspect", "remove", "inspect"];

function latch() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

function harness(overrides = {}) {
  const events = [];
  let status = "created";
  let removed = false;
  let time = 0;
  let noExtraIdentity = false;
  let observedConnection;
  const record = (kind, ...args) => events.push([kind, ...args]);
  const assertId = (id, rest) => {
    assert.equal(id, ID);
    assert.deepEqual(rest, [], "helper lifecycle did not receive extra arguments or the signal");
  };
  const connectionView = ({ password, ...value }) => ({ ...value, passwordMatches: password === PASSWORD });
  const remember = (kind, connection, signal, path) => {
    assert.equal(connection, observedConnection, "all stages use the connection verified at readiness");
    assert.equal(Object.isFrozen(connection), true);
    record(kind, path, connectionView(connection), signal);
  };
  const ops = {
    async csvSpecExists(...args) {
      record("exists", ...args);
      return overrides.exists ? overrides.exists() : true;
    },
    async newFixtureIdentity(...args) {
      record("identity", ...args);
      return overrides.identity ? overrides.identity() : {
        runId: RUN, password: PASSWORD, host: "not-consumed.invalid", extra: "not forwarded",
      };
    },
    fixtureOps: {
      async resolveCachedPg16(...args) {
        record("cache", ...args);
        return overrides.cache ? overrides.cache() : { imageId: IMAGE, repoDigests: [DIGEST] };
      },
      async createPg16(info, ...rest) {
        const { password, ...data } = info;
        noExtraIdentity = password === PASSWORD && Object.keys(data).length === 4 &&
          data.imageId === IMAGE && data.runId === RUN && data.database === OBSERVED.database && data.role === OBSERVED.role;
        record("create", ...rest);
        return overrides.create ? overrides.create() : ID;
      },
      async inspectContainer(id, ...rest) {
        assertId(id, rest);
        record("inspect", id);
        if (overrides.inspect) await overrides.inspect({ removed, status });
        if (removed) return null;
        return { id, imageId: IMAGE, runLabel: RUN, status, running: status === "running",
          ports: { "5432/tcp": [{ hostIp: "127.0.0.1", hostPort: "32775" }] } };
      },
      async startContainer(id, ...rest) {
        assertId(id, rest);
        record("start", id);
        if (overrides.start) await overrides.start();
        status = "running";
      },
      async removeContainer(id, ...rest) {
        assertId(id, rest);
        record("remove", id);
        if (overrides.remove) await overrides.remove();
        removed = true;
      },
      async probePostgres(connection, timeout, ...rest) {
        observedConnection = connection;
        record("probe", connectionView(connection), timeout, ...rest);
        return overrides.probe ? overrides.probe() : OBSERVED;
      },
      now() { return time; },
      async sleep(ms) { time += ms; record("sleep", ms); },
    },
    async verifyOwnership(connection, signal, ...rest) {
      assert.deepEqual(rest, []);
      remember("ownership", connection, signal);
      return overrides.ownership ? overrides.ownership() : OBSERVED;
    },
    async migrateUp(connection, signal, ...rest) {
      assert.deepEqual(rest, []);
      remember("migrateUp", connection, signal);
      if (overrides.migrateUp) await overrides.migrateUp();
    },
    async runCsvSpec(path, connection, signal, ...rest) {
      assert.deepEqual(rest, []);
      remember("csv", connection, signal, path);
      return overrides.csv ? overrides.csv() : REPORT;
    },
  };
  return { ops, events, kinds: () => events.map(([kind]) => kind), noExtraIdentity: () => noExtraIdentity,
    run: (options) => verifyExecutionsExportRealPg(ops, { enabled: true, ...options }) };
}

test("no effects unless explicitly enabled; an already aborted run does nothing", async () => {
  const untouchable = new Proxy({}, { get() { throw new Error("unexpected adapter access"); } });
  for (const options of [undefined, {}, { enabled: false }, { enabled: "true" }, { enabled: 1 }]) {
    assert.deepEqual(await verifyExecutionsExportRealPg(untouchable, options), { status: "skipped", code: "not-enabled" });
  }
  assert.deepEqual(await verifyExecutionsExportRealPg(untouchable, { enabled: true, signal: {} }), {
    status: "failed", stage: "preflight", code: "invalid-signal",
  });
  const signal = AbortSignal.abort(PASSWORD);
  assert.deepEqual(await verifyExecutionsExportRealPg(untouchable, { enabled: true, signal }), {
    status: "aborted", stage: "preflight",
  });
});

test("missing fixed spec, invalid adapter or missing identity cannot open a fixture", async () => {
  for (const value of [false, undefined, "true"]) {
    const h = harness({ exists: () => value });
    assert.deepEqual(await h.run(), { status: "failed", stage: "preflight", code: "missing-spec" });
    assert.deepEqual(h.events, [["exists", SPEC]]);
  }
  const missing = harness();
  missing.ops.fixtureOps.removeContainer = null;
  assert.deepEqual(await missing.run(), { status: "failed", stage: "preflight", code: "invalid-adapter" });
  assert.deepEqual(missing.kinds(), []);
  const invalid = harness({ identity: () => ({ runId: RUN, password: "wrong" }) });
  assert.deepEqual(await invalid.run(), { status: "failed", stage: "identity", code: "invalid-identity" });
  assert.deepEqual(invalid.kinds(), ["exists", "identity"]);
});

test("fixed single spec follows ownership and UP on the same verified connection, then cleanup", async () => {
  const h = harness();
  const fixtureOps = h.ops.fixtureOps;
  let reads = 0;
  Object.defineProperty(h.ops, "fixtureOps", { get() { reads++; return fixtureOps; } });
  const { signal } = new AbortController();
  const result = await h.run({ signal, specPath: "other.spec.ts", argv: ["--runAll"], host: "example.invalid" });
  assert.deepEqual(result, { status: "passed", passed: 2 });
  assert.equal(reads, 1);
  assert.deepEqual(h.kinds(), [...OPENED, "ownership", "migrateUp", "csv", ...CLEANED]);
  assert.deepEqual(h.events[0], ["exists", SPEC]);
  assert.deepEqual(h.events[1], ["identity"]);
  assert.deepEqual(h.events[2], ["cache"]);
  assert.deepEqual(h.events[3], ["create"]);
  assert.equal(h.noExtraIdentity(), true);
  const view = { host: "127.0.0.1", port: 32775, ...OBSERVED, passwordMatches: true };
  assert.deepEqual(h.events[7], ["probe", view, 2_000]);
  assert.deepEqual(h.events.slice(8, 11), [
    ["ownership", undefined, view, signal], ["migrateUp", undefined, view, signal], ["csv", SPEC, view, signal],
  ]);
});

test("ownership must match the live database, role and run ID before migration", async () => {
  for (const observed of [true, null, { ...OBSERVED, database: "wrong" },
    { ...OBSERVED, role: "wrong" }, { ...OBSERVED, runId: "wrong" }]) {
    const h = harness({ ownership: () => observed });
    assert.deepEqual(await h.run(), { status: "failed", stage: "ownership", code: "identity-mismatch" });
    assert.deepEqual(h.kinds(), [...OPENED, "ownership", ...CLEANED]);
  }
});

test("only evidence of passing cases in exactly the fixed suite is accepted", async () => {
  for (const report of [undefined, true, { ...REPORT, specPath: "other.spec.ts" }, { ...REPORT, suites: 2 },
    { ...REPORT, suites: 0 }, { ...REPORT, total: 0, passed: 0 }, { ...REPORT, passed: 0, skipped: 2 },
    { ...REPORT, passed: 1, skipped: 1 }, { ...REPORT, passed: 1, failed: 1 },
    { ...REPORT, total: 3 }, { ...REPORT, passed: 1.5, total: 1.5 }]) {
    const h = harness({ csv: () => report });
    assert.deepEqual(await h.run(), { status: "failed", stage: "csv-spec", code: "invalid-spec-result" });
    assert.deepEqual(h.kinds().slice(-3), CLEANED);
  }
  const h = harness({ csv: () => ({ ...REPORT, total: 1, passed: 1, output: PASSWORD }) });
  assert.deepEqual(await h.run(), { status: "passed", passed: 1 });
});

for (const [operation, stage, lastEvent] of [
  ["exists", "preflight", "exists"], ["identity", "identity", "identity"],
  ["ownership", "ownership", "ownership"], ["migrateUp", "migration", "migrateUp"],
  ["csv", "csv-spec", "csv"],
]) {
  test(`aborting in-flight ${operation} waits for settlement before any cleanup or next stage`, async () => {
    const started = latch();
    const finish = latch();
    const ctrl = new AbortController();
    const values = { exists: true, identity: { runId: RUN, password: PASSWORD }, ownership: OBSERVED, csv: REPORT };
    const h = harness({ [operation]: async () => {
      started.resolve();
      await finish.promise;
      return values[operation];
    } });
    const pending = h.run({ signal: ctrl.signal });
    await started.promise;
    assert.equal(h.kinds().at(-1), lastEvent);
    ctrl.abort(PASSWORD);
    await Promise.resolve();
    assert.equal(h.kinds().at(-1), lastEvent);
    finish.resolve();
    assert.deepEqual(await pending, { status: "aborted", stage });
    const hasFixture = operation === "ownership" || operation === "migrateUp" || operation === "csv";
    assert.equal(h.kinds().includes("remove"), hasFixture);
    if (hasFixture) assert.deepEqual(h.kinds().slice(-4), [lastEvent, ...CLEANED]);
    else assert.equal(h.kinds().at(-1), lastEvent);
  });
}

test("abort during create waits for the full ID, skips start, and still verifies removal", async () => {
  const started = latch();
  const finish = latch();
  const ctrl = new AbortController();
  const h = harness({ create: async () => { started.resolve(); await finish.promise; return ID; } });
  const pending = h.run({ signal: ctrl.signal });
  await started.promise;
  ctrl.abort(PASSWORD);
  await Promise.resolve();
  assert.deepEqual(h.kinds(), ["exists", "identity", "cache", "create"]);
  finish.resolve();
  assert.deepEqual(await pending, { status: "aborted", stage: "fixture" });
  assert.deepEqual(h.kinds(), ["exists", "identity", "cache", "create", "inspect", ...CLEANED]);
});

test("unconfirmed create reports possible residue and never guesses a cleanup target", async () => {
  for (const create of [() => ID.slice(0, 12), () => { throw new Error(PASSWORD); }]) {
    const h = harness({ create });
    assert.deepEqual(await h.run(), {
      status: "failed", stage: "fixture", code: "operation-failed", possibleResidue: true,
    });
    assert.deepEqual(h.kinds(), ["exists", "identity", "cache", "create"]);
  }
});

test("abort during cache lookup prevents create; abort during successful probe closes the acquired lease", async () => {
  const caching = new AbortController();
  const cold = harness({ cache: () => { caching.abort(PASSWORD); return { imageId: IMAGE, repoDigests: [DIGEST] }; } });
  assert.deepEqual(await cold.run({ signal: caching.signal }), { status: "aborted", stage: "fixture" });
  assert.deepEqual(cold.kinds(), ["exists", "identity", "cache"]);
  const probing = new AbortController();
  const warm = harness({ probe: () => { probing.abort(PASSWORD); return OBSERVED; } });
  assert.deepEqual(await warm.run({ signal: probing.signal }), { status: "aborted", stage: "fixture" });
  assert.deepEqual(warm.kinds(), [...OPENED, ...CLEANED]);
});

test("main and cleanup failures have fixed separate diagnostics, with no raw error or password", async () => {
  const fail = () => { throw new Error(`sentinel: argument contained ${PASSWORD}`); };
  const ctrl = new AbortController();
  const h = harness({ migrateUp: () => { ctrl.abort(PASSWORD); fail(); }, remove: fail });
  assert.deepEqual(await h.run({ signal: ctrl.signal }), {
    status: "failed", stage: "migration", code: "operation-failed", cleanupFailed: true,
  });
  assert.deepEqual(h.kinds(), [...OPENED, "ownership", "migrateUp", "inspect", "remove"]);
  const startup = harness({ start: fail, remove: fail });
  assert.deepEqual(await startup.run(), {
    status: "failed", stage: "fixture", code: "operation-failed", cleanupFailed: true,
  });
  assert.deepEqual(startup.kinds(), ["exists", "identity", "cache", "create", "inspect", "start", "inspect", "remove"]);
  const failedCleanup = harness({ remove: fail });
  assert.deepEqual(await failedCleanup.run(), { status: "failed", stage: "cleanup", code: "cleanup-failed" });
});

test("abort during cleanup still waits for verified removal and never returns passed", async () => {
  const ctrl = new AbortController();
  const removing = latch();
  const finish = latch();
  const h = harness({ remove: async () => { removing.resolve(); await finish.promise; } });
  const pending = h.run({ signal: ctrl.signal });
  await removing.promise;
  ctrl.abort(PASSWORD);
  await Promise.resolve();
  assert.equal(h.kinds().at(-1), "remove");
  finish.resolve();
  assert.deepEqual(await pending, { status: "aborted", stage: "cleanup" });
  assert.deepEqual(h.kinds().slice(-3), CLEANED);
});

const LOCAL_SOCKET = "/tmp/acf-offline/docker.sock";
const ENABLE_ARGS = ["--enable", "--socket-path", LOCAL_SOCKET];

test("entry skips or rejects malformed argv without inspecting dependencies", async () => {
  let touches = 0;
  const options = new Proxy({}, { get() { touches++; throw new Error(PASSWORD); } });
  assert.deepEqual(await runExecutionsExportRealPgEntry([], options), { status: "skipped", code: "not-enabled" });
  const broken = ["--enable", "--socket-path", LOCAL_SOCKET];
  Object.defineProperty(broken, 2, { get() { throw new Error(PASSWORD); } });
  for (const args of [undefined, null, "--enable", ["--enable"], ["--socket-path", LOCAL_SOCKET],
    ["--socket-path", LOCAL_SOCKET, "--enable"], [...ENABLE_ARGS, "--enable"],
    [...ENABLE_ARGS, "--spec", "other.spec.ts"], ["--enable=1", "--socket-path", LOCAL_SOCKET], broken,
    ...["", "/", "relative.sock", "unix:///tmp/socket", "//tmp/socket", "/tmp/a/", "/tmp//a",
      "/tmp/../a", "/tmp/./a", "/tmp/x:y", "/tmp/x\\y", "/tmp/x\u0000", "/tmp/x\u0085", 42]
      .map((path) => ["--enable", "--socket-path", path])]) {
    assert.deepEqual(await runExecutionsExportRealPgEntry(args, options), {
      status: "failed", stage: "preflight", code: "invalid-arguments",
    });
  }
  assert.equal(touches, 0);
});

test("entry has no default runtime and rejects a bad factory safely", async () => {
  assert.deepEqual(await runExecutionsExportRealPgEntry(ENABLE_ARGS), {
    status: "failed", stage: "preflight", code: "runtime-unavailable",
  });
  assert.deepEqual(await runExecutionsExportRealPgEntry(ENABLE_ARGS, { createOps: "some executable" }), {
    status: "failed", stage: "preflight", code: "invalid-entry-options",
  });
  const createOps = async () => { throw new Error(PASSWORD); };
  assert.deepEqual(await runExecutionsExportRealPgEntry(ENABLE_ARGS, { createOps }), {
    status: "failed", stage: "preflight", code: "factory-failed",
  });
  const invalidOps = () => ({ status: "passed", passed: 9, error: PASSWORD });
  assert.deepEqual(await runExecutionsExportRealPgEntry(ENABLE_ARGS, { createOps: invalidOps }), {
    status: "failed", stage: "preflight", code: "invalid-adapter",
  });
});

test("entry creates ops once with only the frozen socket and uses the fixed verifier", async () => {
  const h = harness();
  const calls = [];
  const { signal } = new AbortController();
  const result = await runExecutionsExportRealPgEntry(ENABLE_ARGS, {
    signal, executable: "not consumed", specPath: "other.spec.ts", argv: ["--test-all"],
    createOps(...args) { calls.push(args); return h.ops; },
  });
  assert.deepEqual(result, { status: "passed", passed: 2 });
  assert.deepEqual(calls, [[{ socketPath: LOCAL_SOCKET }]]);
  assert.equal(Object.isFrozen(calls[0][0]), true);
  assert.deepEqual(h.kinds(), [...OPENED, "ownership", "migrateUp", "csv", ...CLEANED]);
  assert.deepEqual(h.events[0], ["exists", SPEC]);
  const csv = h.events.find(([kind]) => kind === "csv");
  assert.equal(csv[1], SPEC);
  assert.equal(csv[3], signal);
});

test("entry checks cancellation before reading or calling the factory", async () => {
  let reads = 0;
  let calls = 0;
  const factory = () => { calls++; };
  for (const [signal, expected] of [[{}, { status: "failed", stage: "preflight", code: "invalid-signal" }],
    [AbortSignal.abort(PASSWORD), { status: "aborted", stage: "preflight" }]]) {
    assert.deepEqual(await runExecutionsExportRealPgEntry(ENABLE_ARGS, { signal, get createOps() { reads++; return factory; } }), expected);
  }
  assert.equal(reads, 0);
  const ctrl = new AbortController();
  assert.deepEqual(await runExecutionsExportRealPgEntry(ENABLE_ARGS, {
    signal: ctrl.signal, get createOps() { ctrl.abort(PASSWORD); return factory; },
  }), { status: "aborted", stage: "preflight" });
  assert.equal(calls, 0);
});

test("entry awaits an in-flight factory on cancellation without starting orchestration", async () => {
  const started = latch();
  const finish = latch();
  const ctrl = new AbortController();
  const h = harness();
  const pending = runExecutionsExportRealPgEntry(ENABLE_ARGS, {
    signal: ctrl.signal,
    async createOps() { started.resolve(); await finish.promise; return h.ops; },
  });
  let settled = false;
  void pending.then(() => { settled = true; });
  await started.promise;
  ctrl.abort(PASSWORD);
  await Promise.resolve();
  assert.equal(settled, false);
  assert.deepEqual(h.events, []);
  finish.resolve();
  assert.deepEqual(await pending, { status: "aborted", stage: "preflight" });
  assert.deepEqual(h.events, []);
});

test("entry preserves verifier failure details including cleanup and possible residue", async () => {
  const fail = () => { throw new Error(PASSWORD); };
  const h = harness({ migrateUp: fail, remove: fail });
  assert.deepEqual(await runExecutionsExportRealPgEntry(ENABLE_ARGS, { createOps: () => h.ops }), {
    status: "failed", stage: "migration", code: "operation-failed", cleanupFailed: true,
  });
  const pending = harness({ create: fail });
  assert.deepEqual(await runExecutionsExportRealPgEntry(ENABLE_ARGS, { createOps: () => pending.ops }), {
    status: "failed", stage: "fixture", code: "operation-failed", possibleResidue: true,
  });
});

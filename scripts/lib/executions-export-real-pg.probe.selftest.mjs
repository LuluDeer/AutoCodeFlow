import assert from "node:assert/strict";
import { test } from "node:test";
import { createExecutionsExportRealPgProbe } from "./executions-export-real-pg.probe.mjs";

const RUN = "a".repeat(32);
const PASS = "b".repeat(64);
const FIXTURE = Object.freeze({ host: "127.0.0.1", port: 32775, database: `acf_fixture_${RUN}`,
  role: `acf_role_${RUN}`, password: PASS, runId: RUN });
const RESULT = Object.freeze({ database: FIXTURE.database, role: FIXTURE.role, runId: RUN });
const ROW = Object.freeze({ ...RESULT, sessionRole: FIXTURE.role, pg16: true });
const SQL = `SELECT pg_catalog.current_database() AS "database",
  current_user AS "role", session_user AS "sessionRole",
  pg_catalog.current_setting('acf_fixture.run_id', true) AS "runId",
  pg_catalog.current_setting('server_version_num')::int BETWEEN 160000 AND 169999 AS "pg16"`;

function latch() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

function raw(code) {
  return Object.assign(new Error(`driver text contains ${PASS}`), { code });
}

function fake(overrides = {}) {
  const events = [];
  const budgets = [];
  let time = 100;
  let timer;
  let safeOptions;
  const clockForTest = {
    now: () => overrides.now ? overrides.now(time) : time,
    arm(expire, ms) {
      events.push(["arm", ms]);
      if (overrides.arm) overrides.arm();
      timer = expire;
      return 1;
    },
    clear(id) {
      events.push(["clear", id]);
      timer = undefined;
      if (overrides.clear) overrides.clear();
    },
  };
  function stage(name, budget) {
    events.push([name]);
    budgets.push(budget);
  }
  const lease = {
    async connect(budget) { stage("connect", budget); return overrides.connect?.(budget); },
    async query(text, budget) {
      assert.equal(text === SQL, true, "only the fixed identity SELECT is allowed");
      stage("query", budget);
      return overrides.query ? overrides.query(budget) : { rows: [ROW] };
    },
    async close(budget) { stage("close", budget); return overrides.close?.(budget); },
  };
  const probe = createExecutionsExportRealPgProbe({ clockForTest, openClient(options, ...rest) {
    events.push(["open"]);
    assert.deepEqual(rest, []);
    const { password, ...visible } = options;
    safeOptions = { ...visible, passwordMatches: password === PASS, frozen: Object.isFrozen(options) };
    return overrides.open ? overrides.open(lease) : lease;
  } });
  return { probe, events, budgets, kinds: () => events.map(([kind]) => kind), options: () => safeOptions,
    advance(ms, fire = false) { time += ms; if (fire) timer?.(); } };
}

async function rejection(promise) {
  try { await promise; } catch (error) { return error; }
  assert.fail("expected a safe probe error");
}

function assertSafe(error, code) {
  assert.equal(error instanceof Error, true);
  assert.equal(error.message === `CSV fixture PG probe: ${code}`, true, "unexpected safe diagnostic");
  assert.equal("cause" in error, false);
  assert.equal(error.stack?.includes(PASS), false);
}

const run = (f) => f.probe(FIXTURE, 50);
const CLEAN = ["close", "clear"];

test("invalid handoffs or budgets do not allocate a lease or arm the clock", async () => {
  const f = fake();
  for (const value of [undefined, [], {}, { ...FIXTURE, host: "localhost" }, { ...FIXTURE, host: "::1" },
    { ...FIXTURE, host: "/tmp/pg.sock" }, { ...FIXTURE, port: 5432 }, { ...FIXTURE, port: "32775" },
    { ...FIXTURE, database: "postgres" }, { ...FIXTURE, role: "postgres" }, { ...FIXTURE, runId: RUN.toUpperCase() },
    { ...FIXTURE, password: `${PASS}\n` }, { ...FIXTURE, connectionString: "invalid" },
    { ...FIXTURE, [Symbol("extra")]: true }, Object.create(FIXTURE)]) {
    assertSafe(await rejection(f.probe(value, 50)), "invalid-connection");
  }
  for (const timeout of [undefined, 0, -1, Infinity, NaN, "50", 2_001]) {
    assertSafe(await rejection(f.probe(FIXTURE, timeout)), "invalid-timeout");
  }
  assert.deepEqual(f.events, []);
});

test("uses fixed local PG options, one checked query and one absolute budget through actual closure", async () => {
  const closing = latch();
  const closed = latch();
  const f = fake({ close: async () => { closing.resolve(); await closed.promise; } });
  const pending = run(f);
  let finished = false;
  void pending.then(() => { finished = true; });
  await closing.promise;
  assert.equal(finished, false);
  assert.deepEqual(f.kinds(), ["arm", "open", "connect", "query", "close"]);
  assert.deepEqual(f.options(), { host: "127.0.0.1", port: 32775, database: FIXTURE.database,
    user: FIXTURE.role, passwordMatches: true, ssl: false, sslnegotiation: "postgres", replication: "false",
    client_encoding: "UTF8", application_name: "acf-csv-fixture-probe",
    options: "-c search_path=public,pg_catalog -c TimeZone=UTC", frozen: true });
  assert.deepEqual(f.events[0], ["arm", 50]);
  assert(f.budgets.every((budget) => budget === f.budgets[0] && budget.deadlineAt === 150));
  assert.equal(Object.isFrozen(f.budgets[0]), true);
  assert.equal(f.budgets[0].signal.aborted, false);
  closed.resolve();
  assert.deepEqual(await pending, RESULT);
  assert.equal(f.kinds().at(-1), "clear");
});

test("only explicit connect-stage startup failures return null after close", async () => {
  for (const code of ["ECONNREFUSED", "57P03"]) {
    const closing = latch();
    const closed = latch();
    const f = fake({ connect: () => { throw raw(code); }, close: async () => { closing.resolve(); await closed.promise; } });
    const pending = run(f);
    let finished = false;
    void pending.then(() => { finished = true; });
    await closing.promise;
    assert.equal(finished, false);
    closed.resolve();
    assert.equal(await pending, null);
    assert.deepEqual(f.kinds(), ["arm", "open", "connect", ...CLEAN]);
  }
  for (const code of ["28P01", "28000", "3D000", "ECONNRESET", "unknown"]) {
    const f = fake({ connect: () => { throw raw(code); } });
    assertSafe(await rejection(run(f)), "connect-failed");
    assert.deepEqual(f.kinds().slice(-2), CLEAN);
  }
  const afterAuth = fake({ query: () => { throw raw("ECONNREFUSED"); } });
  assertSafe(await rejection(run(afterAuth)), "query-failed");
});

test("wrong identity, role, PG major or row count is a fatal check, never readiness", async () => {
  for (const result of [undefined, {}, { rows: [] }, { rows: [ROW, ROW] }, { rows: [null] },
    ...[{ database: "wrong" }, { role: "wrong" }, { sessionRole: "wrong" }, { runId: null }, { pg16: "true" }]
      .map((patch) => ({ rows: [{ ...ROW, ...patch }] }))]) {
    const f = fake({ query: () => result });
    assertSafe(await rejection(run(f)), "identity-mismatch");
    assert.deepEqual(f.kinds(), ["arm", "open", "connect", "query", ...CLEAN]);
  }
});

for (const phase of ["connect", "query"]) {
  test(`deadline during ${phase} signals abort, waits for the operation to settle, then closes`, async () => {
    const started = latch();
    const settled = latch();
    const closing = latch();
    const closed = latch();
    let seen;
    const f = fake({ [phase]: async (budget) => { seen = budget; started.resolve(); await settled.promise; return { rows: [ROW] }; },
      close: async (budget) => { assert.equal(budget, seen); closing.resolve(); await closed.promise; } });
    const pending = rejection(run(f));
    await started.promise;
    f.advance(50, true);
    assert.equal(seen.signal.aborted, true);
    await Promise.resolve();
    assert.equal(f.kinds().at(-1), phase);
    settled.resolve();
    await closing.promise;
    assert.equal(f.kinds().at(-1), "close");
    let finished = false;
    void pending.then(() => { finished = true; });
    await Promise.resolve();
    assert.equal(finished, false);
    closed.resolve();
    assertSafe(await pending, "deadline-exceeded");
    assert.deepEqual(f.kinds().slice(-2), CLEAN);
    if (phase === "connect") assert.equal(f.kinds().includes("query"), false);
  });
}

test("late success across connect, query or close is rejected even before timer dispatch", async () => {
  for (const phase of ["connect", "query", "close"]) {
    const f = fake({ [phase]: () => { f.advance(50); return { rows: [ROW] }; } });
    assertSafe(await rejection(run(f)), "deadline-exceeded");
    assert.equal(f.budgets[0].signal.aborted, true);
    assert.deepEqual(f.kinds().slice(-2), CLEAN);
    if (phase === "connect") assert.equal(f.kinds().includes("query"), false);
  }
});

test("close still gets the same live timer and a late transient cannot become null", async () => {
  const started = latch();
  const complete = latch();
  const f = fake({ connect: () => { throw raw("57P03"); }, close: async () => { started.resolve(); await complete.promise; } });
  const pending = rejection(run(f));
  await started.promise;
  const [active, cleanup] = f.budgets;
  assert.equal(active, cleanup);
  assert.equal(cleanup.signal.aborted, false);
  f.advance(50, true);
  assert.equal(cleanup.signal.aborted, true);
  assert.equal(f.kinds().at(-1), "close");
  complete.resolve();
  assertSafe(await pending, "deadline-exceeded");
  assert.deepEqual(f.kinds().slice(-2), CLEAN);
});

test("close failure blocks both a success tuple and a startup retry", async () => {
  for (const transient of [false, true]) {
    const f = fake({ connect: () => { if (transient) throw raw("57P03"); }, close: () => { throw raw("close"); } });
    assertSafe(await rejection(run(f)), "close-failed");
    assert.deepEqual(f.kinds().slice(-2), CLEAN);
  }
});

test("primary and cleanup failures are distinct fixed errors, not raw diagnostics", async () => {
  const f = fake({ connect: () => { throw raw("28P01"); }, close: () => { throw raw("close"); } });
  const error = await rejection(run(f));
  assertSafe(error, "multiple failures");
  assert(error instanceof AggregateError);
  assert.equal(error.errors.length, 2);
  assertSafe(error.errors[0], "connect-failed");
  assertSafe(error.errors[1], "close-failed");
  assert.deepEqual(f.kinds(), ["arm", "open", "connect", ...CLEAN]);
});

test("setup failure is sanitized and a malformed lease is closed if it has a close method", async () => {
  const rejected = fake({ open: () => { throw raw("user"); } });
  assertSafe(await rejection(run(rejected)), "client-open-failed");
  assert.deepEqual(rejected.kinds(), ["arm", "open", "clear"]);
  const malformed = fake({ open: (lease) => ({ close: lease.close }) });
  assertSafe(await rejection(run(malformed)), "invalid-client");
  assert.deepEqual(malformed.kinds(), ["arm", "open", ...CLEAN]);
});

test("invalid clock or cleanup timer failures are fixed diagnostics", async () => {
  const before = fake({ now: () => { throw raw("clock"); } });
  assertSafe(await rejection(run(before)), "invalid-clock");
  assert.deepEqual(before.events, []);
  const regressing = fake({ connect: () => { regressing.advance(-1); } });
  assertSafe(await rejection(run(regressing)), "invalid-clock");
  assert.deepEqual(regressing.kinds().slice(-2), CLEAN);
  const arm = fake({ arm: () => { throw raw("clock"); } });
  assertSafe(await rejection(run(arm)), "clock-arm-failed");
  assert.deepEqual(arm.kinds(), ["arm"]);
  const clear = fake({ clear: () => { throw raw("clock"); } });
  assertSafe(await rejection(run(clear)), "clock-clear-failed");
  assert.deepEqual(clear.kinds().slice(-2), CLEAN);
});

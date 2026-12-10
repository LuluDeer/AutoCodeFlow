#!/usr/bin/env node
/**
 * demo-employee-desk-seed.mjs 纯函数自检（对齐 demo-seed.selftest.mjs 模式）。
 * `node scripts/demo-employee-desk-seed.selftest.mjs`，断言全过退出码 0。
 * 不连真实服务：网络层由 mock fetch 替身覆盖纯函数与幂等分支。
 */
import assert from "node:assert/strict";
import {
  capabilityDefs,
  DEFAULT_BASE_URL,
  DEFAULT_USERNAME,
  DEMO_EMPLOYEE_NAME,
  DEMO_USERNAME,
  DEMO_USER_PASSWORD_DEFAULT,
  EMPLOYEE_NAME_PREFIX,
  findActiveUserGrant,
  findCapability,
  findEmployee,
  findUser,
  listItems,
  NOTIFY_CAPABILITY_KEY,
  READONLY_CAPABILITY_KEY,
  resolveConnectionArgs,
  resolveOption,
  usageText,
  unwrap,
  versionCapabilitySet,
  buildSummary,
  ensureCapabilities,
  ensureEmployee,
  ensureVersion,
  ensureUser,
  ensureGrant,
} from "./demo-employee-desk-seed.mjs";

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`  ok - ${name}`);
}

console.log("demo-employee-desk-seed.selftest");

test("能力定义：含 notify.send + 一个只读能力，key 形态合法", () => {
  const defs = capabilityDefs();
  const keys = defs.map((d) => d.key);
  assert.ok(keys.includes(NOTIFY_CAPABILITY_KEY));
  assert.ok(keys.includes(READONLY_CAPABILITY_KEY));
  for (const d of defs) {
    assert.match(d.key, /^[a-z0-9][a-z0-9._-]{0,127}$/, d.key);
    assert.ok(["skill", "mcp", "agent", "provider", "template"].includes(d.kind));
    assert.ok(["global", "project", "private"].includes(d.visibility ?? "global"));
    assert.ok(d.label && d.manifest && typeof d.manifest === "object");
  }
});

test("版本能力集：notify.send + 只读能力两条", () => {
  const set = versionCapabilitySet();
  assert.deepEqual(set, [NOTIFY_CAPABILITY_KEY, READONLY_CAPABILITY_KEY]);
});

test("员工/用户命名前缀落位（幂等复用与 clean 定位依据）", () => {
  assert.ok(DEMO_EMPLOYEE_NAME.startsWith(EMPLOYEE_NAME_PREFIX));
  assert.ok(DEMO_USERNAME.startsWith("demo-employee-user-"));
});

// ── 连接参数解析（CLI > env 别名 > 默认），与 demo-seed 同口径 ──────────────

test("--help 文案：覆盖三个连接 flag 与 --clean", () => {
  const text = usageText();
  for (const flag of ["--base-url", "--username", "--password", "--user-password", "--clean"]) {
    assert.ok(text.includes(flag), `usage 缺 ${flag}`);
  }
});

test("连接参数：环境变量别名生效（ACF_API_URL / ACF_USER）", () => {
  const r = resolveConnectionArgs({
    args: [],
    env: { ACF_API_URL: "http://ci-host:3105", ACF_USER: "seed-bot", ACF_PASSWORD: "pw" },
  });
  assert.equal(r.baseUrl, "http://ci-host:3105");
  assert.equal(r.username, "seed-bot");
  assert.equal(r.password, "pw");
});

test("连接参数：正名优先于别名", () => {
  const r = resolveConnectionArgs({
    args: [],
    env: {
      ACF_BASE_URL: "http://primary:3105",
      ACF_API_URL: "http://legacy:3105",
      ACF_USERNAME: "primary-user",
      ACF_USER: "legacy-user",
    },
  });
  assert.equal(r.baseUrl, "http://primary:3105");
  assert.equal(r.username, "primary-user");
});

test("连接参数：显式 CLI 优先于环境变量", () => {
  const r = resolveConnectionArgs({
    args: ["--base-url", "http://cli:3105", "--username", "cli-user", "--password", "cli-pw"],
    env: { ACF_BASE_URL: "http://env:3105", ACF_PASSWORD: "env-pw" },
  });
  assert.equal(r.baseUrl, "http://cli:3105");
  assert.equal(r.username, "cli-user");
  assert.equal(r.password, "cli-pw");
});

test("连接参数：都没有时回退默认（password 无默认值）", () => {
  const r = resolveConnectionArgs({ args: [], env: {} });
  assert.equal(r.baseUrl, DEFAULT_BASE_URL);
  assert.equal(r.username, DEFAULT_USERNAME);
  assert.equal(r.password, undefined);
  assert.equal(r.userPassword, DEMO_USER_PASSWORD_DEFAULT);
});

test("连接参数：尾斜杠削掉、空白 env 视同未设置", () => {
  const r = resolveConnectionArgs({ args: ["--base-url", "http://host:3105///"], env: { ACF_USER: "  " } });
  assert.equal(r.baseUrl, "http://host:3105");
  assert.equal(r.username, DEFAULT_USERNAME);
});

test("连接参数：flag 后缺值直接报错，不静默回落", () => {
  assert.throws(
    () => resolveConnectionArgs({ args: ["--base-url", "--username", "u"], env: {} }),
    /--base-url 缺少取值/,
  );
  assert.throws(
    () => resolveOption({ flag: "--password", args: ["--password"], env: {} }),
    /--password 缺少取值/,
  );
});

test("unwrap 拆信封且非信封 passthrough；listItems 支持 data/items/list 数组", () => {
  assert.deepEqual(unwrap({ code: 0, message: "ok", data: { a: 1 } }), { a: 1 });
  assert.deepEqual(unwrap({ plain: true }), { plain: true });
  assert.deepEqual(listItems({ code: 0, data: [{ id: 1 }] }), [{ id: 1 }]);
  assert.deepEqual(listItems({ items: [{ id: 2 }] }), [{ id: 2 }]);
  assert.deepEqual(listItems({ list: [{ id: 3 }] }), [{ id: 3 }]);
  assert.throws(() => listItems({ data: {} }), /missing items/);
});

test("幂等查找纯函数：能力 key / 员工名 / 用户名 / active user 授权", () => {
  assert.equal(findCapability([{ key: "notify.send" }], "notify.send").key, "notify.send");
  assert.equal(findCapability([], "notify.send"), undefined);
  assert.equal(findEmployee([{ name: DEMO_EMPLOYEE_NAME }], DEMO_EMPLOYEE_NAME).name, DEMO_EMPLOYEE_NAME);
  assert.equal(findUser([{ username: DEMO_USERNAME }], DEMO_USERNAME).username, DEMO_USERNAME);
  const grants = [
    { id: "g1", principalKind: "system", userId: 7, status: "active" },
    { id: "g2", principalKind: "user", userId: 7, status: "revoked" },
    { id: "g3", principalKind: "user", userId: 7, status: "active" },
  ];
  assert.equal(findActiveUserGrant(grants, 7).id, "g3");
  assert.equal(findActiveUserGrant(grants, 8), undefined);
});

test("buildSummary：缺省字段为 null，created/reused/cleaned 落位", () => {
  const s = buildSummary({ capabilityKey: NOTIFY_CAPABILITY_KEY, created: { a: 1 }, reused: { b: 2 } });
  assert.equal(s.employeeId, null);
  assert.equal(s.versionId, null);
  assert.equal(s.userId, null);
  assert.equal(s.grantId, null);
  assert.equal(s.capabilityKey, NOTIFY_CAPABILITY_KEY);
  assert.deepEqual(s.created, { a: 1 });
  assert.deepEqual(s.reused, { b: 2 });
  assert.deepEqual(s.cleaned, []);
});

// ── mock fetch 真跑 ensure* 链：首跑创建 + 二次幂等复用 ──────────────────────

function json(data, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify({ code: 0, message: "ok", data }),
  };
}

function makeMockStore() {
  return {
    capabilities: [],
    employees: [],
    versions: {}, // employeeId -> []
    grants: {},   // employeeId -> []
    users: [],
    posts: [],
  };
}

function installFetch(store) {
  globalThis.fetch = async (url, options = {}) => {
    const u = new URL(url);
    const method = options.method ?? "GET";
    const body = options.body ? JSON.parse(options.body) : null;
    const path = u.pathname;

    if (path === "/api/capabilities" && method === "GET") return json(store.capabilities);
    if (path === "/api/capabilities" && method === "POST") {
      const row = { id: `cap-${body.key}`, ...body };
      store.capabilities.push(row);
      store.posts.push({ path, method, body });
      return json(row, 201);
    }
    if (path === "/api/employees" && method === "GET") return json({ data: store.employees, total: store.employees.length, page: 1, pageSize: 100 });
    if (path === "/api/employees" && method === "POST") {
      const row = { id: `emp-${store.employees.length + 1}`, ...body, status: "draft" };
      store.employees.push(row);
      store.posts.push({ path, method, body });
      return json(row, 201);
    }
    const empVer = path.match(/^\/api\/employees\/([^/]+)\/versions$/);
    if (empVer && method === "GET") return json(store.versions[empVer[1]] ?? []);
    if (empVer && method === "POST") {
      const row = { id: `ver-${store.versions[empVer[1]]?.length ?? 0}`, employeeId: empVer[1], status: "draft", ...body };
      (store.versions[empVer[1]] ??= []).push(row);
      store.posts.push({ path, method, body });
      return json(row, 201);
    }
    const publish = path.match(/^\/api\/employees\/([^/]+)\/versions\/([^/]+)\/publish$/);
    if (publish && method === "POST") {
      const list = store.versions[publish[1]] ?? [];
      const row = list.find((v) => v.id === publish[2]);
      row.status = "published";
      store.posts.push({ path, method, body });
      return json(row);
    }
    const grantList = path.match(/^\/api\/employees\/([^/]+)\/grants$/);
    if (grantList && method === "GET") return json(store.grants[grantList[1]] ?? []);
    if (grantList && method === "POST") {
      const row = { id: `grant-${store.grants[grantList[1]]?.length ?? 0}`, employeeId: grantList[1], status: "active", ...body };
      (store.grants[grantList[1]] ??= []).push(row);
      store.posts.push({ path, method, body });
      return json(row, 201);
    }
    if (path === "/api/users" && method === "GET") return json({ items: store.users, total: store.users.length, page: 1, pageSize: 100 });
    if (path === "/api/users" && method === "POST") {
      const row = { id: store.users.length + 1, ...body };
      store.users.push(row);
      store.posts.push({ path, method, body });
      return json(row, 201);
    }
    const userPatch = path.match(/^\/api\/users\/(\d+)$/);
    if (userPatch && method === "PATCH") {
      const row = store.users.find((u) => String(u.id) === userPatch[1]);
      Object.assign(row, body);
      store.posts.push({ path, method, body });
      return json(row);
    }
    throw new Error(`unexpected ${method} ${path}`);
  };
}

{
  const originalFetch = globalThis.fetch;
  const store = makeMockStore();
  installFetch(store);
  try {
    const caps = await ensureCapabilities("http://mock.admin", "t");
    assert.deepEqual(caps.created.sort(), [NOTIFY_CAPABILITY_KEY, READONLY_CAPABILITY_KEY]);
    assert.deepEqual(caps.reused, []);

    const emp = await ensureEmployee("http://mock.admin", "t");
    assert.equal(emp.reused, false);
    const ver = await ensureVersion("http://mock.admin", "t", emp.employeeId);
    assert.equal(ver.reused, false);
    const user = await ensureUser("http://mock.admin", "t", DEMO_USER_PASSWORD_DEFAULT);
    assert.equal(user.reused, false);
    const grant = await ensureGrant("http://mock.admin", "t", emp.employeeId, user.userId);
    assert.equal(grant.reused, false);

    assert.ok(emp.employeeId && ver.versionId && grant.grantId);
    // 版本草稿能力集必须含 notify.send + 只读能力。
    const draftBody = store.posts.find((p) => p.path.endsWith("/versions") && p.method === "POST").body;
    assert.deepEqual(draftBody.capabilitySet, versionCapabilitySet());
    // 授权为 user 主体、subset 空（不额外收窄）。
    const grantBody = store.posts.find((p) => p.path.endsWith("/grants") && p.method === "POST").body;
    assert.equal(grantBody.principalKind, "user");
    assert.deepEqual(grantBody.capabilitySubset, []);

    const summary = buildSummary({
      capabilityKey: NOTIFY_CAPABILITY_KEY,
      employeeId: emp.employeeId,
      versionId: ver.versionId,
      userId: user.userId,
      grantId: grant.grantId,
      username: DEMO_USERNAME,
      created: { employee: emp.employeeId, version: ver.versionId, user: user.userId, grant: grant.grantId },
      reused: {},
    });
    assert.ok(JSON.stringify(summary).includes('"employeeId"'));

    // 二次 seed：全部复用，不再 POST 建对象（用户走 PATCH 对齐口令）。
    const postsBefore = store.posts.length;
    const caps2 = await ensureCapabilities("http://mock.admin", "t");
    const emp2 = await ensureEmployee("http://mock.admin", "t");
    const ver2 = await ensureVersion("http://mock.admin", "t", emp2.employeeId);
    const user2 = await ensureUser("http://mock.admin", "t", DEMO_USER_PASSWORD_DEFAULT);
    const grant2 = await ensureGrant("http://mock.admin", "t", emp2.employeeId, user2.userId);
    assert.equal(caps2.reused.length, 2);
    assert.equal(emp2.reused, true);
    assert.equal(ver2.reused, true);
    assert.equal(user2.reused, true);
    assert.equal(grant2.reused, true);
    const postCalls = store.posts.slice(postsBefore).filter((p) => p.method === "POST");
    assert.equal(postCalls.length, 0, "二次 seed 不得重复 POST 建对象");
    passed += 1;
    console.log("  ok - 首跑创建闭环 + 二次幂等复用（无重复 POST）");
  } finally {
    globalThis.fetch = originalFetch;
  }
}

// 反证：能力 POST 被拒 ⇒ 链路抛错（不静默当成功）。
{
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options = {}) => {
    const u = new URL(url);
    if (u.pathname === "/api/capabilities" && (options.method ?? "GET") === "GET") return json([]);
    if (u.pathname === "/api/capabilities") return json({ code: 500, message: "rejected" }, 500);
    throw new Error(`unexpected ${u.pathname}`);
  };
  try {
    await assert.rejects(() => ensureCapabilities("http://mock.admin", "t"), /create capability.*failed \(500\)/);
    passed += 1;
    console.log("  ok - 能力创建 500 反证：抛错非静默成功");
  } finally {
    globalThis.fetch = originalFetch;
  }
}

// 反证：员工创建响应缺 id ⇒ 抛错（不给下游拼 undefined 路径）。
{
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options = {}) => {
    const u = new URL(url);
    if (u.pathname === "/api/employees" && (options.method ?? "GET") === "GET") return json({ data: [], total: 0 });
    if (u.pathname === "/api/employees") return json({ id: null }, 201);
    throw new Error(`unexpected ${u.pathname}`);
  };
  try {
    await assert.rejects(() => ensureEmployee("http://mock.admin", "t"), /response missing id/);
    passed += 1;
    console.log("  ok - 员工响应缺 id 反证：抛错");
  } finally {
    globalThis.fetch = originalFetch;
  }
}

console.log(`\n${passed} assertions passed`);
process.exit(0);

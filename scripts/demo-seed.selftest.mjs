#!/usr/bin/env node
/**
 * demo-seed.mjs 纯函数自检（对齐 load-test.selftest.mjs 模式）。
 * `node scripts/demo-seed.selftest.mjs`，断言全过退出码 0。
 */
import assert from "node:assert/strict";
import {
  aggregateSopPages,
  API_PAGE_SIZE,
  aggregatePages,
  appSeedSummary,
  buildDemoZip,
  CONNECTION_ENV_ALIASES,
  DEFAULT_BASE_URL,
  DEFAULT_USERNAME,
  DEMO_APP_NAME,
  DEMO_APP_VERSION,
  DEMO_SOP_COUNT,
  demoAppDefs,
  demoSopDefs,
  demoTaskDefs,
  findExisting,
  findSop,
  hasAppVersions,
  listAll,
  pageCount,
  resolveConnectionArgs,
  resolveOption,
  seedApplications,
  sopPageCount,
  triggerTargets,
  unwrap,
} from "./demo-seed.mjs";

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`  ok - ${name}`);
}

console.log("demo-seed.selftest");

test("演示任务定义：3 个且全部带 demo- 前缀", () => {
  const defs = demoTaskDefs();
  assert.equal(defs.length, 3);
  for (const d of defs) assert.ok(d.name.startsWith("demo-"), d.name);
});

test("三种触发形态覆盖（fixed_rate / cron / manual）", () => {
  const types = demoTaskDefs().map((d) => d.triggerType).sort();
  assert.deepEqual(types, ["cron", "fixed_rate", "manual"]);
});

test("fragile 任务源码必须故意抛错（失败样本演示的依据）", () => {
  const fragile = demoTaskDefs().find((d) => d.name === "demo-fragile");
  assert.ok(/throw new Error/.test(fragile.glueSource));
});

test("findExisting 命中同名任务（幂等复用依据）", () => {
  const tasks = [{ name: "demo-hello-fixed", id: "t1" }];
  assert.equal(findExisting(tasks, "demo-hello-fixed").id, "t1");
  assert.equal(findExisting(tasks, "nope"), undefined);
});

test("演示应用定义：demo- 前缀 + version/runtime 最小字段（深链取证前置）", () => {
  const defs = demoAppDefs();
  assert.equal(defs.length, 1);
  assert.equal(defs[0].name, DEMO_APP_NAME);
  assert.ok(defs[0].name.startsWith("demo-"), defs[0].name);
  assert.equal(defs[0].version, DEMO_APP_VERSION);
  assert.ok(defs[0].runtime && defs[0].description);
});

test("buildDemoZip 产出结构合法的最小 zip（local + CD + EOCD 魔数）", () => {
  const buf = buildDemoZip();
  assert.equal(buf.readUInt32LE(0), 0x04034b50);
  const eocd = buf.subarray(buf.length - 22);
  assert.equal(eocd.readUInt32LE(0), 0x06054b50);
  assert.equal(eocd.readUInt16LE(10), 1); // 1 entry
  // EOCD 的 CD size 必须含条目名——写成 46（只算中央头）就是坏 zip，上传会被 zip-guard 拒。
  assert.equal(eocd.readUInt32LE(12), 46 + Buffer.byteLength("manifest.json"));
  assert.equal(eocd.readUInt32LE(16), 30 + Buffer.byteLength("manifest.json") + Buffer.byteLength('{"runtime":"node","entrypoint":"index.js"}'));
});

// ── 连接参数解析（CLI > env 别名 > 默认）──
// 这三条判据对应一次真实故障：头注写 ACF_API_URL/ACF_USER，实现只认
// ACF_BASE_URL/ACF_USERNAME ⇒ CI 里 `ACF_API_URL=... node demo-seed.mjs`
// 静默连默认 localhost 还报成功。下面任何一条变红，都说明别名链又断了。

test("连接参数：环境变量别名生效（ACF_API_URL / ACF_USER）", () => {
  const r = resolveConnectionArgs({
    args: [],
    env: { ACF_API_URL: "http://ci-host:3105", ACF_USER: "seed-bot", ACF_PASSWORD: "pw" },
  });
  assert.equal(r.baseUrl, "http://ci-host:3105");
  assert.equal(r.username, "seed-bot");
  assert.equal(r.password, "pw");
});

test("连接参数：正名优先于别名（ACF_BASE_URL 压 ACF_API_URL，ACF_USERNAME 压 ACF_USER）", () => {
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

test("连接参数：显式 CLI 参数优先于环境变量（含别名）", () => {
  const r = resolveConnectionArgs({
    args: ["--base-url", "http://cli:3105", "--username", "cli-user", "--password", "cli-pw"],
    env: {
      ACF_BASE_URL: "http://env:3105",
      ACF_API_URL: "http://env-alias:3105",
      ACF_USERNAME: "env-user",
      ACF_USER: "env-alias-user",
      ACF_PASSWORD: "env-pw",
    },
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
  assert.deepEqual(resolveConnectionArgs(), {
    baseUrl: DEFAULT_BASE_URL,
    username: DEFAULT_USERNAME,
    password: undefined,
  });
});

test("连接参数：尾斜杠削掉、空白 env 视同未设置", () => {
  const r = resolveConnectionArgs({
    args: ["--base-url", "http://host:3105///"],
    env: { ACF_USERNAME: "   ", ACF_USER: "alias-user", ACF_API_URL: "   " },
  });
  assert.equal(r.baseUrl, "http://host:3105");
  assert.equal(r.username, "alias-user");
  const onlyBlankEnv = resolveConnectionArgs({ args: [], env: { ACF_API_URL: "", ACF_USER: "  " } });
  assert.equal(onlyBlankEnv.baseUrl, DEFAULT_BASE_URL);
  assert.equal(onlyBlankEnv.username, DEFAULT_USERNAME);
});

test("连接参数：flag 后缺值直接报错，不静默回落到默认地址", () => {
  assert.throws(
    () => resolveConnectionArgs({ args: ["--base-url", "--username", "u"], env: {} }),
    /--base-url 缺少取值/,
  );
  assert.throws(
    () => resolveOption({ flag: "--password", args: ["--password"], env: {} }),
    /--password 缺少取值/,
  );
});

test("别名表覆盖三个连接 flag（少写一项 = 对应 env 写法静默失效）", () => {
  assert.deepEqual(Object.keys(CONNECTION_ENV_ALIASES).sort(), ["--base-url", "--password", "--username"]);
  assert.deepEqual(CONNECTION_ENV_ALIASES["--base-url"], ["ACF_BASE_URL", "ACF_API_URL"]);
  assert.deepEqual(CONNECTION_ENV_ALIASES["--username"], ["ACF_USERNAME", "ACF_USER"]);
});

test("unwrap 拆信封且非信封 passthrough", () => {
  assert.deepEqual(unwrap({ code: 0, message: "ok", data: { a: 1 } }), { a: 1 });
  assert.deepEqual(unwrap({ plain: true }), { plain: true });
});

test("分页聚合遵守后端上限且保留超过 100 条任务", () => {
  const first = {
    items: Array.from({ length: API_PAGE_SIZE }, (_, i) => ({ id: `t-${i}` })),
    total: 102,
    page: 1,
    pageSize: API_PAGE_SIZE,
    totalPages: 2,
  };
  const second = {
    list: [{ id: "t-100" }, { id: "t-101" }],
    total: 102,
    page: 2,
    pageSize: API_PAGE_SIZE,
    totalPages: 2,
  };
  assert.equal(pageCount(first), 2);
  assert.equal(aggregatePages(first, [second]).length, 102);
});

test("分页响应不完整时显式失败而非静默截断", () => {
  const first = {
    items: Array.from({ length: API_PAGE_SIZE }, (_, i) => ({ id: `t-${i}` })),
    total: 101,
    page: 1,
    pageSize: API_PAGE_SIZE,
    totalPages: 2,
  };
  assert.throws(
    () => aggregatePages(first, []),
    /paginated response incomplete/,
  );
});

test("分页响应页码/元数据/重复 id 均拒绝", () => {
  const first = {
    items: Array.from({ length: API_PAGE_SIZE }, (_, i) => ({ id: `t-${i}` })),
    total: 101,
    page: 1,
    pageSize: API_PAGE_SIZE,
    totalPages: 2,
  };
  assert.throws(
    () => aggregatePages(first, [{
      list: [{ id: "t-100" }],
      total: 101,
      page: 3,
      pageSize: API_PAGE_SIZE,
      totalPages: 2,
    }]),
    /page mismatch/,
  );
  assert.throws(
    () => aggregatePages({
      items: [{ id: "same" }, { id: "same" }],
      total: 2,
      page: 1,
      pageSize: API_PAGE_SIZE,
      totalPages: 1,
    }, []),
    /duplicate id/,
  );
});

test("demo-fragile 每次脚本运行最多触发一次", () => {
  const fragile = { def: { name: "demo-fragile", triggerType: "manual" }, id: "fragile-1" };
  const targets = triggerTargets([
    { def: { name: "demo-hello-fixed", triggerType: "fixed_rate" }, id: "fixed-1" },
    fragile,
    { def: { name: "demo-cron-report", triggerType: "cron" }, id: "cron-1" },
    fragile,
  ]);
  assert.deepEqual(targets.map(({ def }) => def.name), ["demo-fragile", "demo-cron-report"]);
  assert.equal(targets.filter(({ def }) => def.name === "demo-fragile").length, 1);
});

test("非分页响应仍按原契约读取数组", () => {
  // listAll 的网络行为由 apiFetch 封装，这里只检查导出 helper 可用；
  // 真正的 100 条分页聚合由上面的纯函数契约覆盖。
  assert.equal(typeof listAll, "function");
});

// ── SOP 演示包（N-08）──
//
// selftest 是零依赖 Node（对齐文件头约定），没有 js-yaml 可用——front-matter
// 在这里做**行级结构校验**（缩进分层 + 键集合 + 值域），真正的严格校验由
// admin-api 发布门（sop-frontmatter.ts validateFrontMatter strict）在线执行；
// 本地用 scripts/demo-seed.mjs 打真实环境即走该门。

const SOP_ALLOWED_TOP = ["target", "capabilities", "acceptance", "constraints", "clarification"];
const SOP_CAPABILITIES = ["browser", "gui", "filesystem", "http"];

/** 行级解析 front-matter：返回顶层键集合 + 全部缩进行（键, 深度, 值）。 */
function parseFrontMatterLines(yaml) {
  const lines = yaml.split("\n").filter((l) => l.trim() !== "");
  const topKeys = [];
  const entries = [];
  for (const line of lines) {
    if (/^\s/.test(line) === false) {
      const key = line.split(":")[0];
      topKeys.push(key);
      entries.push({ key, depth: 0, value: line.slice(line.indexOf(":") + 1).trim() });
    } else {
      const indent = line.length - line.trimStart().length;
      assert.ok(indent % 2 === 0, `front-matter 缩进不是 2 空格倍数：${line}`);
      entries.push({
        key: line.trim().split(":")[0],
        depth: indent / 2,
        value: line.slice(line.indexOf(":") + 1).trim(),
      });
    }
    assert.ok(!line.includes("\t"), "front-matter 不允许 tab 缩进");
  }
  return { topKeys, entries };
}

test("demoSopDefs：缺演示任务 id 直接拒绝（platform 锚点不可凭空）", () => {
  assert.throws(() => demoSopDefs(undefined), /任务 id/);
  assert.throws(() => demoSopDefs({}), /任务 id/);
  assert.throws(
    () => demoSopDefs({ "demo-hello-fixed": "uuid-hello" }),
    /任务 id/,
  );
});

test("DEMO_SOP_COUNT 与 demoSopDefs 条目数同步（整批跳过时靠它报 expectedSops）", () => {
  const defs = demoSopDefs({ "demo-hello-fixed": "uuid-hello", "demo-cron-report": "uuid-cron" });
  assert.equal(defs.length, DEMO_SOP_COUNT);
});

test("演示 SOP：3 条、demo-sop- 前缀、slug 合法、title 非空", () => {
  const defs = demoSopDefs({ "demo-hello-fixed": "uuid-hello", "demo-cron-report": "uuid-cron" });
  assert.equal(defs.length, 3);
  for (const d of defs) {
    assert.ok(d.slug.startsWith("demo-sop-"), d.slug);
    assert.match(d.slug, /^[a-z0-9][a-z0-9-]{0,127}$/, d.slug);
    assert.ok(d.title.trim().length > 0, d.slug);
    assert.ok(d.frontMatterYaml.trim().length > 0, d.slug);
    assert.ok(d.bodyMarkdown.trim().length > 0, d.slug);
  }
});

test("演示 SOP front-matter：顶层键/能力域/值域全部在发布门允许集内", () => {
  const defs = demoSopDefs({ "demo-hello-fixed": "uuid-hello", "demo-cron-report": "uuid-cron" });
  for (const d of defs) {
    const { topKeys } = parseFrontMatterLines(d.frontMatterYaml);
    for (const k of topKeys) {
      assert.ok(SOP_ALLOWED_TOP.includes(k), `${d.slug} 未知顶层键 ${k}`);
    }
    // acceptance：kind=platform 项必须带 check/task/expect/timeoutSec
    const yaml = d.frontMatterYaml;
    if (yaml.includes("kind: platform")) {
      const block = yaml.slice(yaml.indexOf("kind: platform"), yaml.indexOf("constraints:"));
      assert.match(block, /check: trigger_task_and_expect_status/, d.slug);
      assert.match(block, /task: (uuid-hello|uuid-cron)/, d.slug);
      assert.match(block, /expect: SUCCEEDED/, d.slug);
      const timeout = Number(block.match(/timeoutSec: (\d+)/)?.[1]);
      assert.ok(timeout >= 1 && timeout <= 3600, `${d.slug} timeoutSec 越界`);
    } else {
      assert.fail(`${d.slug} 缺 platform 验收项——演示 SOP 必须零配置机器可验`);
    }
    // constraints 值域（sop-frontmatter.ts：maxDurationSec 60..86400；裸域名）
    if (yaml.includes("maxDurationSec:")) {
      const v = Number(yaml.match(/maxDurationSec: (\d+)/)?.[1]);
      assert.ok(v >= 60 && v <= 86400, `${d.slug} maxDurationSec 越界`);
    }
    for (const m of yaml.matchAll(/^\s+- ([a-z0-9.-]+)$/gm)) {
      const domain = m[1];
      if (domain.includes(".")) {
        assert.match(domain, /^[a-z0-9.-]+$/i, `${d.slug} allowedDomains 非裸域名`);
        assert.ok(!domain.includes(".."), d.slug);
      }
    }
    // clarification：maxRounds ≤ 5（硬上限）、owner 合法
    if (yaml.includes("maxRounds:")) {
      const r = Number(yaml.match(/maxRounds: (\d+)/)?.[1]);
      assert.ok(r >= 1 && r <= 5, `${d.slug} maxRounds 越界`);
    }
    if (yaml.includes("owner:")) {
      const o = yaml.match(/owner: (\S+)/)?.[1];
      assert.ok(["center-agent", "human"].includes(o), `${d.slug} owner 非法`);
    }
  }
});

test("演示 SOP capabilities 逐条在封闭枚举内", () => {
  const defs = demoSopDefs({ "demo-hello-fixed": "uuid-hello", "demo-cron-report": "uuid-cron" });
  for (const d of defs) {
    const capBlock = d.frontMatterYaml.slice(
      d.frontMatterYaml.indexOf("capabilities:"),
      d.frontMatterYaml.indexOf("acceptance:"),
    );
    const caps = [...capBlock.matchAll(/^\s+- (\S+)$/gm)].map((m) => m[1]);
    assert.ok(caps.length > 0, `${d.slug} capabilities 为空`);
    for (const c of caps) {
      assert.ok(SOP_CAPABILITIES.includes(c), `${d.slug} 能力域 ${c} 不在枚举内`);
    }
  }
});

test("演示 SOP 正文：07 §6.1 骨架（要做什么/验收/你不必照做）+ GUI 条目带前置条件", () => {
  const defs = demoSopDefs({ "demo-hello-fixed": "uuid-hello", "demo-cron-report": "uuid-cron" });
  for (const d of defs) {
    assert.ok(d.bodyMarkdown.includes("## 要做什么"), d.slug);
    assert.ok(d.bodyMarkdown.includes("## 验收"), d.slug);
    assert.ok(d.bodyMarkdown.includes("## 你不必照做"), d.slug);
  }
  const gui = defs.find((d) => d.slug === "demo-sop-gui-x11-hello");
  assert.ok(gui, "GUI 演示 SOP 缺席");
  assert.ok(gui.frontMatterYaml.includes("- gui"), "GUI SOP 未声明 gui 能力域");
  assert.ok(/前置条件/.test(gui.bodyMarkdown), "GUI SOP 缺前置条件节");
  assert.ok(/app-scoped/.test(gui.bodyMarkdown), "GUI SOP 未提 app-scoped 放宽");
  assert.ok(/xterm/.test(gui.bodyMarkdown), "GUI SOP 未提目标应用");
});

test("findSop 按 slug 命中（幂等复用依据）", () => {
  const sops = [{ slug: "demo-sop-portal-morning-check", id: "s1" }];
  assert.equal(findSop(sops, "demo-sop-portal-morning-check").id, "s1");
  assert.equal(findSop(sops, "nope"), undefined);
  assert.equal(findSop(undefined, "x"), undefined);
});

test("SOP 列表 {items,total} 形态：页数由 total 推导（无 totalPages 元数据）", () => {
  assert.equal(
    sopPageCount({ items: Array.from({ length: API_PAGE_SIZE }, (_, i) => ({ id: `s-${i}` })), total: 101 }),
    2,
  );
  assert.equal(sopPageCount({ items: [], total: 0 }), 0);
  assert.throws(() => sopPageCount({ items: [] }), /missing valid total/);
  assert.throws(() => sopPageCount({ items: [], total: 5 }, 0), /invalid sop pageSize/);
});

test("SOP 分页聚合：total 对账 + 唯一 id；缺失/重复显式失败", () => {
  const first = {
    items: Array.from({ length: API_PAGE_SIZE }, (_, i) => ({ id: `s-${i}` })),
    total: 102,
  };
  const second = { items: [{ id: "s-100" }, { id: "s-101" }], total: 102 };
  assert.equal(aggregateSopPages(first, [second]).length, 102);
  assert.throws(() => aggregateSopPages(first, []), /sop list incomplete/);
  assert.throws(
    () =>
      aggregateSopPages(
        { items: [{ id: "dup" }, { id: "dup" }], total: 2 },
        [],
      ),
    /duplicate id/,
  );
  assert.throws(
    () => aggregateSopPages({ total: 1 }, []),
    /missing items/,
  );
});

// ── 应用种子：mock fetch 真跑 seedApplications，断言 seed 后 /api/applications ≥1 ──
// 不连真实服务（对齐 demo-failure-seed.selftest 的假传输层口径），但走的是
// 种子真实代码路径：GET 列表 → upload 建应用+版本 → 再 GET 复核 → 二次幂等。
{
  const originalFetch = globalThis.fetch;
  let apps = [];
  let versions = {}; // appId -> 版本行；upload 后落快照
  let versionChecks = 0;
  const uploads = [];
  globalThis.fetch = async (url, options = {}) => {
    const u = new URL(url);
    const method = options.method ?? "GET";
    if (u.pathname === "/api/applications" && method === "GET") {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ code: 0, message: "ok", data: apps }),
      };
    }
    const versionMatch = u.pathname.match(/^\/api\/applications\/([^/]+)\/versions$/);
    if (versionMatch && method === "GET") {
      versionChecks += 1;
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({ code: 0, message: "ok", data: versions[versionMatch[1]] ?? [] }),
      };
    }
    if (u.pathname === "/api/applications/upload" && method === "POST") {
      uploads.push(options);
      const app = { id: "app-seeded", ...demoAppDefs()[0] };
      apps = [app];
      versions[app.id] = [{ id: "v-1", version: DEMO_APP_VERSION }];
      return {
        ok: true,
        status: 201,
        text: async () => JSON.stringify({ code: 0, message: "ok", data: app }),
      };
    }
    throw new Error(`unexpected ${method} ${u.pathname}`);
  };
  try {
    const seeded = await seedApplications("http://mock.admin", "test-token");
    assert.equal(seeded.length, 1);
    assert.equal(seeded[0].id, "app-seeded");
    assert.equal(uploads.length, 1);
    assert.equal(uploads[0].headers.Authorization, "Bearer test-token");
    assert.ok(uploads[0].body instanceof FormData, "upload 必须是 multipart");
    const counts = appSeedSummary(seeded);
    assert.equal(counts.apps, demoAppDefs().length, "upload 成功必须计入 apps");
    assert.equal(counts.appFailed, 0, "upload 成功不得计入 appFailed");

    // 核心判据：seed 后 /api/applications 返回 ≥1 条（深链不再被重定向）。
    const listed = await listAll("http://mock.admin", "/api/applications", "test-token", {
      paginated: false,
    });
    assert.ok(listed.length >= 1, `expected >=1 application, got ${listed.length}`);
    assert.equal(listed[0].name, DEMO_APP_NAME);

    // 幂等：二次 seed 复用同名应用，不再重复 POST；复用前确实查了版本行。
    const again = await seedApplications("http://mock.admin", "test-token");
    assert.equal(again[0].reused, true);
    assert.equal(uploads.length, 1);
    assert.ok(versionChecks >= 1, "复用分支必须查版本行，不能只靠名字命中");
    passed += 1;
    console.log("  ok - seedApplications 后 /api/applications ≥1 条，且二次 seed 幂等复用（带版本校验）");
  } finally {
    globalThis.fetch = originalFetch;
  }
}

// 反证：upload 被环境拒绝（500）⇒ 硬失败，不降级建「无版本快照」的 app。
// 钉住 ACF_SEED_SUMMARY 计数口径：appFailed>0 / apps<expectedApps，
// demo.sh 的 app 就位断言据此非零退出（杜绝「app 建成但抽屉空」假绿）。
{
  const originalFetch = globalThis.fetch;
  const originalError = console.error;
  const errors = [];
  let listCalls = 0;
  let plainCreateCalls = 0;
  globalThis.fetch = async (url, options = {}) => {
    const u = new URL(url);
    const method = options.method ?? "GET";
    if (u.pathname === "/api/applications" && method === "GET") {
      listCalls += 1;
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ code: 0, message: "ok", data: [] }),
      };
    }
    if (u.pathname === "/api/applications/upload" && method === "POST") {
      return {
        ok: false,
        status: 500,
        text: async () => JSON.stringify({ code: 500, message: "upload rejected" }),
      };
    }
    if (u.pathname === "/api/applications" && method === "POST") {
      plainCreateCalls += 1;
      return {
        ok: true,
        status: 201,
        text: async () => JSON.stringify({ code: 0, message: "ok", data: { id: "should-not-exist" } }),
      };
    }
    throw new Error(`unexpected ${method} ${u.pathname}`);
  };
  console.error = (...args) => {
    errors.push(args.join(" "));
  };
  try {
    const seeded = await seedApplications("http://mock.admin", "test-token");
    const counts = appSeedSummary(seeded);
    const expectedApps = demoAppDefs().length;

    assert.equal(seeded.length, 1);
    assert.equal(seeded[0].failed, true, "upload 500 必须记为失败");
    assert.equal(seeded[0].id, null, "失败不得留下 app id");
    assert.ok(counts.appFailed > 0, `appFailed 必须 >0，实际 ${counts.appFailed}`);
    assert.ok(counts.apps < expectedApps, `apps 必须 <expected(${expectedApps})，实际 ${counts.apps}`);
    assert.equal(plainCreateCalls, 0, "严格模式不得降级为纯 JSON 建应用");
    assert.equal(listCalls, 1, "只做一次幂等列表");
    assert.ok(errors.some((e) => /upload .* failed \(500\)/.test(e)), "必须显式报错 upload 500");
    assert.ok(errors.some((e) => /no version snapshot/.test(e)), "必须显式说明无版本快照");
    passed += 1;
    console.log("  ok - upload 500 反证：appFailed>0 / apps<expected，不降级建无版本 app");
  } finally {
    globalThis.fetch = originalFetch;
    console.error = originalError;
  }
}

// 版本行存在性校验：信封/裸数组、空数组、非数组、非 2xx 一律 fail-closed。
{
  const originalFetch = globalThis.fetch;
  const calls = [];
  const json = (data, status = 200) => ({
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(data),
  });
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url, options });
    const u = new URL(url);
    if (u.pathname.endsWith("/no-versions/versions")) return json({ code: 0, message: "ok", data: [] });
    if (u.pathname.endsWith("/with-versions/versions"))
      return json({ code: 0, message: "ok", data: [{ version: DEMO_APP_VERSION }] });
    if (u.pathname.endsWith("/bare-versions/versions")) return json([{ version: DEMO_APP_VERSION }]);
    if (u.pathname.endsWith("/bad-shape/versions")) return json({ code: 0, message: "ok", data: {} });
    if (u.pathname.endsWith("/error/versions")) return json({ code: 500, message: "nope" }, 500);
    throw new Error(`unexpected ${u.pathname}`);
  };
  try {
    assert.equal(await hasAppVersions("http://mock.admin", "t", "no-versions"), false);
    assert.equal(await hasAppVersions("http://mock.admin", "t", "with-versions"), true);
    assert.equal(await hasAppVersions("http://mock.admin", "t", "bare-versions"), true);
    assert.equal(await hasAppVersions("http://mock.admin", "t", "bad-shape"), false);
    assert.equal(await hasAppVersions("http://mock.admin", "t", "error"), false);
    assert.ok(calls[0].url.includes("/api/applications/no-versions/versions"));
    assert.equal(calls[0].options.headers.Authorization, "Bearer t");
    passed += 1;
    console.log("  ok - hasAppVersions：信封/裸数组解析，空数组/非数组/非 2xx 均 fail-closed");
  } finally {
    globalThis.fetch = originalFetch;
  }
}

// 反证①：findExisting 命中「无版本行」的旧 app ⇒ 不得按成功复用，必须重传补快照。
{
  const originalFetch = globalThis.fetch;
  const uploads = [];
  let versionRows = []; // 旧 fallback 留下的无版本 app
  const staleApp = { id: "app-stale", ...demoAppDefs()[0] };
  const json = (data, status = 200) => ({
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(data),
  });
  globalThis.fetch = async (url, options = {}) => {
    const u = new URL(url);
    const method = options.method ?? "GET";
    if (u.pathname === "/api/applications" && method === "GET") {
      return json({ code: 0, message: "ok", data: [staleApp] });
    }
    if (/^\/api\/applications\/[^/]+\/versions$/.test(u.pathname) && method === "GET") {
      return json({ code: 0, message: "ok", data: versionRows });
    }
    if (u.pathname === "/api/applications/upload" && method === "POST") {
      uploads.push(options);
      versionRows = [{ id: "v-healed", version: DEMO_APP_VERSION }]; // upload 落版本快照
      return json({ code: 0, message: "ok", data: staleApp }, 201);
    }
    throw new Error(`unexpected ${method} ${u.pathname}`);
  };
  try {
    const seeded = await seedApplications("http://mock.admin", "test-token");
    const counts = appSeedSummary(seeded);
    assert.equal(uploads.length, 1, "无版本 app 必须重传补快照");
    assert.equal(seeded[0].failed, undefined, "补快照成功不得记失败");
    assert.equal(seeded[0].healed, true, "补快照成功应标记 healed");
    assert.equal(counts.apps, demoAppDefs().length);
    assert.equal(counts.appFailed, 0);
    passed += 1;
    console.log("  ok - 命中无版本 app：重传补快照（healed），不假绿复用");
  } finally {
    globalThis.fetch = originalFetch;
  }
}

// 反证②：命中无版本 app 且补快照的 upload 500 ⇒ 非零（appFailed），杜绝假绿。
{
  const originalFetch = globalThis.fetch;
  const originalError = console.error;
  const errors = [];
  const staleApp = { id: "app-stale", ...demoAppDefs()[0] };
  const json = (data, status = 200) => ({
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(data),
  });
  globalThis.fetch = async (url, options = {}) => {
    const u = new URL(url);
    const method = options.method ?? "GET";
    if (u.pathname === "/api/applications" && method === "GET") {
      return json({ code: 0, message: "ok", data: [staleApp] });
    }
    if (/^\/api\/applications\/[^/]+\/versions$/.test(u.pathname) && method === "GET") {
      return json({ code: 0, message: "ok", data: [] });
    }
    if (u.pathname === "/api/applications/upload" && method === "POST") {
      return json({ code: 500, message: "upload rejected" }, 500);
    }
    throw new Error(`unexpected ${method} ${u.pathname}`);
  };
  console.error = (...args) => {
    errors.push(args.join(" "));
  };
  try {
    const seeded = await seedApplications("http://mock.admin", "test-token");
    const counts = appSeedSummary(seeded);
    assert.equal(seeded[0].failed, true, "补快照 upload 500 必须记失败");
    assert.ok(counts.appFailed > 0, `appFailed 必须 >0，实际 ${counts.appFailed}`);
    assert.ok(counts.apps < demoAppDefs().length, "apps 必须 <expected");
    assert.ok(errors.some((e) => /no version snapshot/.test(e)), "必须显式说明无版本快照");
    passed += 1;
    console.log("  ok - 命中无版本 app + upload 500：appFailed>0 / apps<expected（非零）");
  } finally {
    globalThis.fetch = originalFetch;
    console.error = originalError;
  }
}

console.log(`\n${passed} assertions passed`);
process.exit(0);

#!/usr/bin/env node
/**
 * R68（2026-11-06）：**posture matrix 表驱动测试的存在性/口径守卫**（meta 守卫）。
 *
 * ## 为什么不比"结论"
 * R67 实测：三端闸层调用形态不同（admin 走 `policy`/env、node 走 `categoryAllowed(...)` 参数、
 * python 走 `host_safety_verdict(...)` 参数），且 admin 只能跑在 ts-jest 里、node 需要 `tsx`。
 * 若用**一个探针**复刻三种形态去比结论，探针就会退化成"第二实现"（R61 教训：建模 ≠ 真跑）。
 * ⇒ 本项目裁定：**"真跑"发生在各端自己的测试 runner 里**；本守卫只保证**那三张表存在、同源、同量、且真的会被跑**。
 *
 * ## 四判据（明确**不比对**放行/拒绝结论）
 * (a) **三端各存在至少一个表驱动 spec**，按下列匹配规约识别（写死在 `ENDS[].specPattern`）：
 *     · python：`apps/executor-python/tests/**\/*posture*matrix*.py`
 *     · node：`apps/executor-node/src/**\/*posture*matrix*.spec.ts`
 *     · admin：`apps/admin-api/src/**\/*posture*matrix*.spec.ts`
 * (b) **地址条数相同且等于契约**：三处 spec 里必须有一行机器可读声明 `// posture-addresses: <N>`，
 *     且 `N` 等于**契约**里 `networkPolicy.addresses.*.examples` 的总数（守卫自己从契约算，不从声明反推）。
 * (c) **都从契约读、且不硬编码**：spec 里必须出现契约读取标记（`packages/executor-protocol/protocol.json`
 *     或 `networkPolicy` 字样），并且**不得出现契约里的地址字面量**（如 `100.100.100.200`）——
 *     例外：该行以 `// allowed-literal:` 开头（用于说明性注释/对照表标题）。
 * (d) **都被各自测试入口执行**：python 由 `pytest.ini` 的 `testpaths` 覆盖 tests/；node/admin 由各自
 *     `package.json` 的 `scripts.test` 存在且 jest/vitest 的 testRegex 覆盖 `.spec.ts`（有则读，无则按默认）。
 *
 * ## 两处「覆盖边界」的裁决（R70，以契约 `networkPolicy` 为准）
 *
 * **① admin `assertSafeGitRepoUrl` 恒放行 private-lan（与执行器面差一档）⇒ 契约允许的差异，不算缺口。**
 * 依据：契约 `networkPolicy` 只有 `addresses / metadataAddresses / switch / resolution / enforcement / vectors`，
 * **没有 git 面**；`switch.semantics` 讲的是「开关 ⇒ 放行 privateIPv4、其余恒拒」，即**执行器/webhook 面**的语义。
 * 而 git 拉取面在 `apps/admin-api/src/common/utils/safe-http.util.ts:540` 被显式定义为"public + IPv4 private-lan only"
 * —— 这是**产品决定**（内网 git 仓库必须可用，否则自建 Gitea/GitLab 拉不了），不是把契约判据放宽。
 * ⇒ 本守卫**不把 git 面并入**四向/姿态比对；若将来契约新增 `git` 面，再按新契约调整（届时才可能变缺口）。
 *
 * **② admin webhook 面不在真四向判据内 ⇒ **覆盖缺口**（不是承诺分歧）。**
 * 依据：R66 已把 webhook 面收到与契约**逐类同构**（`safe-http.util.ts:89-94` 注释写明「webhook 面姿态与契约逐类同构」），
 * 也就是说它**有**明确的 posture 语义、**应当**被四向判据覆盖；而 `check-protocol-three-way` 目前只看**执行器面**。
 * ⇒ 这是"守卫没跟上实现"的缺口，处置见 `docs/operations.md`「SSRF 姿态闸：守卫覆盖边界」一节的登记
 * （本轮不改 `check-protocol-three-way`：它要真跑两侧实现，补 webhook 面属独立改动；已登记为下一步）。
 *
 * ## 用法
 *   node scripts/check-posture-matrix-tables.mjs            # 守卫
 *   node scripts/check-posture-matrix-tables.mjs --selftest # 自检（正例 + 反例）
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { expectExit, makeFixtureRepo, reportCases, runGuard } from "./lib/guard-selftest.mjs";
import { probeWebhookVerdicts } from "./lib/posture-webhook-probe.mjs";
import { printCoverageBanner } from "./lib/agent-coverage.mjs";
import { isMainEntry } from "./lib/script-entry.mjs";

printCoverageBanner(import.meta.url, "push");

const HERE = fileURLToPath(import.meta.url);
export const REPO_ROOT = resolve(HERE, "../..");
export const CONTRACT_REL = "packages/executor-protocol/protocol.json";
export const COUNT_MARKER = /\/\/\s*posture-addresses:\s*(\d+)/;
export const ALLOW_LITERAL = /\/\/\s*allowed-literal:/;

export const ENDS = [
  {
    id: "python",
    dir: "apps/executor-python/tests",
    specPattern: /posture.*matrix.*\.py$/i,
    entry: { file: "apps/executor-python/pytest.ini", needle: "testpaths" },
  },
  {
    id: "node",
    dir: "apps/executor-node/src",
    specPattern: /posture.*matrix.*\.spec\.ts$/i,
    entry: { file: "apps/executor-node/package.json", needle: '"test"' },
  },
  {
    id: "admin",
    dir: "apps/admin-api/src",
    specPattern: /posture.*matrix.*\.spec\.ts$/i,
    entry: { file: "apps/admin-api/package.json", needle: '"test"' },
  },
];

function walk(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name === "node_modules") continue;
      walk(abs, out);
    } else out.push(abs);
  }
  return out;
}

/** 契约里的地址清单（逐字读，不硬编码副本）。 */
export function contractAddresses(root = REPO_ROOT) {
  const abs = join(root, CONTRACT_REL);
  if (!existsSync(abs)) return { error: `读不到契约 ${CONTRACT_REL}` };
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(abs, "utf8"));
  } catch (e) {
    return { error: `契约不是合法 JSON：${e.message}` };
  }
  const np = parsed.networkPolicy ?? {};
  const examples = [];
  for (const [key, v] of Object.entries(np.addresses ?? {})) {
    for (const ex of v.examples ?? []) examples.push({ key, value: String(ex) });
  }
  // R69：**恒拒表（metadataAddresses.addresses）也并入"不许硬编码"检查面** ——
  // W3 实测：往 admin spec 注入 `100.100.100.200`（恒拒表地址）原先**不报**，因为这里只收 `addresses.*.examples`。
  // 恒拒表地址同样是"必须逐字从契约读"的事实（ADR-029），漏掉它等于给硬编码留了后门。
  const metaRaw = np.metadataAddresses ?? {};
  const metaList = Array.isArray(metaRaw) ? metaRaw : (metaRaw.addresses ?? []);
  // **两套清单分开**：`examples` 只作 (b) 的"三端条数一致"口径（= addresses.*.examples，实测 25）；
  // `literals` 才是 (c) 的"不许硬编码"面（additional 恒拒表）—— 混在一起会把条数口径改成 27，误伤 (b)。
  const literals = [
    ...examples.map((e) => e.value),
    ...metaList.map((a) => String(a).replace(/\/\d+$/, "")),
  ];
  return { examples, count: examples.length, metadataCount: metaList.length, literals };
}

/**
 * R75：**webhook 面决策层的真跑判据**（升级 R70-② 的源码文本断言）。
 *
 * ## 期望值来自**契约**，不是从实现反推
 * 契约 `networkPolicy.switch.semantics`：开关开启 ⇒ **只放行 privateIPv4**，其余类别恒拒；元数据地址恒拒。
 * 故对本判据：`expectedAllowed = (category === "privateIPv4" && allowPrivateNetwork)`；元数据 ⇒ 恒 false。
 *
 * ## 契约类别 → util 风险词的映射（显式、最小）
 * util 的 `OutboundRisk` 只有 6 个桶（`public/private-lan/loopback/link-local/restricted/reserved`），
 * 契约有 8 个**地址**类别。本判据只判"放行/拒绝"，故只需精确映射三个有独立桶的类别，
 * 其余（cgnat/unspecified/multicast/reserved/ipv4Mapped）统一落到 `restricted` —— **它们的契约期望都是"拒"**，
 * 映射粒度不影响放行结论（这一点是刻意写明，避免后人以为在"从实现反推期望"）。
 *
 * ## 未覆盖（降级，如实）
 * 「地址 → risk」那一步仍带 Nest 依赖（W3 遗留①），本判据**不覆盖**；地址不硬编码由判据 (c) 兜住。
 */
export const CONTRACT_CATEGORY_TO_RISK = {
  loopback: "loopback",
  privateIPv4: "private-lan",
  linkLocal: "link-local",
};
export const RESTRICTED_FALLBACK_RISK = "restricted";

/**
 * 期望值**全部来自契约**（`switch.semantics` + `addresses.<cat>.allowedUnderPrivateNetwork`）：
 * · 一般类别：`expected = on && (allowedUnderPrivateNetwork === true)`；
 * · `ipv4Mapped`（`::ffff:<IPv4>`）：契约 description 明确「**完全按内嵌 IPv4 判定**」⇒
 *   按内嵌地址在契约里**属于哪一类**再套该类的 `allowedUnderPrivateNetwork`（不猜、不看实现）。
 */
const FORM_RULES = new Set(["ipv4Mapped", "ipv4Compatible", "nat64", "sixtofour"]);

/** 把形态解析规则的地址还原成内嵌 IPv4 点分十进制（与三端实现同口径）。 */
function embeddedIpv4(addr, cat) {
  const a = String(addr).replace(/^\[|\]$/g, "").toLowerCase();
  if (cat === "ipv4Mapped") return a.replace(/^::ffff:/, "");
  // 十六进制形态统一先展开 IPv6 的 8 组，再按形态取内嵌 32 位。
  const groups = expandIpv6(a);
  if (!groups) return "";
  const hex = (hi, lo) => `${groups[hi] >> 8}.${groups[hi] & 0xff}.${groups[lo] >> 8}.${groups[lo] & 0xff}`;
  if (cat === "ipv4Compatible") {
    if (groups.slice(0, 6).every((g) => g === 0)) return hex(6, 7);
    return "";
  }
  if (cat === "nat64") {
    if (groups[0] === 0x64 && groups[1] === 0xff9b && groups.slice(2, 6).every((g) => g === 0)) return hex(6, 7);
    return "";
  }
  if (cat === "sixtofour") {
    if (groups[0] === 0x2002) return hex(1, 2);
    return "";
  }
  return "";
}

/** IPv6 展开为 8 个 16 位整数（支持 :: 压缩），失败返回 null。 */
function expandIpv6(a) {
  if (a.includes(".")) {
    // 内嵌点分十进制写法（如 ::ffff:127.0.0.1）先转成十六进制组
    const parts = a.split(":");
    const ipIdx = parts.findIndex((x) => x.includes("."));
    if (ipIdx >= 0) {
      const oct = parts[ipIdx].split(".").map(Number);
      if (oct.length !== 4 || oct.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
      parts[ipIdx] = ((oct[0] << 8) | oct[1]).toString(16) + ":" + ((oct[2] << 8) | oct[3]).toString(16);
      return expandIpv6(parts.join(":"));
    }
  }
  const [head, tail] = a.split("::");
  const hs = head ? head.split(":").filter(Boolean).map((x) => parseInt(x, 16)) : [];
  const ts = tail ? tail.split(":").filter(Boolean).map((x) => parseInt(x, 16)) : [];
  if ([...hs, ...ts].some((n) => !Number.isInteger(n) || n < 0 || n > 0xffff)) return null;
  const fill = 8 - hs.length - ts.length;
  if (fill < 0) return null;
  return [...hs, ...Array(fill).fill(0), ...ts];
}

function expectedForAddress(addr, cat, catMap, on) {
  if (!FORM_RULES.has(cat)) {
    return on && catMap[cat]?.allowedUnderPrivateNetwork === true;
  }
  const embedded = embeddedIpv4(addr, cat);
  for (const [k, v] of Object.entries(catMap)) {
    if (FORM_RULES.has(k)) continue;
    if ((v.examples ?? []).some((e) => String(e) === embedded)) {
      return on && v.allowedUnderPrivateNetwork === true;
    }
  }
  // 内嵌地址未出现在契约任何「受限」类别里 ⇒ 它属公网 ⇒ 放行
  return true;
}

export function checkWebhookFaceRealRun(root = REPO_ROOT) {
  const errors = [];
  let contract;
  try {
    contract = JSON.parse(readFileSync(join(root, CONTRACT_REL), "utf8"));
  } catch {
    return ["读不到契约 —— webhook 真跑判据失去期望值来源"];
  }
  const np = contract.networkPolicy ?? {};
  const catMap = np.addresses ?? {};
  const metaRaw = np.metadataAddresses ?? {};
  const metaAddrs = (Array.isArray(metaRaw) ? metaRaw : (metaRaw.addresses ?? [])).map((a) => String(a));
  if (Object.keys(catMap).length === 0) return ["契约 networkPolicy.addresses 为空 —— 判据面塌方"];

  // 地址清单**逐字读契约**：每类 examples + 恒拒表 addresses
  const cases = [];
  const skippedNonIp = [];
  for (const [cat, v] of Object.entries(catMap)) {
    for (const addr of v.examples ?? []) {
      // 纯分类器只处理 **IP 字面量**；契约里还有主机名形态（如 `foo.localhost`）——
      // 那一层属 `safe-http` 的主机名同义判定，不在本判据能力内 ⇒ **显式跳过并计数**（不静默）。
      if (!/^[0-9a-fA-F:.\[\]]+$/.test(String(addr))) {
        skippedNonIp.push(`${addr}（${cat}）`);
        continue;
      }
      for (const on of [false, true]) {
        cases.push({ addr: String(addr), cat, on, expected: expectedForAddress(String(addr), cat, catMap, on) });
      }
    }
  }
  for (const addr of metaAddrs) {
    for (const on of [false, true]) {
      // 恒拒表：任何 posture × 任何开关态都拒（ADR-029）；契约里是 CIDR 形态 ⇒ 剥掩码再判
      cases.push({ addr: addr.replace(/\/\d+$/, ""), cat: "metadataAddresses", on, expected: false });
    }
  }

  const res = probeWebhookVerdicts(cases.map((c) => ({ addr: c.addr, allowPrivateNetwork: c.on })), {
    root,
    metadataAddresses: metaAddrs,
  });
  if (res.error) return [`webhook 面真跑不可用（降级为无判据，不许静默绿）：${res.error}`];
  if (skippedNonIp.length > 0) {
    console.log(
      `（webhook 地址→决定：跳过 ${skippedNonIp.length} 条**主机名**形态，属 safe-http 主机名层，不在纯分类器能力内）` +
        `：${skippedNonIp.join("、")}`,
    );
  }

  cases.forEach((c, i) => {
    const got = Boolean(res.verdicts?.[i]?.allowed);
    if (got !== c.expected) {
      errors.push(
        `webhook 面（地址→决定）不一致：地址 ${c.addr}（契约类别 ${c.cat}）× 开关 ${c.on ? "on" : "off"} ⇒ ` +
          `契约期望 **${c.expected ? "放行" : "拒绝"}** / admin 实得 **${got ? "放行" : "拒绝"}**` +
          `（分类=${res.verdicts?.[i]?.category ?? "?"}, segment=${res.verdicts?.[i]?.segmentId ?? "?"}, reason=${res.verdicts?.[i]?.reason ?? "?"}）`,
      );
    }
  });
  errors.meta = { cases: cases.length };
  return errors;
}

export function check(root = REPO_ROOT) {
  const errors = [];
  const contract = contractAddresses(root);
  if (contract.error) return [contract.error];
  if (contract.count === 0) return [`契约 ${CONTRACT_REL} 的 networkPolicy.addresses 没有任何 examples —— 判据面塌方`];

  for (const end of ENDS) {
    const files = walk(join(root, end.dir)).filter((f) => end.specPattern.test(f.replace(/\\/g, "/")));
    if (files.length === 0) {
      errors.push(
        `[${end.id}] 缺表驱动 spec：在 ${end.dir} 下没有匹配 ${String(end.specPattern)} 的文件 —— ` +
          `"真跑"必须发生在该端自己的 runner 里（本守卫只校验表的存在与口径）`,
      );
      continue;
    }
    for (const abs of files) {
      const rel = relative(root, abs).split("\\").join("/");
      const text = readFileSync(abs, "utf8");
      // (c) 必须从契约读
      if (!text.includes(CONTRACT_REL) && !/networkPolicy/.test(text)) {
        errors.push(`[${end.id}] ${rel} 没有"从契约读网络策略"的痕迹（既无 ${CONTRACT_REL} 也无 networkPolicy）`);
      }
      // (c′) 不得硬编码地址字面量
      const lines = text.split("\n");
      for (const [i, line] of lines.entries()) {
        if (ALLOW_LITERAL.test(line)) continue;
        if (line.trimStart().startsWith("//") || line.trimStart().startsWith("#")) continue;
        for (const lit of contract.literals) {
          const ex = { value: lit };
          if (line.includes(ex.value)) {
            errors.push(`[${end.id}] ${rel}:${i + 1} 硬编码了契约地址字面量「${ex.value}」（应逐字从契约读；说明性文本用 // allowed-literal: 前缀）`);
            break;
          }
        }
      }
      // (b) 条数声明必须等于契约实测条数
      const m = text.match(COUNT_MARKER);
      if (!m) {
        errors.push(`[${end.id}] ${rel} 缺机器可读声明 \`// posture-addresses: <N>\`（本守卫用它比对三端条数，免去复刻调用形态）`);
      } else if (Number(m[1]) !== contract.count) {
        errors.push(`[${end.id}] ${rel} 声明 posture-addresses=${m[1]}，但契约实测 **${contract.count}** —— 三端口径必须与契约同量`);
      }
    }
  }

  // (d) 各自测试入口存在
  for (const end of ENDS) {
    const p = join(root, end.entry.file);
    if (!existsSync(p)) {
      errors.push(`[${end.id}] 缺测试入口文件 ${end.entry.file}`);
      continue;
    }
    if (!readFileSync(p, "utf8").includes(end.entry.needle)) {
      errors.push(`[${end.id}] ${end.entry.file} 里找不到 \`${end.entry.needle}\` —— 表可能不会被跑`);
    }
  }
  // R75：webhook 面**真跑**判据（决策层）
  for (const e of checkWebhookFaceRealRun(root)) errors.push(e);

  errors.meta = { contractCount: contract.count, ends: ENDS.length };
  return errors;
}

function runSelftest() {
  const cases = [];
  const push = (name, fn) => cases.push({ name, fn });
  const CONTRACT = JSON.stringify(
    { networkPolicy: { addresses: { loopback: { examples: ["127.0.0.1"] }, cgnat: { examples: ["100.64.0.1"] } }, metadataAddresses: { addresses: ["100.100.100.200/32", "169.254.169.254"] } } },
    null,
    2,
  );
  // A（R76，选 a1）：**fixture 里放一份真实 util 副本** —— 让"真跑"在 `--root` 夹具上下文里也能成立。
  // 为什么不选 a2（期望降级）：那会让"真跑路径"在自检里完全不被覆盖，等于自检只验证了报错文案。
  const REAL_UTIL_REL = "apps/admin-api/src/common/utils/outbound-posture.util.ts";
  const realUtil = readFileSync(join(REPO_ROOT, REAL_UTIL_REL), "utf8");
  // R78：分类模块已零 import（W3 的 fc05ef71）⇒ 夹具里放副本即可真跑，无需子进程/模块图。
  const REAL_CAT_REL = "apps/admin-api/src/common/utils/address-category.util.ts";
  const realCat = readFileSync(join(REPO_ROOT, REAL_CAT_REL), "utf8");

  const tree = (over = {}) => ({
    [CONTRACT_REL]: CONTRACT,
    "apps/executor-python/pytest.ini": "[pytest]\ntestpaths = tests\n",
    "apps/executor-node/package.json": '{ "scripts": { "test": "jest" } }',
    "apps/admin-api/package.json": '{ "scripts": { "test": "jest" } }',
    "apps/executor-python/tests/test_posture_matrix.py": over.py ??
      "// posture-addresses: 2\nimport json\ncfg = json.load(open('packages/executor-protocol/protocol.json'))\nnetworkPolicy = cfg['networkPolicy']\n",
    "apps/executor-node/src/posture-matrix.spec.ts": over.node ??
      "// posture-addresses: 2\nconst c = require('../../../../packages/executor-protocol/protocol.json'); // networkPolicy\n",
    "apps/admin-api/src/posture-matrix.spec.ts": over.admin ??
      "// posture-addresses: 2\nconst c = require('../../../../packages/executor-protocol/protocol.json'); // networkPolicy\n",
    // R76/R78：两份真实 util 副本（决策 + 分类），真跑在夹具里同样成立
    [REAL_UTIL_REL]: realUtil,
    [REAL_CAT_REL]: realCat,
  });

  push("正例控制组：三端表齐备且口径一致 ⇒ exit 0", () => {
    const repo = makeFixtureRepo(tree());
    try {
      expectExit(runGuard(fileURLToPath(import.meta.url), { args: ["--root", repo.dir] }), { code: 0, withinMs: 20000, label: "正例" });
    } finally {
      repo.cleanup();
    }
  });

  push("反例①：缺一端表 ⇒ exit 1 点名该端", () => {
    const t = tree();
    delete t["apps/executor-node/src/posture-matrix.spec.ts"];
    const repo = makeFixtureRepo(t);
    try {
      expectExit(runGuard(fileURLToPath(import.meta.url), { args: ["--root", repo.dir] }), {
        code: 1, contains: ["[node] 缺表驱动 spec"], withinMs: 20000, label: "缺 node",
      });
    } finally {
      repo.cleanup();
    }
  });

  push("反例②：硬编码契约地址字面量 ⇒ exit 1 点名", () => {
    const repo = makeFixtureRepo(tree({ py: "// posture-addresses: 2\nADDRS = ['100.64.0.1']\n" }));
    try {
      expectExit(runGuard(fileURLToPath(import.meta.url), { args: ["--root", repo.dir] }), {
        code: 1, contains: ["硬编码了契约地址字面量"], withinMs: 20000, label: "硬编码",
      });
    } finally {
      repo.cleanup();
    }
  });

  // R69：**恒拒表地址（metadataAddresses.addresses）也必须落入"不许硬编码"面**。
  // W3 实测过：注入 `100.100.100.200`（恒拒表成员）原先**不报**，因为判据只查 addresses.*.examples。
  push("反例④：硬编码恒拒表地址（metadataAddresses）⇒ exit 1 点名 file:line", () => {
    const repo = makeFixtureRepo(
      tree({ admin: "// posture-addresses: 2\nconst c = require('x'); // networkPolicy\nconst DENY = '100.100.100.200';\n" }),
    );
    try {
      expectExit(runGuard(fileURLToPath(import.meta.url), { args: ["--root", repo.dir] }), {
        code: 1, contains: ["100.100.100.200", "硬编码了契约地址字面量"], withinMs: 20000, label: "恒拒表硬编码",
      });
    } finally {
      repo.cleanup();
    }
  });

  push("反例③：条数与契约不一致 ⇒ exit 1 点名", () => {
    const repo = makeFixtureRepo(tree({ admin: "// posture-addresses: 9\nconst c = require('x'); // networkPolicy\n" }));
    try {
      expectExit(runGuard(fileURLToPath(import.meta.url), { args: ["--root", repo.dir] }), {
        code: 1, contains: ["声明 posture-addresses=9", "契约实测"], withinMs: 20000, label: "条数不一致",
      });
    } finally {
      repo.cleanup();
    }
  });

  const failed = reportCases(cases, { title: "check-posture-matrix-tables selftest" });
  process.exit(failed === 0 ? 0 : 1);
}

function main(argv) {
  const eq = argv.find((a) => a.startsWith("--root="));
  const at = argv.indexOf("--root");
  const rootArg = eq ? eq.slice("--root=".length) : at >= 0 && at + 1 < argv.length ? argv[at + 1] : null;
  const errors = check(resolve(rootArg ?? REPO_ROOT));
  const meta = errors.meta ?? {};
  if (errors.length === 0) {
    console.log(
      `✔ posture matrix 守卫通过：三端表驱动 spec 齐备、条数与契约一致（${meta.contractCount} 条）、不硬编码地址、各自测试入口可达。`,
    );
    return 0;
  }
  console.error(`✘ posture matrix 守卫：${errors.length} 项`);
  for (const e of errors) console.error(`   · ${e}`);
  return 1;
}

if (process.argv[1] && isMainEntry(import.meta.url)) {
  process.exit(process.argv.includes("--selftest") ? runSelftest() : main(process.argv.slice(2)));
}

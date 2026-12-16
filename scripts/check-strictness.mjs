#!/usr/bin/env node
/**
 * BUILD-01 / BUILD-04：admin-api strict 迁移棘轮 + e2e program 结构守卫。
 *
 * ## 为什么需要它
 *
 * 台账 BUILD-01：控制面主包是全仓唯一 `strict` 完全未开的安装单元（其余 7 个
 * tsconfig 面均 `strict: true`）。迁移分轮推进，期间需要一把棘轮：已开的开关
 * 不能被顺手关回、键不能被删；e2e 测试（BUILD-04）必须真的进 tsc program，
 * 而不是只在真实进程跑到才炸。
 *
 * ## 判据
 *
 * ① 主 program `apps/admin-api/tsconfig.json` 必须显式声明 `noImplicitAny` 与
 *    `strictNullChecks`，取值与 `MAIN_EXPECTED`（NA=true、SNC=false）一致（布尔）。
 *    键被删 / 写成非布尔 / 取值与登记不符 ⇒ 红。
 * ② `tsconfig.base.json` / `tsconfig.spec.json` / `tsconfig.e2e.json` 三个 relaxed
 *    基线必须显式把 `noImplicitAny`、`strictNullChecks` 置为 `false`（spec/e2e 的
 *    NA/SNC backlog 尚未清零，不得靠继承主 program 的 NA:true 漏写 false）。
 * ③ `apps/admin-api/tsconfig.e2e.json` 必须存在：`extends` 指向 `./tsconfig.json`、
 *    `compilerOptions.noEmit === true`、`include` 覆盖 test 目录下递归匹配的 e2e-spec。
 * ④ e2e program 必须被类型检查面引用（admin-api `package.json` 脚本 / 根
 *    `typecheck:all` / `.github/workflows/` 任一出现 `tsconfig.e2e.json`）。
 *    接线按任务边界留给 CI / 后续切片：未引用时记 **advisory**（不红），
 *    但必须在报告里挂账；`--require-wiring` 下未引用直接红。
 *
 * ## 反例（`--selftest` 真子进程黑盒逐条验证，见文件末尾用例）
 *
 * 主 NA 键被删 / 关回 false、主 SNC 漂移、spec 或 e2e 的 NA 被抬到 true、
 * e2e 配置缺失、`include` 漏掉 test/**、`extends` 指错、e2e 未被引用 ——
 * 各自都必须按对应判据变红 / 出 advisory。
 *
 * 用法：`node scripts/check-strictness.mjs [--selftest] [--require-wiring] [--root <dir>]`
 */
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { printCoverageBanner } from "./lib/agent-coverage.mjs";
import { isMainEntry } from "./lib/script-entry.mjs";

// 覆盖计数：用例注册助手 `checkCase` 的调用点数（case ⑥ 走直接 push，不计入）。
printCoverageBanner(import.meta.url, "checkCase");

const SELF = fileURLToPath(import.meta.url);
const HERE = dirname(SELF);
export const DEFAULT_ROOT = resolve(HERE, "..");

const ADMIN_API_DIR = join("apps", "admin-api");
const BASE_CONFIG = join(ADMIN_API_DIR, "tsconfig.json");
const BASE_CONFIG_FILE = join(ADMIN_API_DIR, "tsconfig.base.json");
const E2E_CONFIG = join(ADMIN_API_DIR, "tsconfig.e2e.json");
const SPEC_CONFIG = join(ADMIN_API_DIR, "tsconfig.spec.json");

/**
 * 主 program 棘轮基线（圆次 4，BUILD-01 第一轮）。
 *
 * 实测迁移 backlog（2026-12-16，HEAD 828195487）：
 *  - `noImplicitAny: true`：main 71 / spec 1406 / e2e 185 条；
 *  - `strictNullChecks: true`：main 3542 / spec 4451 / e2e 3589 条
 *    （其中 TS2564 类 DTO 字段未初始化占 3300+）。
 * 圆次 4 已把**生产 main** 的 NA 清零，故主 program 显式 `noImplicitAny: true`；
 * SNC 尚未开，保持 false。spec / e2e 的 NA/SNC backlog 仍在，保持 relaxed。
 */
const MAIN_EXPECTED = {
  noImplicitAny: true,
  strictNullChecks: false,
};

/** spec / e2e 两个 relaxed program 的基线：两键都必须显式为 false。 */
const RELAXED_EXPECTED = {
  noImplicitAny: false,
  strictNullChecks: false,
};

/** relaxed 子 program（与主 program 对照校验）。 */
const RELAXED_CONFIGS = [
  { path: SPEC_CONFIG, label: "spec" },
  { path: E2E_CONFIG, label: "e2e" },
];

/** 剥 tsconfig 里的 `//` 行注释（不触碰字符串字面量内的斜杠），再 JSON.parse。 */
function readTsconfig(path) {
  const raw = readFileSync(path, "utf8");
  let out = "";
  let inStr = false;
  let strCh = "";
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (inStr) {
      out += ch;
      if (ch === strCh && raw[i - 1] !== "\\") inStr = false;
      continue;
    }
    if (ch === '"' || ch === "'") {
      inStr = true;
      strCh = ch;
      out += ch;
      continue;
    }
    if (ch === "/" && raw[i + 1] === "/") {
      while (i < raw.length && raw[i] !== "\n") i += 1;
      out += "\n";
      continue;
    }
    out += ch;
  }
  return JSON.parse(out);
}

/** 扫描类型检查面对 e2e 配置的引用位置。 */
function findE2eReferences(root) {
  const refs = [];

  const adminPkgPath = join(root, ADMIN_API_DIR, "package.json");
  if (existsSync(adminPkgPath)) {
    const pkg = JSON.parse(readFileSync(adminPkgPath, "utf8"));
    for (const [name, cmd] of Object.entries(pkg.scripts ?? {})) {
      if (typeof cmd === "string" && cmd.includes("tsconfig.e2e.json")) {
        refs.push(`apps/admin-api/package.json#scripts.${name}`);
      }
    }
  }

  const rootPkgPath = join(root, "package.json");
  if (existsSync(rootPkgPath)) {
    const pkg = JSON.parse(readFileSync(rootPkgPath, "utf8"));
    for (const [name, cmd] of Object.entries(pkg.scripts ?? {})) {
      if (typeof cmd === "string" && cmd.includes("tsconfig.e2e.json")) {
        refs.push(`package.json#scripts.${name}`);
      }
    }
  }

  const wfDir = join(root, ".github", "workflows");
  if (existsSync(wfDir)) {
    for (const f of readdirSync(wfDir)) {
      if (!/\.ya?ml$/.test(f)) continue;
      const src = readFileSync(join(wfDir, f), "utf8");
      if (src.includes("tsconfig.e2e.json")) refs.push(`.github/workflows/${f}`);
    }
  }

  return refs;
}

/**
 * 校验单个 tsconfig 的 strict 开关：键必须显式存在、布尔、与基线一致。
 * 返回失败条目数组（纯函数，不 process.exit）。
 */
function checkConfigSwitches(configPath, label, expected, root) {
  const out = [];
  const full = join(root, configPath);
  if (!existsSync(full)) {
    out.push(`缺配置 \`${configPath}\``);
    return out;
  }
  let cfg;
  try {
    cfg = readTsconfig(full);
  } catch (err) {
    out.push(`${configPath} 不是合法 JSON：${err.message}`);
    return out;
  }
  for (const key of Object.keys(expected)) {
    const value = cfg.compilerOptions?.[key];
    if (value === undefined) {
      out.push(`\`${configPath}\` 缺 \`compilerOptions.${key}\` —— 开关被删即失去棘轮，必须显式声明`);
      continue;
    }
    if (typeof value !== "boolean") {
      out.push(`\`${configPath}\` 的 \`${key}\` 必须是布尔值，当前：${JSON.stringify(value)}`);
      continue;
    }
    if (value !== expected[key]) {
      out.push(
        `\`${configPath}\` 的 \`${key}\` 取值漂移：当前 \`${value}\`，${label}基线 \`${expected[key]}\`。` +
          `迁移下一轮要开开关时，先把对应错误修净再抬基线；禁止先降开关把类型门关掉。`,
      );
    }
  }
  return out;
}

/**
 * 跑判据（纯函数式：不 process.exit，便于 selftest）。
 *
 * @returns `{ ok: boolean, failures: string[], advisories: string[], switches: object }`
 */
export function checkStrictness(root = DEFAULT_ROOT) {
  const failures = [];
  const advisories = [];

  // ── ① 主 program / base / relaxed 子 program 开关棘轮 ────────────────────
  failures.push(...checkConfigSwitches(BASE_CONFIG, "主 program", MAIN_EXPECTED, root));
  failures.push(...checkConfigSwitches(BASE_CONFIG_FILE, "base 基线", RELAXED_EXPECTED, root));
  for (const child of RELAXED_CONFIGS) {
    failures.push(...checkConfigSwitches(child.path, child.label, RELAXED_EXPECTED, root));
  }

  const mainSwitches = {};
  const mainPath = join(root, BASE_CONFIG);
  if (existsSync(mainPath)) {
    try {
      const main = readTsconfig(mainPath);
      for (const key of Object.keys(MAIN_EXPECTED)) mainSwitches[key] = main.compilerOptions?.[key];
    } catch {
      /* 条目已由 checkConfigSwitches 记录 */
    }
  }

  // ── ② e2e program 结构 ─────────────────────────────────────────────────
  const e2ePath = join(root, E2E_CONFIG);
  if (!existsSync(e2ePath)) {
    failures.push(`缺 \`${E2E_CONFIG}\` —— e2e-spec 不在任何 tsc program 里（BUILD-04 事故形态）`);
  } else {
    let e2e;
    try {
      e2e = readTsconfig(e2ePath);
    } catch (err) {
      failures.push(`${E2E_CONFIG} 不是合法 JSON：${err.message}`);
      e2e = null;
    }
    if (e2e) {
      if (e2e.extends !== "./tsconfig.json") {
        failures.push(`\`${E2E_CONFIG}\` 的 \`extends\` 必须是 \`./tsconfig.json\`（当前：${JSON.stringify(e2e.extends)}）`);
      }
      if (e2e.compilerOptions?.noEmit !== true) {
        failures.push(`\`${E2E_CONFIG}\` 必须 \`compilerOptions.noEmit: true\`（纯类型检查，不产构建产物）`);
      }
      const include = e2e.include ?? [];
      if (!include.includes("test/**/*.ts")) {
        failures.push(`\`${E2E_CONFIG}\` 的 \`include\` 必须覆盖 \`test/**/*.ts\`（当前：${JSON.stringify(include)}）`);
      }
    }
  }

  // ── ③ e2e program 接线（本轮 advisory，--require-wiring 下转失败） ─────────
  const refs = existsSync(e2ePath) ? findE2eReferences(root) : [];
  if (refs.length === 0) {
    advisories.push(
      `\`${E2E_CONFIG}\` 尚未被任何类型检查脚本 / 根 \`typecheck:all\` / CI 步骤引用 —— ` +
        `e2e 类型门仍只在真实进程跑到才炸。接线步骤：admin-api/package.json 加 ` +
        `\`typecheck:e2e: tsc -p tsconfig.e2e.json --noEmit\`，串进根 \`typecheck:all\` 与 admin-api-test job。`,
    );
  }

  return { ok: failures.length === 0, failures, advisories, switches: mainSwitches, refs };
}

async function main() {
  const argv = process.argv.slice(2);
  const rootArgIdx = argv.indexOf("--root");
  const root = rootArgIdx >= 0 ? resolve(argv[rootArgIdx + 1]) : DEFAULT_ROOT;
  const requireWiring = argv.includes("--require-wiring");

  if (argv.includes("--selftest")) {
    const { expectExit, makeFixtureRepo, reportCases, runGuard } = await import(
      "./lib/guard-selftest.mjs"
    );
    const cases = [];

    const mainConfig = {
      extends: "./tsconfig.base.json",
      compilerOptions: { noImplicitAny: true, strictNullChecks: false },
    };
    const baseFileConfig = {
      compilerOptions: { noImplicitAny: false, strictNullChecks: false },
    };
    const specConfig = {
      extends: "./tsconfig.json",
      compilerOptions: { noEmit: true, noImplicitAny: false, strictNullChecks: false },
      include: ["src/**/*.ts"],
      exclude: ["node_modules", "dist", "test"],
    };
    const e2eConfig = {
      extends: "./tsconfig.json",
      compilerOptions: {
        noEmit: true,
        noImplicitAny: false,
        strictNullChecks: false,
        types: ["node", "jest", "compression"],
      },
      include: ["test/**/*.ts"],
      exclude: ["node_modules", "dist"],
    };

    const buildFiles = (over = {}) => {
      const files = {
        "apps/admin-api/tsconfig.json": over.main ?? mainConfig,
        "apps/admin-api/tsconfig.base.json": over.baseFile ?? baseFileConfig,
        "apps/admin-api/tsconfig.spec.json": over.spec ?? specConfig,
        "apps/admin-api/package.json": {
          name: "admin-api",
          scripts: over.adminScripts ?? {
            typecheck: "tsc --noEmit",
            "typecheck:specs": "tsc -p tsconfig.spec.json --noEmit",
          },
        },
        "package.json": {
          scripts: over.rootScripts ?? { "typecheck:all": "npm run typecheck:api" },
        },
        ".github/workflows/ci.yml": "jobs:\n  x:\n    steps:\n      - run: npm run typecheck:all\n",
      };
      if (over.e2e !== null) files["apps/admin-api/tsconfig.e2e.json"] = over.e2e ?? e2eConfig;
      return files;
    };

    const checkCase = (label, over, expectOk, needles, absent) => {
      cases.push({
        name: label,
        fn: () => {
          const repo = makeFixtureRepo(buildFiles(over), { prefix: "strict-" });
          try {
            expectExit(runGuard(SELF, { args: ["--root", repo.dir] }), {
              code: expectOk ? 0 : 1,
              contains: needles ?? [],
              absent: absent ?? [],
              label,
            });
          } finally {
            repo.cleanup();
          }
        },
      });
    };

    checkCase(
      "正例：主 NA=true / SNC=false，spec/e2e relaxed，e2e 结构齐备 ⇒ CLI exit 0（绿）",
      {},
      true,
      ["✔ strict 开关与 e2e program 结构"],
      ["✘"],
    );

    checkCase(
      "反例①：主配置删掉 noImplicitAny 键 ⇒ CLI exit 1（红）",
      { main: { compilerOptions: { strictNullChecks: false } } },
      false,
      ["缺 `compilerOptions.noImplicitAny`"],
    );

    checkCase(
      "反例②：主 strictNullChecks 取值漂移（基线 false → true） ⇒ CLI exit 1（红）",
      { main: { compilerOptions: { noImplicitAny: true, strictNullChecks: true } } },
      false,
      ["strictNullChecks` 取值漂移"],
    );

    checkCase(
      "反例③：主 noImplicitAny 关回 false（棘轮回退） ⇒ CLI exit 1（红）",
      { main: { compilerOptions: { noImplicitAny: false, strictNullChecks: false } } },
      false,
      ["noImplicitAny` 取值漂移"],
    );

    checkCase(
      "反例④：e2e 配置缺失 ⇒ CLI exit 1（红）",
      { e2e: null },
      false,
      ["缺 `apps/admin-api/tsconfig.e2e.json`"],
    );

    checkCase(
      "反例⑤：e2e include 漏掉 test/** ⇒ CLI exit 1（红）",
      { e2e: { ...e2eConfig, include: ["src/**/*.ts"] } },
      false,
      ["include` 必须覆盖"],
    );

    checkCase(
      "反例⑥：e2e extends 指错 ⇒ CLI exit 1（红）",
      { e2e: { ...e2eConfig, extends: "./tsconfig.spec.json" } },
      false,
      ["extends` 必须是 `./tsconfig.json"],
    );

    checkCase(
      "反例⑦：spec 把 noImplicitAny 抬到 true（relaxed 基线被破坏） ⇒ CLI exit 1（红）",
      {
        spec: {
          extends: "./tsconfig.json",
          compilerOptions: { noEmit: true, noImplicitAny: true, strictNullChecks: false },
          include: ["src/**/*.ts"],
        },
      },
      false,
      ["tsconfig.spec.json` 的 `noImplicitAny` 取值漂移"],
    );

    checkCase(
      "反例⑧：e2e 把 noImplicitAny 抬到 true（relaxed 基线被破坏） ⇒ CLI exit 1（红）",
      { e2e: { ...e2eConfig, compilerOptions: { ...e2eConfig.compilerOptions, noImplicitAny: true } } },
      false,
      ["tsconfig.e2e.json` 的 `noImplicitAny` 取值漂移"],
    );

    // 接线反例：未引用 e2e 配置 → advisory；默认 exit 0，--require-wiring 下 exit 1。
    cases.push({
      name: "反例⑨：e2e 未被引用 ⇒ 出 advisory（默认 exit 0，--require-wiring exit 1）",
      fn: () => {
        const repo = makeFixtureRepo(buildFiles(), { prefix: "strict-" });
        try {
          const relaxed = runGuard(SELF, { args: ["--root", repo.dir] });
          expectExit(relaxed, { code: 0, contains: ["尚未被任何类型检查脚本"], label: "未引用 advisory" });
          const wired = runGuard(SELF, { args: ["--root", repo.dir, "--require-wiring"] });
          expectExit(wired, { code: 1, contains: ["尚未被任何类型检查脚本"], label: "require-wiring 红" });
        } finally {
          repo.cleanup();
        }
      },
    });

    const failed = reportCases(cases, { title: "check-strictness selftest（真子进程 CLI 黑盒）" });
    process.exit(failed === 0 ? 0 : 1);
  }

  const r = checkStrictness(root);
  const failures = [...r.failures];
  if (requireWiring && r.advisories.length > 0) {
    failures.push(...r.advisories);
  }
  const ok = failures.length === 0;
  if (ok) {
    console.log(
      `✔ strict 开关与 e2e program 结构：noImplicitAny=${r.switches.noImplicitAny}，strictNullChecks=${r.switches.strictNullChecks}；e2e ${r.refs.length ? `已引用（${r.refs.join("、")}）` : "尚未接线"}`,
    );
    for (const a of r.advisories) console.warn(`  · 挂账：${a}`);
    process.exit(0);
  }
  console.error("✘ admin-api strict 棘轮 / e2e program 结构未过：");
  for (const f of failures) console.error(`  · ${f}`);
  process.exit(1);
}

if (process.argv[1] && isMainEntry(import.meta.url)) {
  main().catch((err) => {
    console.error("check-strictness 异常终止：", err?.message ?? err);
    process.exit(2);
  });
}

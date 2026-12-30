#!/usr/bin/env node
/**
 * 「守卫必须被跑到」的自检 —— 防「加了守卫，但没人跑它」。
 *
 * 由来：这个仓库现在有 40+ 个 `scripts/check-*.mjs`。加一个守卫很便宜，**接进
 * CI 才是让它生效的那一步**，而漏接是**完全静默**的：脚本存在、本地能跑、
 * README 里可能还写着它，但 CI 从不执行 —— 于是它保护不了任何东西。
 *
 * 三条判据（③ 为 2026-10-29 新增）：
 *
 *   ① CI 直接执行：守卫文件名出现在任一 `.github/workflows/*.yml` 的 `run:` 段里；
 *   ② CI 经 npm script 执行：文件名出现在 package.json 的某个 script 里，且**那个
 *      script 名**被某个 workflow 调用（CI 常写 `npm run check:xxx`，不写文件名）；
 *   ③ **自检被真的执行**：凡「有自检」的守卫，本地 `test:guards` 与 CI 都必须真的
 *      展开到这条自检的调用。①② 只说「脚本被跑」，对「它自称有自检、但自检永远
 *      不执行」完全盲 —— 2026-10-29 审计实测有 13 处这种长期存活且前后都绿。
 *
 * ## 判据 ③ 的三个概念（可复用、可审计）
 *
 * 「有自检」= 脚本源码里出现**字符串字面量** `--selftest`（`argv.includes("--selftest")`、
 * `a === "--selftest"` 形态；纯注释/纯文档里的 `--selftest` 不算，因为没加引号）
 * **或**存在伴生文件 `<stem>.selftest.mjs`（如 `scripts/docs/check-docs.mjs`）。
 *
 * 「本地跑自检」= 从 package.json 的 `test:guards` 出发，按 `&&` / `||` / `;` / 换行
 * 切分命令（`\` 续行先接上），递归展开 `npm run <name>`（深度上限 10 ≥ 判据要求的
 * 8，带环检测），收集所有 `node <file>` 调用；命中
 * `node <守卫本体> [args] --selftest` 或 `node <伴生 selftest 文件>` 即算跑。
 * **只展开 `npm run`**：`npm test` / `npm start` 这类别名不展开 —— 方向是「少匹配」，
 * 只会造成误红（有人把守卫挂进 `test` 脚本时会被要求显式接线），不会误绿。
 * 同理，`npm run <name> -- --selftest` 这种**参数透传**不跟随（透传到哪一条命令不可
 * 静态判定，跟错会误绿），需要真接自检时请把它写进 script 本体或直接写 `node … --selftest`。
 *
 * 「CI 跑自检」= 对每个 workflow：先剥 YAML 注释（整行 `#` 与行内 ` #`，含 block
 * scalar 内部），取出所有 `run:` 的值（行内标量与 `|` / `>` block scalar，按缩进
 * dedent），再同样递归展开 npm script 后收集调用。**只认 `run:`**：守卫若藏在
 * composite action / 外部 shell 脚本里，本闸看不见 —— 同样是误红方向，已在 CI
 * 里接线的东西不会被漏判成绿。`working-directory:` 也**不参与**路径解析（一律按
 * 仓库根解析）：今天没有任何 check-*.mjs 靠它调用，若将来有人这么挂，本闸会误红，
 * 而不是把「其实没跑」判成绿。
 *
 * ## 第 4 轮守卫审计修正的三处误绿（2026-10-29）
 *
 * 旧实现用 `workflows.includes(文件名)` 做纯子串匹配，两种形态会被判成「已接线」：
 *   ① **把 CI 步骤注释掉**：`#   node scripts/check-x.mjs` 仍然是子串命中 ——
 *      守卫实际从不运行，本闸却报绿（审计已用假根实证）。
 *   ② **脚本名前缀误配**：workflow 写 `npm run check:all`，而 package.json 里
 *      有个 `check` 脚本也调同一守卫时，`includes("npm run check")` 会命中
 *      `npm run check:all` —— 「只被别的 script 间接带跑」与「根本没接线」不可区分。
 * 现在：YAML 注释先剥掉；文件名匹配要求非脚本名字符边界；`npm run <name>`
 *   后必须是非脚本名字符（空白/行尾/引号/`&&`）。
 *
 * ③ 沿用同一套剥注释与边界规则，另外记住「同一文件既有主跑又有 `--selftest` 调用」
 *   必须**合并**而不是后写覆盖（原型实现曾因此把 `--selftest &&` 判成没有自检）。
 *
 * ## R162：扫描面从 `check-*` 扩到 `check-* ∪ agent-*`（2026-11-07）
 *
 * 此前 `scanGuards()` 的正则是 `/^check-.*\.mjs$/` ⇒ `scripts/agent-*.mjs` 一族
 * （6 个）**从不在判据①②③ 的扫描面里**。R160 给其中 4 个补了 `--selftest` 并接进
 * `test:agent` / `test:sop`，但「它们到底接没接」这件事本身没人查 —— 判据管不到
 * 的地方，接得对不对就只剩人的记忆。
 *
 * 扩面**不能只改正则**：`agent-context-token-audit` 与 `agent-event-projection-audit`
 * 会同时落进判据①②③，而扩面那一刻它们一条都没接线（既不在 npm script 里，也不在
 * 任何 workflow 的 run: 里）⇒ 同一轮先给它们接线，再扩面，否则本闸刚扩面就红。
 * 二者的**自检**是离线夹具（0.1 秒、不连 DB），主跑要连库取样本 ⇒ 只接自检，
 * 两面共用 `test:agent` 这一个入口（本地 `test:guards` 与 CI 的 selftests job
 * 都调它）。主跑不进 CI 的理由写在 `//test:agent`（package.json）里。
 *
 * `scripts/lib/` 下是**共用库不是守卫**（`agent-coverage.mjs` 恰好也叫 agent-*），
 * 与判据④ 的 `scanGuardUniverse` 同一口径排除 —— 否则分母会被 `lib/` 污染。
 *
 * ## R163：扫描面纳入 `examples/<子目录>/scripts`（防孤儿守卫）
 *
 * `examples/scripts/check-task-examples.mjs` 有脚本内 `--selftest`，且接线完整
 * （package.json 的 `check:task-examples` / `check:task-examples:selftest` 与 ci.yml
 * 的对应 step）。但它落在 `examples/` 下 —— 判据①②③ 的 `scanGuards()` 与判据④
 * 的 `scanGuardUniverse()` 都只走 `scripts/` + `apps/<子目录>/scripts` + `packages/<子目录>/scripts`，
 * **扫不到它**。后果：它将来被改坏或断接线，两个守卫都抓不到（又一个「静默孤儿」）。
 *
 * 两处扫描面必须**同口径**一起扩：`examples/scripts/`（该脚本实际所在的直接层）与
 * `examples/<子目录>/scripts`（与 apps/packages 同款遍历），否则 ①②③ 说「被跑了」
 * 而 ④ 说「不在分母里」，账对不上。
 * R162 的前置「先接线、再扩面」已满足：该脚本本轮已先接线（上一条切片），扩面不产生
 * 新增未接线守卫。`.selftest.mjs` 伴生文件、`lib/` 共用库的排除规则保持不变。
 *
 * ## 例外（ALLOWLIST / SELFTEST_ALLOWLIST）与「豁免必须可证」
 *
 * ALLOWLIST 管判据①②（脚本要不要被 CI 跑），SELFTEST_ALLOWLIST 管判据③（自检要
 * 不要两面都跑）。两套分开是刻意的：一个守卫可以「CI 跑了主跑」却「自检没人跑」，
 * 合并成一张表就会让第二种情形被前一种豁免顺带盖掉。两套都守同一条纪律——
 * **豁免必须可证，且理由要与事实一致**：
 *
 *   · `report-only`（仅 ALLOWLIST）：不产生红绿判定，reason 必填；
 *   · `covered-elsewhere`：判据本体由别的收集面跑，`mustProve` 必须指向**仓库内
 *     真实存在**的文件（防止「理由是一句假设」）；
 *   · `one-side`（仅 SELFTEST_ALLOWLIST）：只接一面的自检。`sides` 里把一面标
 *     `wired`、另一面标 `exempt` 并给逐面理由。标 `wired` 的那一面是**声明**，
 *     本闸会做**事实核对**：实际没接线 → 结构红「理由与事实不符」（这就是
 *     「声称 CI 跑了，但 ci.yml 里其实没有」这种豁免腐烂的检测口）。
 *
 * 陈旧豁免（目录里已没有这个守卫 / 守卫根本没有自检）同样是结构红——豁免必须回收。
 * 唯一从宽的方向：某面标了 `exempt` 而它**其实已经接线**，只打 `⚠`（多跑一次自检
 * 不产生假绿，且并发改动常顺手把豁免变成多余），不判红。
 *
 * 用法：`node scripts/check-guards-wired.mjs [--selftest] [--root <dir>]`
 *   --selftest：**跑真脚本的子进程**，在临时假根里复现上述误绿/误红 + 判据③ 的
 *              六种形态 + 解析器细节 + 豁免校验（每条用例断言退出码与关键报错文本）。
 *   --root    ：只给 selftest 用：把 fixture 树当仓库根扫（默认 process.cwd()）。
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expectExit, makeFixtureRepo, reportCases, runGuard } from "./lib/guard-selftest.mjs";
import {
  COVERAGE_SCOPE_PREFIX,
  countAssertionCallSites,
  countTableEntries,
  loadCoverageRegistry,
  parseCoverageCount,
  stripCommentsKeepStrings,
} from "./lib/agent-coverage.mjs";

/**
 * 判据①② 的豁免：只报告 / 由别的收集面覆盖的脚本。
 *
 * 每条必须声明 kind：
 *   · `report-only`：不产生红绿判定（只给人看的雷达），reason 必填；
 *   · `covered-elsewhere`：判据本体已被测试/其它 job 收集，`mustProve` 必须
 *     指向**仓库内真实存在**的文件（防止「理由是一句假设」）。
 */
export const ALLOWLIST = {
  "apps/admin-web/scripts/check-real-e2e-preflight.mjs": {
    kind: "covered-elsewhere",
    reason:
      "真栈 Playwright 前置检查：由 apps/admin-web/scripts/playwright.ux-real.config.ts 的 webServer 命令在启动 admin-api 前直接调用（CI admin-web-e2e-authoritative browser-real 等真栈 job 走该 config）；它依赖 admin-api dist 构建产物，不能放进零依赖守卫 job",
    mustProve:
      "apps/admin-web/scripts/playwright.ux-real.config.ts",
  },
  "apps/admin-api/scripts/check-route-authz-matrix.mjs": {
    kind: "covered-elsewhere",
    reason:
      "判据本体 route-authz-matrix.spec.ts 已被 admin-api jest job（--shard）作为普通 spec 收集；本文件只是 CLI 外壳",
    mustProve:
      "apps/admin-api/src/common/guards/__tests__/route-authz-matrix.spec.ts",
  },
};

/**
 * 判据③ 的豁免：有自检、但**刻意**不是两面都跑。
 *
 * 两种 kind：
 *   · `covered-elsewhere`：自检本体由别的收集面跑（如 jest spec 已经收集同一份
 *     判据，再跑一遍 `--selftest` 只是重复），两面都不要求；`mustProve` 必填且
 *     文件必须存在。
 *   · `one-side`：只接一面。`sides` 必须恰好一面 `wired`、一面 `exempt`；
 *     `reason` 必填（为什么另一面不需要），可用 `reasons[side]` 逐面补充。
 *     `wired` 那面会被**事实核对**：实际没跑 → 结构红（理由与事实不符）。
 *
 * 本仓库当前只有一条：route-authz-matrix 的 `--selftest` 只是把 admin-api 的
 * jest spec 再跑一遍，本地零依赖门禁与 CI 的 admin-api 分片都已经收集了那份 spec。
 * `check-release-hygiene` / `check-npm-audit-exemptions` 不需要豁免：它们的**主跑**
 * 要网络/Token，但**自检**是离线 fixture，两面都已真的接线（见 package.json 的
 * `check:release-hygiene:selftest` / `check:npm-audit:selftest` 与 ci.yml 的对应 step）。
 */
export const SELFTEST_ALLOWLIST = {
  "apps/admin-api/scripts/check-route-authz-matrix.mjs": {
    kind: "covered-elsewhere",
    reason:
      "该守卫的 --selftest 只是把 route-authz-matrix.spec.ts 再跑一遍；同一份 spec 已由 admin-api jest job（--shard=*）作为普通 spec 收集，本地 test:guards 也刻意不引入 apps/admin-api 的依赖",
    mustProve:
      "apps/admin-api/src/common/guards/__tests__/route-authz-matrix.spec.ts",
  },
};

const MIN_GUARD_COUNT = 20;

/**
 * 判据④「覆盖计数」登记表：**被声明的守卫必须输出可解析的用例计数，0 即红**。
 *
 * ## 为什么这条判据必须挂在守卫的守卫（本文件）上
 *
 * 病是同一个：**「零条断言」=「全部通过」**。`scripts/agent-trigger-check.mjs`
 * 这类守卫里，用例被整体删除或注释掉时，它照样打印「=== 全部触发器断言通过 ===」
 * 并退出 0 —— CI 全绿，而它保护的东西一个都不剩了。
 *
 * 为什么不能让守卫自己判「我有没有用例」：
 *   · **自证无效**：守卫判自己，等于被测对象自己出考卷。守卫的源码是「被测面」
 *     的一部分，改守卫的人顺手就能把断言改没，顺手也能把计数改成 0；
 *   · **同族互查会一起绿**：让 A 守卫查 B 守卫，两族互查 ⇒ 整族被删就整族绿，
 *     谁也不报警；
 *   · **本仓已有一只「守卫的守卫」**：判据①②③ 管的是「守卫有没有被跑到」，
 *     判据④ 管的是「它被跑到了，还剩下用例吗」——同一只眼的第二个视野，
 *     挂在同一个落点（CI 里同一个 job、同一条命令）比另起一个脚本更容易被盯住。
 *
 * ## 登记表的语义
 *
 * 每条登记 = 一个**可证的事实**：这个守卫用什么断言函数、多少用例算「还活着」。
 *
 *   · `helper`：断言函数名（`check` / `must`）——决定「用例」在这个守卫里长什么样；
 *   · `floor`：用例数下界。低于它 ⇒ 红。取「历史规模的一半左右」，
 *     于是「删光了」「删了一大半」都会红，「正常增删」不会红；
 *   · `args`：跑这个守卫要带的参数（如 `--selftest`）；`[]` = 主跑形态。
 *
 * ## 「登记了但文件没了」= 结构红
 *
 * 登记表里指向一个**不存在的文件**，说明登记腐烂了（守卫被改名/删除），
 * 而腐烂的登记 = 「这条守卫没人管了」。按仓库惯例（豁免必须可证）判**结构红**。
 *
 * ## 本轮只覆盖 agent-* 一族
 *
 * 规格要求「先只覆盖 agent-*.mjs 一族，不做全仓改造」。其余守卫**显式登记为
 * 未覆盖**（见文档里的盘点）——「没登记」不等于「有覆盖」，这个差额必须能被
 * 看见、能被追问，否则登记表就退化成一张自我安慰的表。
 */

/**
 * 判据④ 的**结构性**红线：登记表必须非空。
 *
 * 空表 ⇒ 「一个守卫都没登记」⇒ 判据④ 变成永远绿的死条文。这与仓库里其它判据
 * 的「扫描面下界」是同一个纪律：**下界不许被绕过**。
 */
const MIN_COVERAGE_REGISTRY_SIZE = 1;

/** 判据③ 的本地起点：本地门禁总入口。 */
const LOCAL_GATE = "test:guards";

/** npm script 递归展开深度上限（判据要求 ≥8；16 级链路在本仓库不存在，留足余量）。 */
const MAX_SCRIPT_DEPTH = 10;

function walk(dir, out) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name === "node_modules" || e.name === ".venv" || e.name === "lib") continue;
      walk(p, out);
    } else if (
      /^(?:check|agent)-.*\.mjs$/.test(e.name) &&
      !/\.selftest\.mjs$/.test(e.name)
    ) {
      out.push(p);
    }
  }
}

/**
 * 收集 root 下的守卫脚本（根 scripts/ + apps/<pkg>/scripts + packages/<pkg>/scripts
 * + examples/scripts 直接层 + examples/<子目录>/scripts）。
 *
 * R162：扫描面 = `check-*` ∪ `agent-*`。`agent-*` 一族此前完全不进判据①②③；
 * 补齐时它们必须**先接线再扩面**，理由见文件头「R162」那节。
 * R163：`examples/<子目录>/scripts` 也纳入（防孤儿，前置「先接线再扩面」已满足），
 * 与判据④ 的 `scanGuardUniverse` 同口径；理由见文件头「R163」那节。
 * `lib/` 是共用库（`scripts/lib/agent-coverage.mjs` 也匹配 agent-*），
 * 与判据④ 的 `scanGuardUniverse` 同口径排除：它没有自检，也不该被当成守卫接线。
 */
export function scanGuards(root) {
  const guards = [];
  walk(join(root, "scripts"), guards);
  // examples/ 的布局与 apps/packages 不同：唯一的脚本直接住在 examples/scripts/，
  // 因此除了 examples/<子目录>/scripts 的同款遍历，还要单独走这一层。
  walk(join(root, "examples", "scripts"), guards);
  for (const group of ["apps", "packages", "examples"]) {
    let children = [];
    try {
      children = readdirSync(join(root, group), { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .map((e) => e.name);
    } catch {
      continue;
    }
    for (const child of children) {
      walk(join(root, group, child, "scripts"), guards);
    }
  }
  return guards;
}

/**
 * 剥掉 YAML 注释（整行 + 行内 ` #…`）。
 *
 * 目标只有一个：**注释掉的 CI 步骤不能算接线**。行内剥离可能切掉引号里的 `#`
 * 之后内容，方向是「少匹配」——只会造成误红，不会造成误绿。block scalar 内部的
 * `#` 本是字面量，同样被剥掉，方向一致。
 */
export function stripYamlComments(text) {
  return text
    .split(/\r?\n/)
    .filter((line) => !/^\s*#/.test(line))
    .map((line) => line.replace(/\s+#.*$/, ""))
    .join("\n");
}

/**
 * 只拼接各 workflow 的 **run: 段**（判据①② 的匹配面）。
 *
 * 为什么不能用整份 YAML：第 6 轮八域审计实证——把守卫文件名只写进 step 的
 * `name:`（或 env:/artifact path:）而 run 里是 `echo`，整份文本子串匹配会判
 * 「已接线」，守卫实际从未执行。注释已经在之前修过（stripYamlComments），
 * 非 run: 的**合法 YAML 文本**是同类误绿的第二个入口。
 */
export function readWorkflowRunText(root) {
  const dir = join(root, ".github", "workflows");
  if (!existsSync(dir)) return "";
  return readdirSync(dir)
    .filter((f) => f.endsWith(".yml") || f.endsWith(".yaml"))
    .map((f) => extractRunBlocks(readFileSync(join(dir, f), "utf8")).join("\n"))
    .join("\n");
}

export function readWorkflows(root) {
  const dir = join(root, ".github", "workflows");
  if (!existsSync(dir)) return "";
  return readdirSync(dir)
    .filter((f) => f.endsWith(".yml") || f.endsWith(".yaml"))
    .map((f) => readFileSync(join(dir, f), "utf8"))
    .join("\n");
}

/**
 * 取出一个 workflow 里所有 `run:` 命令文本。
 *
 * 支持三种写法：`- run: node x`（行内）、`run: |` / `run: >-`（block scalar）、
 * `run: "node x"`（带引号的行内）。block scalar 按首行缩进 dedent，保留相对缩进
 * （shell 的 `if` / 续行都靠它）。注释在进入本函数前已被剥离。
 */
export function extractRunBlocks(yamlText) {
  const lines = stripYamlComments(String(yamlText ?? "")).split(/\r?\n/);
  const blocks = [];
  for (let i = 0; i < lines.length; i += 1) {
    const match = /^(\s*(?:-\s+)?)run:\s*(.*)$/.exec(lines[i]);
    if (!match) continue;
    const keyIndent = match[1].length;
    const inline = match[2].trim();
    if (/^[|>][-+]?\d*$/.test(inline)) {
      const body = [];
      let j = i + 1;
      for (; j < lines.length; j += 1) {
        const line = lines[j];
        if (line.trim() === "") {
          body.push("");
          continue;
        }
        if (line.length - line.trimStart().length <= keyIndent) break;
        body.push(line);
      }
      i = j - 1;
      const nonEmpty = body.filter((line) => line.trim() !== "");
      const minIndent = nonEmpty.length
        ? Math.min(...nonEmpty.map((line) => line.length - line.trimStart().length))
        : 0;
      blocks.push(
        body.map((line) => (line.trim() === "" ? "" : line.slice(minIndent))).join("\n"),
      );
    } else {
      blocks.push(inline.replace(/^["']|["']$/g, ""));
    }
  }
  return blocks;
}

/** 按 `&&` / `||` / `;` / 换行切命令；`\` 续行先接上（否则 `--selftest` 会落单）。 */
export function splitCommand(text) {
  return String(text ?? "")
    .replace(/\\\r?\n/g, " ")
    .split(/\r?\n|&&|\|\||;/)
    .map((segment) => segment.trim())
    .filter(Boolean);
}

/**
 * W2（链指针化）：`test:guards:chain` 的值只剩 `node scripts/run-guards-chain.mjs`，
 * 链段本体在外置的 `scripts/guards-chain-steps.json`（与本 runner / matrix 共用同一事实源）。
 * 读不到/损坏 ⇒ null（调用方回落到 package.json 的内联链值 —— 兼容旧分支与夹具）。
 */
const CHAIN_STEPS_URL = new URL("./guards-chain-steps.json", import.meta.url);
let chainStepsCache;
function chainStepsBody() {
  if (chainStepsCache === undefined) {
    try {
      const steps = JSON.parse(readFileSync(CHAIN_STEPS_URL, "utf8"))?.steps;
      chainStepsCache =
        Array.isArray(steps) && steps.length > 0
          ? steps.map((s) => String(s).trim()).filter(Boolean).join(" && ")
          : null;
    } catch {
      chainStepsCache = null;
    }
  }
  return chainStepsCache;
}

/**
 * 递归展开 npm script：输入若干命令文本，返回**全部**命令文本（含输入本身）。
 *
 * 只认 `npm|pnpm|yarn run <name>`（`npm test` 别名不展开，见文件头）。环检测按
 * script 名，深度超过 `maxDepth` 即停——两者都让「自引用 / 互相引用」的
 * package.json 不至于把 selftest 卡死。
 */
export function expandNpmScripts(texts, scripts, { maxDepth = MAX_SCRIPT_DEPTH } = {}) {
  const out = [];
  const visited = new Set();
  const queue = (Array.isArray(texts) ? texts : [texts]).map((text) => ({
    text: String(text ?? ""),
    depth: 0,
  }));
  while (queue.length > 0) {
    const { text, depth } = queue.shift();
    out.push(text);
    if (depth >= maxDepth) continue;
    for (const segment of splitCommand(text)) {
      const re = /(?:npm|pnpm|yarn)\s+run\s+([A-Za-z0-9:@._/-]+)/g;
      let match;
      while ((match = re.exec(segment)) !== null) {
        const name = match[1].replace(/[.,]+$/, "");
        if (visited.has(name)) continue;
        const command = scripts[name];
        if (typeof command !== "string") continue;
        // R22（指针切换后必须同步的一处）：`test:guards:repo` 现在指向矩阵入口
        // `node scripts/guards-repo-matrix.mjs`，它**逐条执行** `test:guards:chain` 里的 134 段。
        // 展开时若只看到那句 node 命令，本地门禁面会被判「什么都没跑」⇒ 所有守卫误报"未接线"。
        // 故把矩阵入口等价代入成「入口命令 + 链定义本体」再继续递归展开。
        // W2：链**再**指针化 —— `test:guards:chain` 的值只剩 `node scripts/run-guards-chain.mjs`，
        // 链定义本体改从 guards-chain-steps.json 读（同一事实源）；JSON 读不到时回落旧内联链值。
        const matrixEntry = /scripts\/guards-repo-matrix\.mjs/.test(command);
        const runnerEntry = /scripts\/run-guards-chain\.mjs/.test(command);
        const chainSteps = chainStepsBody();
        const chainBody =
          chainSteps !== null ? chainSteps : scripts["test:guards:chain"];
        const effective =
          (matrixEntry || runnerEntry) && typeof chainBody === "string"
            ? `${command} && ${chainBody}`
            : command;
        visited.add(name);
        queue.push({ text: effective, depth: depth + 1 });
      }
    }
  }
  return out;
}

/** 命令里 `node <script>` 的路径归一：去引号、去 `$GITHUB_WORKSPACE`/`$PWD` 前缀。 */
function normalizeScriptToken(token) {
  return String(token)
    .trim()
    .replace(/^["']|["']$/g, "")
    .replace(/^\$\{?GITHUB_WORKSPACE\}?\/?/, "")
    .replace(/^\$\{?(?:PWD|CI_PROJECT_DIR)\}?\/?/, "")
    .replace(/^\.\//, "");
}

/**
 * 从命令文本里收集 `node <file> [args]` 调用。
 *
 * 返回 Map<绝对路径, { selftest, invocations }>。同一文件被调用多次时**合并**
 * `selftest`（`--selftest && 主跑` 是仓库标准写法，后一次主跑不能把前一次的自检
 * 覆盖掉 —— 本脚本的原型实现就在这儿出过 bug）。
 */
export function collectInvocations(text, root) {
  const map = new Map();
  const source = String(text ?? "").replace(/\\\r?\n/g, " ");
  const invokeRe =
    /(?:^|[\s;&|(`])(?:node|tsx)\s+((?:--?[^\s]+|-[A-Za-z])\s+)*(?:"([^"]+)"|'([^']+)'|([^\s;&|()]+))([^\n;&|]*)/g;
  for (const line of source.split(/\r?\n/)) {
    invokeRe.lastIndex = 0;
    let match;
    while ((match = invokeRe.exec(line)) !== null) {
      const file = normalizeScriptToken(match[2] ?? match[3] ?? match[4] ?? "");
      const args = match[5] ?? "";
      if (!/\.(?:mjs|cjs|js)$/i.test(file)) continue;
      const abs = resolve(root, file);
      const selftest = /(?:^|\s)--selftest(?:\s|$)/.test(args);
      const prev = map.get(abs);
      map.set(abs, {
        selftest: selftest || Boolean(prev?.selftest),
        invocations: (prev?.invocations ?? 0) + 1,
      });
    }
  }
  return map;
}

/**
 * 判断一个守卫有没有自检。
 *
 * `viaFlag` 要求**字符串字面量**（`"`/`'`/`` ` `` 包住 `--selftest`）：注释或
 * 文档里裸写的 `--selftest` 不算实现，否则「文档写了但没实现」会被要求接线。
 */
export function detectSelftest(abs) {
  const source = readFileSync(abs, "utf8");
  // R156：**只抹注释、保留字符串字面量**后再找 `--selftest`。
  // 此前用**裸正则**扫全文 ⇒ 注释/头注里提到 `--selftest`（本仓极常见）就算
  // 「有自检」⇒ 与本文件自己的文档口径（头注：「纯注释/纯文档里的 `--selftest`
  // 不算」）**相反**。新口径用共用件 `stripCommentsKeepStrings`（只去注释），
  // 注释里的 `--selftest` 不再算数，只有**字面量**（`argv.includes("--selftest")`
  // 形态）才算实现。
  const codeOnly = stripCommentsKeepStrings(source);
  const viaFlag = /["'`]--selftest["'`]/.test(codeOnly);
  const companionAbs = abs.endsWith(".mjs") ? abs.replace(/\.mjs$/, ".selftest.mjs") : null;
  const hasCompanion = companionAbs !== null && existsSync(companionAbs);
  return {
    has: viaFlag || hasCompanion,
    viaFlag,
    companionAbs: hasCompanion ? companionAbs : null,
  };
}

const toArray = (v) => (v === undefined || v === null ? [] : Array.isArray(v) ? v : [v]);
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const relOf = (root, abs) => abs.slice(root.length + 1).split("\\").join("/");

/** 本地（test:guards 展开）与 CI（所有 workflow 的 run: 展开）两侧的自检调用面。 */
function collectSelftestSurfaces(root, scripts) {
  const local = { invocations: new Map(), expanded: [] };
  if (typeof scripts[LOCAL_GATE] === "string") {
    local.expanded = expandNpmScripts([scripts[LOCAL_GATE]], scripts);
    local.invocations = collectInvocations(local.expanded.join("\n"), root);
  }

  const ci = { invocations: new Map(), files: [] };
  const dir = join(root, ".github", "workflows");
  let names = [];
  try {
    names = readdirSync(dir)
      .filter((f) => f.endsWith(".yml") || f.endsWith(".yaml"))
      .sort();
  } catch {
    names = [];
  }
  for (const name of names) {
    const blocks = extractRunBlocks(readFileSync(join(dir, name), "utf8"));
    const expanded = expandNpmScripts(blocks, scripts);
    const invocations = collectInvocations(expanded.join("\n"), root);
    ci.files.push({ name, blocks: blocks.length, invocations });
    for (const [abs, rec] of invocations) {
      const prev = ci.invocations.get(abs);
      ci.invocations.set(abs, {
        selftest: rec.selftest || Boolean(prev?.selftest),
        invocations: rec.invocations + (prev?.invocations ?? 0),
        workflows: new Set([...(prev?.workflows ?? []), name]),
      });
    }
  }
  return { local, ci };
}

/**
 * 校验一条判据③ 豁免，返回「被豁免的侧」数组；不合法返回 null（错误已入 errors）。
 *
 * 可证性检查：
 *   · 缺 reason → 红；
 *   · covered-elsewhere 缺 mustProve / mustProve 文件不存在 → 红；
 *   · one-side 的 sides 不是「恰好一面 wired + 一面 exempt」→ 红；
 *   · one-side 标 `wired` 的那面**事实核对**失败 → 红（理由与事实不符）；
 *   · 标 `exempt` 的那面其实已经接线 → 只告警（方向安全，见文件头）。
 */
function validateSelftestExemption({ rel, entry, fact, root, errors, warnings }) {
  const tag = `自检豁免（${rel}）`;
  const reasons = entry?.reasons ?? {};

  if (!entry || typeof entry !== "object") {
    errors.push(`${tag}格式非法（必须是对象）。`);
    return null;
  }
  if (!entry.reason || String(entry.reason).trim().length === 0) {
    errors.push(`${tag}缺理由 reason —— 豁免必须说明「为什么这一面不需要自检」。`);
  }

  if (entry.kind === "covered-elsewhere") {
    const proofs = toArray(entry.mustProve);
    if (proofs.length === 0) {
      errors.push(`${tag}（covered-elsewhere）必须给 mustProve（判据本体的真实文件路径）。`);
    }
    for (const proof of proofs) {
      if (!existsSync(join(root, String(proof)))) {
        errors.push(`自检豁免的 mustProve 文件不存在：${rel} → ${proof}（理由已过期，请重核或撤除豁免）`);
      }
    }
    for (const side of ["local", "ci"]) {
      if (fact[side].selftest) {
        warnings.push(`${rel} 的 ${sideName(side)} 面其实已经在跑自检了（covered-elsewhere 豁免已多余，可撤除）。`);
      }
    }
    return ["local", "ci"];
  }

  if (entry.kind !== "one-side") {
    errors.push(`${tag}的 kind 非法（只能是 covered-elsewhere / one-side）：${entry.kind}`);
    return null;
  }

  const sides = entry.sides ?? {};
  const values = ["local", "ci"].map((side) => sides[side]);
  const valid = values.every((v) => v === "wired" || v === "exempt");
  if (!valid || values.filter((v) => v === "wired").length !== 1) {
    errors.push(
      `${tag}（one-side）的 sides 必须恰好一面 wired、一面 exempt，收到 ${JSON.stringify(sides)}。`,
    );
    return null;
  }

  let invalid = false;
  const exemptSides = [];
  for (const side of ["local", "ci"]) {
    if (sides[side] === "wired") {
      if (!fact[side].selftest) {
        errors.push(
          `自检豁免的理由与事实不符：${rel} 声明 ${sideName(side)} 面已执行自检，实际没有（该豁免不能成立，先接线或改成 covered-elsewhere）。`,
        );
        invalid = true;
      }
    } else {
      exemptSides.push(side);
      const sideReason = reasons[side];
      if (reasons[side] !== undefined && String(sideReason).trim().length === 0) {
        errors.push(`${tag}（one-side）的 ${sideName(side)} 面理由为空。`);
      }
      if (fact[side].selftest) {
        warnings.push(
          `${rel} 的 ${sideName(side)} 面其实已经在跑自检了（one-side 豁免已过期，请撤除或改成两面都接）。`,
        );
      }
    }
  }
  return invalid ? null : exemptSides;
}

const sideName = (side) => (side === "local" ? "本地（test:guards）" : "CI（workflows）");

/**
 * package.json 里 `//xxx` 是**注释键**（本仓惯例），不是可执行的 script。
 *
 * 它们常常逐字提到守卫文件名（例如 `//test:agent` 解释某条链路），若不排除，
 * 判据② 的候选包装者与「该补哪一行」的建议都会指向一个**永远不可能被 `npm run`
 * 调用**的名字（实测：修法建议变成 `npm run //test:agent`）。方向只是误导、不会
 * 造成假绿，但建议必须能照抄。
 */
const isRealScript = ([name]) => !name.startsWith("//");

/** 找 package.json 里包装了这个守卫的 script 名（按文件名边界，避免 check-x 命中 check-x2）。 */
function findWrappers(scripts, base) {
  const re = new RegExp(escapeRe(base) + "(?![\\w.])");
  return Object.entries(scripts)
    .filter(isRealScript)
    .filter(([, cmd]) => re.test(String(cmd)))
    .map(([name]) => name);
}

/**
 * 判据：返回 { problems, selftestProblems, errors, warnings, counts, facts }。
 *
 * problems = 「守卫存在但没接线」；selftestProblems = 「有自检但自检没被跑」；
 * errors = 结构性问题（扫描面失效、豁免不合法）。
 */
export function checkGuardsWired({
  root,
  allowlist = ALLOWLIST,
  selftestAllowlist = SELFTEST_ALLOWLIST,
} = {}) {
  const problems = [];
  const selftestProblems = [];
  const errors = [];
  const warnings = [];

  const guards = scanGuards(root);
  if (guards.length === 0) {
    errors.push("一个守卫脚本都没扫到 —— 路径或正则失效了。");
    return {
      problems,
      selftestProblems,
      errors,
      warnings,
      counts: { guards: 0, allowlisted: 0, withSelftest: 0, selftestAllowlisted: 0 },
      facts: [],
    };
  }
  if (guards.length < MIN_GUARD_COUNT) {
    errors.push(
      `只扫到 ${guards.length} 个守卫 —— 明显少于历史规模（${MIN_GUARD_COUNT}+），扫描面可能失效。`,
    );
  }

  // 判据①② 的匹配面**只含 run: 段**（见 readWorkflowRunText 头注）。
  const runText = readWorkflowRunText(root);
  let pkg = {};
  try {
    pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  } catch {
    errors.push("package.json 不可读 —— 无法解析 npm script 间接接线。");
  }
  const scripts = pkg.scripts ?? {};

  if (typeof scripts[LOCAL_GATE] !== "string") {
    errors.push(
      `package.json 里没有 ${LOCAL_GATE} 脚本 —— 判据③ 的本地起点失效（自检面会全盲）。`,
    );
  }

  const { local, ci } = collectSelftestSurfaces(root, scripts);

  const seenAllow = new Set();
  const seenSelftestAllow = new Set();
  const facts = [];

  for (const abs of guards) {
    const rel = relOf(root, abs);
    const base = rel.split("/").pop();

    // ── 判据①②：CI 有没有跑到这个脚本 ────────────────────────────────
    let wiringExempt = false;
    if (allowlist[rel]) {
      seenAllow.add(rel);
      wiringExempt = true;
      const entry = allowlist[rel];
      if (!entry.reason || entry.reason.trim().length === 0) {
        errors.push(`豁免缺理由：${rel}`);
      }
      if (entry.kind === "covered-elsewhere") {
        if (!entry.mustProve) {
          errors.push(`豁免（covered-elsewhere）必须给 mustProve：${rel}`);
        } else if (!existsSync(join(root, entry.mustProve))) {
          errors.push(
            `豁免的 mustProve 文件不存在：${rel} → ${entry.mustProve}（理由已过期，请重核或撤除豁免）`,
          );
        }
      } else if (entry.kind !== "report-only") {
        errors.push(`豁免 kind 非法（只能是 report-only / covered-elsewhere）：${rel}`);
      }
    }

    if (!wiringExempt) {
      // ① 直接出现文件名；要求边界不是脚本名字符（避免 check-x 命中 check-x2）。
      const directRe = new RegExp(escapeRe(base) + "(?![\\w.])");
      const directHit = directRe.test(runText);

      // ② 经 npm script 间接接线；`npm run <name>` 后必须是非脚本名字符。
      //    `//xxx` 注释键不算包装者（它不是能 `npm run` 到的 script，见 isRealScript）。
      const invoking = Object.entries(scripts)
        .filter(isRealScript)
        .filter(([, cmd]) => String(cmd).includes(base));
      const wiredViaNpm = invoking.some(([name]) =>
        new RegExp("npm run " + escapeRe(name) + "(?![\\w:-])").test(runText),
      );

      if (!directHit && !wiredViaNpm) {
        problems.push({ rel, invoking: invoking.map(([n]) => n) });
      }
    }

    // ── 判据③：有自检的，自检必须真的被跑（本地 + CI）─────────────────
    const info = detectSelftest(abs);
    if (!info.has) {
      facts.push({ rel, hasSelftest: false });
      continue;
    }

    const localRec = local.invocations.get(abs);
    const ciRec = ci.invocations.get(abs);
    const companionRel = info.companionAbs ? relOf(root, info.companionAbs) : null;
    const fact = {
      rel,
      hasSelftest: true,
      companionRel,
      local: {
        main: Boolean(localRec),
        selftest: Boolean(localRec?.selftest) ||
          (info.companionAbs ? local.invocations.has(info.companionAbs) : false),
      },
      ci: {
        main: Boolean(ciRec),
        selftest: Boolean(ciRec?.selftest) ||
          (info.companionAbs ? ci.invocations.has(info.companionAbs) : false),
        workflows: [...(ciRec?.workflows ?? [])],
      },
    };
    facts.push(fact);

    const exemption = selftestAllowlist[rel];
    if (exemption) {
      seenSelftestAllow.add(rel);
      const exemptSides = validateSelftestExemption({
        rel,
        entry: exemption,
        fact,
        root,
        errors,
        warnings,
      });
      if (exemptSides === null) continue;
      const missing = ["local", "ci"].filter(
        (side) => !exemptSides.includes(side) && !fact[side].selftest,
      );
      if (missing.length > 0) {
        selftestProblems.push({
          rel,
          fact,
          missing,
          wrappers: findWrappers(scripts, base),
          scripts,
        });
      }
      continue;
    }

    const missing = ["local", "ci"].filter((side) => !fact[side].selftest);
    if (missing.length > 0) {
      selftestProblems.push({
        rel,
        fact,
        missing,
        wrappers: findWrappers(scripts, base),
        scripts,
      });
    }
  }

  for (const rel of Object.keys(allowlist)) {
    if (!seenAllow.has(rel)) {
      errors.push(`陈旧豁免（目录里已没有这个守卫）：${rel} —— 豁免必须回收`);
    }
  }

  for (const [rel, entry] of Object.entries(selftestAllowlist)) {
    if (!seenSelftestAllow.has(rel)) {
      const exists = existsSync(join(root, rel));
      errors.push(
        exists
          ? `陈旧自检豁免（该守卫没有自检，豁免无意义）：${rel} —— 豁免必须回收`
          : `陈旧自检豁免（目录里已没有这个守卫）：${rel} —— 豁免必须回收`,
      );
    }
  }

  const withSelftest = facts.filter((f) => f.hasSelftest).length;
  const oneSide = Object.values(selftestAllowlist).filter((e) => e?.kind === "one-side").length;

  return {
    problems,
    selftestProblems,
    errors,
    warnings,
    counts: {
      guards: guards.length,
      allowlisted: seenAllow.size,
      withSelftest,
      selftestAllowlisted: seenSelftestAllow.size,
      oneSide,
    },
    facts,
  };
}

function argValue(argv, flag) {
  const eq = argv.find((a) => a.startsWith(`${flag}=`));
  if (eq) return eq.slice(flag.length + 1);
  const at = argv.indexOf(flag);
  if (at >= 0 && at + 1 < argv.length) return argv[at + 1];
  return null;
}

/** 判据③ 的「该补哪一行」建议。 */
function selftestFix({ rel, fact, wrappers, scripts, side }) {
  const companionRel = fact.companionRel;
  const selftestWrappers = wrappers.filter((name) => {
    const cmd = String(scripts[name] ?? "");
    if (/:selftest$/.test(name)) return true;
    if (/(?:^|\s)--selftest(?:\s|$)/.test(cmd)) return true;
    return companionRel ? cmd.includes(companionRel.split("/").pop()) : false;
  });
  const mainWrappers = wrappers.filter((name) => !selftestWrappers.includes(name));
  const command = companionRel ? `node ${companionRel}` : `node ${rel} --selftest`;

  if (side === "local") {
    if (selftestWrappers.length > 0) {
      return `在 test:guards:repo 里加一行 \`npm run ${selftestWrappers[0]}\`（该 script 已执行自检）。`;
    }
    if (mainWrappers.length > 0) {
      const name = mainWrappers[0];
      const next = companionRel
        ? `${command} && node ${rel}`
        : `node ${rel} --selftest && node ${rel}`;
      return `把 package.json 的 "${name}" 改成 "${next}"（旧调用点只会变强，不会变红）；或在 test:guards:repo 里加 \`${command}\`。`;
    }
    const slug = rel.split("/").pop().replace(/^(?:check|agent)-/, "").replace(/\.mjs$/, "");
    const family = rel.split("/").pop().startsWith("agent-") ? "agent" : "check";
    const name = `${family}:${slug}:selftest`;
    return `在 package.json 加 "${name}": "${command}"，并在 test:guards:repo 里加 \`npm run ${name}\`。`;
  }

  if (selftestWrappers.length > 0) {
    return `在 .github/workflows/ci.yml 的守卫 job 里加一行 \`- run: npm run ${selftestWrappers[0]}\`。`;
  }
  if (mainWrappers.length > 0) {
    return `在 .github/workflows/ci.yml 的守卫 job 里加一行 \`- run: ${command}\`（或把 "${mainWrappers[0]}" 改成自带 --selftest 后接 \`npm run ${mainWrappers[0]}\`）。`;
  }
  return `在 .github/workflows/ci.yml 的守卫 job 里加一行 \`- run: ${command}\`。`;
}

function printSelftestProblems({ selftestProblems, warns }) {
  console.error("");
  console.error(
    `✖ ${selftestProblems.length} 个守卫有自检、但自检没有被真正执行（有自检 ≠ 自检被跑）：`,
  );
  for (const p of selftestProblems) {
    console.error("  · " + p.rel);
    for (const side of p.missing) {
      console.error(`    缺${side === "local" ? "本地面" : " CI 面"}：${sideHint(p, side)}`);
      const where = side === "ci" && p.fact.ci.workflows.length > 0
        ? `（${p.fact.ci.workflows.join("、")}）`
        : "";
      console.error(
        `      现状：${p.fact[side].main ? `${sideName(side)}只跑了主跑，没有带 --selftest${where}` : `${sideName(side)}完全没跑到这个脚本`}`,
      );
      console.error(`      该补的一行：${selftestFix({ ...p, side })}`);
    }
  }
  console.error("");
  console.error("  修法通则：① 主跑与自检合并进同一条 npm script（`node <guard> --selftest && node <guard>`），");
  console.error("            然后本地与 CI 只接那个 script；② 或给自检单独建 `check:<name>:selftest`，");
  console.error("            同时挂进 test:guards:repo 与 ci.yml。");
  console.error(
    "  若某面本来就跑在别处（判据本体是 jest spec / 需要 apps 依赖 / 需要网络），在 SELFTEST_ALLOWLIST 里",
  );
  console.error(
    "  声明 covered-elsewhere（必须给 mustProve 文件）或 one-side（必须给 sides + 逐面理由）；",
  );
  console.error("  声称「另一面已经跑了」会被事实核对 —— 实际没跑就是结构错误。");
  if (warns.length > 0) {
    console.error("");
    console.error("  ⚠ 提示（不判红，方向安全）：");
    for (const w of warns) console.error("    · " + w);
  }
}

const sideHint = (p, side) =>
  side === "local"
    ? `从 ${LOCAL_GATE} 递归展开，没有执行到这条自检`
    : "所有 .github/workflows/*.yml 的 run: 展开后都没有执行到这条自检";

/**
 * `--root` 是 selftest 专用参数：ALLOWLIST / SELFTEST_ALLOWLIST 里写的是**本仓库**
 * 的路径，套到临时树上只会被当成「陈旧豁免」而全线报错，所以显式给 `--root` 时按
 * 空豁免跑。方向是**变严**（豁免少了只可能多报问题，不可能漏报）；扫真实仓库请
 * 不带 `--root`。
 */
/**
 * 判据④ 的扫描面：仓库里**所有**判别型脚本（`check-*.mjs` + `agent-*.mjs`），
 * 覆盖根 `scripts/` 与 `apps/<子目录>/scripts`、`packages/<子目录>/scripts`、
 * `examples/scripts` 直接层、`examples/<子目录>/scripts`。
 *
 * 为什么要把 `agent-*.mjs` 一族也算进来：登记表是按「判别型脚本」记账的，而
 * 判据①②③ 的扫描面从 R162 起**也是** `check-* ∪ agent-*`（此前只认 check-*，
 * agent 族不进分母 ⇒ 「N 个守卫里覆盖了 M 个」会算错账）。
 *
 * R163 把 `examples/<子目录>/scripts` 一并纳入：必须与 `scanGuards` 同口径，否则
 * ①②③ 认了它、④ 的分母里却没有它（examples 下的守卫成为判据盲区）。
 * 这里的「未登记」只打印差额、不判红 —— 扩面后 examples 的守卫会先显示为
 * uncovered，等它补进登记表为止；这不是假绿，登记覆盖面本来就该单独记账。
 *
 * 两个族合起来的口径随仓库增长；登记覆盖之外的差额必须打印出来：
 * 「没登记」不等于「有覆盖」。
 */
function scanGuardUniverse(root) {
  const found = [];
  const walkAll = (dir) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = join(dir, e.name);
      if (e.isDirectory()) {
        // `lib/` 下是**共用库**（不是守卫本体）。`scripts/lib/agent-coverage.mjs`
        // 恰好也叫 agent-*，若不排除，它会被算进「判别型脚本」分母，把
        // 「未登记」的差额算错。
        if (e.name === "node_modules" || e.name === ".venv" || e.name === "lib") continue;
        walkAll(p);
      } else if (
        /^(?:check|agent)-.*\.mjs$/.test(e.name) &&
        !/\.selftest\.mjs$/.test(e.name)
      ) {
        found.push(p);
      }
    }
  };
  walkAll(join(root, "scripts"));
  // 与 scanGuards 同口径：examples/scripts/ 直接层 + examples/<子目录>/scripts。
  walkAll(join(root, "examples", "scripts"));
  for (const group of ["apps", "packages", "examples"]) {
    let children = [];
    try {
      children = readdirSync(join(root, group), { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .map((e) => e.name);
    } catch {
      continue;
    }
    for (const child of children) walkAll(join(root, group, child, "scripts"));
  }
  return found.map((abs) => abs.slice(root.length + 1).split("\\").join("/"));
}

/**
 * 判据④：覆盖计数（登记表驱动）。
 *
 * ## 判据本体（人能自己核对的那句话）
 *
 *   「登记表里的每个守卫，跑起来必须打印一行 `COVERAGE_CASES: N`；
 *     N 必须等于本仓**静态计数器**从它源码里数出来的断言调用点数（交叉核对，
 *     防「把计数写死成一个大数」）；N 必须 ≥ 登记表的下界 floor；N 必须 > 0。」
 *
 * 三条红线，任何一条不满足就是红：
 *   ① **解析不出来** ⇒ 结构红（不是绿）。守卫没打计数行 / 格式坏了 / 出现
 *      互相冲突的两个计数 ⇒ 「判据本身失效了」，按仓库惯例判结构红。
 *      ——「读不出数字」绝不能当成「没问题」，那是把「查不出」当「没有病」。
 *   ② **计数对不上源码** ⇒ 结构红。守卫打印的 N 与静态计数 M 不一致 ⇒
 *      有人在**撒谎**（要么计数写死，要么计数器被改）。两者不一致时无法判断
 *      哪个是真的 ⇒ 结构红，不猜。
 *   ③ **N < floor** ⇒ 红（点名这个脚本）。这是「用例被删光/删大半」的直接信号。
 *
 * ## 为什么不要求守卫退出码为 0
 *
 * CI 里跑本脚本的那个 job **没有装 admin-api 的依赖**（`npm ci` 不在那个 job
 * 里），agent 守卫会在 `require("reflect-metadata")` 处崩掉 —— 但崩之前它已经
 * 把计数行同步写出来了。所以：
 *   · **计数行是判据的主体**（它只依赖源码，不依赖依赖装没装）；
 *   · 退出码非 0 且计数行合法 ⇒ 只打 `⚠` 提示（那是「守卫自己失败了」，
 *     由 agent 守卫自己的 job 负责），**不**当成覆盖问题判红。
 *   · 反过来：退出码非 0 **且**没有计数行 ⇒ 走红线①（结构红），因为这时
 *     「零用例」与「崩了」无法区分 —— 不能默认往乐观方向猜。
 *
 * ## 为什么用静态计数而不是运行期执行次数
 *
 * 运行期次数依赖依赖装没装、会被循环放大（同一个调用点执行 N 次），
 * 还会把「守卫崩了」与「守卫没用例」混成同一件事。静态调用点数是**源码的事实**：
 * 用例被删掉或注释掉，它一定掉。见 `scripts/lib/agent-coverage.mjs` 的文件头。
 *
 * @param {string} root 仓库根
 * @returns {{ok: boolean, out: string[], notes: string[], counts: {registered: number, universe: number, uncovered: number}}}
 */
export function checkCoverageCounts(root) {
  const problems = [];
  const notes = [];

  // 登记表读不出来 ⇒ 结构红（判据④ 没法执行 = 没法判；「没法判」≠「没问题」）
  const loaded = loadCoverageRegistry(root);
  if (!loaded.ok) {
    problems.push(
      `覆盖登记表不可用：${loaded.reason}——`,
      "  判据④ 无法执行 ⇒ 结构红（不是绿）。修法：恢复 scripts/coverage-registry.json。",
    );
    return {
      ok: false,
      out: problems,
      notes,
      counts: { registered: 0, universe: 0, uncovered: 0 },
    };
  }
  const registry = loaded.registry;

  // 扫描面下界：登记表不能是空的（空表 ⇒ 判据④ 变成永远绿的死条文）
  const entries = Object.entries(registry ?? {});
  if (entries.length < MIN_COVERAGE_REGISTRY_SIZE) {
    problems.push(
      `覆盖登记表是空的（登记 ${entries.length} 条，下界 ${MIN_COVERAGE_REGISTRY_SIZE}）——`,
      "  判据④ 会变成永远绿的死条文。登记至少一个守卫（宁少勿空）。",
    );
    return {
      ok: false,
      out: problems,
      notes,
      counts: { registered: entries.length, universe: 0, uncovered: 0 },
    };
  }

  // 扫描面：仓库里所有判别型脚本（check-* + agent-*）。用来报「还有多少没登记」。
  const universe = scanGuardUniverse(root);
  const registeredSet = new Set(entries.map(([rel]) => rel));
  const uncovered = universe.filter((rel) => !registeredSet.has(rel));

  // 登记超出本轮范围（族外）⇒ 只提示不判红（「扩大覆盖面」是好事，不该被拦）
  const scopePrefixes = Array.isArray(loaded.scopePrefix)
    ? loaded.scopePrefix
    : [loaded.scopePrefix];
  for (const [rel] of entries) {
    const base = rel.split("/").pop() ?? rel;
    if (!scopePrefixes.some((p) => base.startsWith(p))) {
      notes.push(
        `⚠ 登记表条目「${rel}」不在本轮覆盖范围（前缀 ${scopePrefixes.join(" / ")}）——`,
        "  扩大覆盖面是好事，这里只提示，避免「悄悄把范围改了」没人看见。",
      );
    }
  }

  for (const [rel, spec] of entries) {
    const abs = join(root, rel);
    const helper = spec?.helper;
    const floor = spec?.floor;
    const args = Array.isArray(spec?.args) ? spec.args : [];
    // R168：「数据驱动用例表」的一等形态。`helper` 是**断言助手名**，而这类守卫的用例在**表**里
    // ⇒ 断言助手的调用点数是「断言语句数」、删表纹丝不动 ⇒ 假保护（→ 314）。
    // ⇒ 这类条目改登记 `derivation: { kind: "table-length", tables: { "<表名>": <条数> } }`：
    // 哨兵**自己**去源码里数那张表（`countTableEntries`）并与守卫打印的数字**独立**对照
    // ⇒ **交叉核对依然成立**（防「把计数写死」与「换一张表」两件事）。
    const derivation = spec?.derivation;
    const isTableDerivation =
      derivation && typeof derivation === "object" && derivation.kind === "table-length";
    if (!isTableDerivation && (typeof helper !== "string" || !helper)) {
      problems.push(`登记表条目「${rel}」缺 helper（断言函数名）——登记腐烂了。`);
      continue;
    }
    if (isTableDerivation) {
      const tables = derivation.tables;
      if (!tables || typeof tables !== "object" || Object.keys(tables).length === 0) {
        problems.push(
          `登记表条目「${rel}」的 derivation.kind=table-length 但没给 tables（表名 → 条数）——登记腐烂了。`,
        );
        continue;
      }
    }
    if (!Number.isInteger(floor) || floor < 1) {
      problems.push(
        `登记表条目「${rel}」的 floor 非法：${JSON.stringify(floor)}（必须 ≥1 的整数）。`,
      );
      continue;
    }

    // 登记指向的文件不存在 ⇒ 结构红（守卫没了，登记没回收）
    if (!existsSync(abs)) {
      problems.push(
        `登记表指向的文件不存在：${rel}——`,
        "  守卫被改名/删除了但登记没回收。按「豁免必须可证」判结构红：腐烂的登记",
        "  = 这一族守卫从此没人管。修法：更新登记，或删掉这条并把它列进未覆盖清单。",
      );
      continue;
    }

    // ① 跑起来，拿到计数行
    const result = runGuard(abs, { args, cwd: root, timeoutMs: 120_000 });
    const output = `${result.stdout}${result.stderr}`;
    const parsed = parseCoverageCount(output);

    if (!parsed.ok) {
      problems.push(
        `✖ ${rel}：${parsed.reason}——`,
        "  判据④ 无法判定这个守卫还有没有用例 ⇒ 结构红（不是绿）。",
        "  修法：守卫在跑起来时必须打印一行 `COVERAGE_CASES: N`（N = 源码里的断言调用点数）。",
        result.code === null
          ? `  （子进程没正常退出：${result.timedOut ? "超时" : `信号 ${result.signal}`}）`
          : "",
      );
      continue;
    }

    // ② 交叉核对：打印的计数必须等于**哨兵独立算出来的**（防「把计数写死」）
    //
    // R168：两条口径，**交叉核对都保留**：
    //   · 普通形态：`helper` = 断言助手名 ⇒ `countAssertionCallSites`（调用点数）；
    //   · 表形态（`derivation.kind === "table-length"`）：哨兵**自己**去源码里定位那张表
    //     并数它的**顶层条目**（`countTableEntries`），再与守卫打印的数字对照。
    //     ⚠️ 表形态还要求守卫打印 **`COVERAGE_TABLE:` 行**（表名 + 各表长度）——
    //     否则「守卫随便打一个 N」就绕过了核对（哨兵必须知道 N 来自**哪张表**）。
    const srcText = readFileSync(abs, "utf8");
    if (isTableDerivation) {
      const tableLine = /\bCOVERAGE_TABLE:\s*(.+)/.exec(output);
      if (!tableLine) {
        problems.push(
          `✖ ${rel}：登记为 table-length 形态，但守卫输出里**没有 COVERAGE_TABLE 行**——`,
          "  哨兵必须知道这个数字来自**哪张表**，否则「随便打一个 N」就能绕过核对。",
          "  修法：用 printTableCoverageBanner({ 表名: 条数, … }) 打印（它会同时打 COVERAGE_CASES 与 COVERAGE_TABLE）。",
        );
        continue;
      }
      const printed = new Map(
        tableLine[1]
          .split(",")
          .map((part) => part.trim().split("="))
          .filter((kv) => kv.length === 2)
          .map(([k, v]) => [k, Number(v)]),
      );
      // 哨兵独立数表：登记里声明了哪些表，就必须逐张在源码里数出来，且与登记的长度一致。
      let derived = 0;
      let mismatch = null;
      for (const [tableName, declaredLen] of Object.entries(derivation.tables)) {
        let actual;
        try {
          actual = countTableEntries(srcText, tableName);
        } catch (e) {
          mismatch = `哨兵在源码里找不到用例表「${tableName}」（${e.message}）`;
          break;
        }
        if (actual !== Number(declaredLen)) {
          mismatch = `表「${tableName}」哨兵数出 ${actual} 个条目，登记写的是 ${declaredLen}`;
          break;
        }
        const printedLen = printed.get(tableName);
        if (printedLen === undefined) {
          mismatch = `守卫的 COVERAGE_TABLE 行里**没有**表「${tableName}」`;
          break;
        }
        if (printedLen !== actual) {
          mismatch = `守卫打印表「${tableName}」长度 ${printedLen}，哨兵数出 ${actual}`;
          break;
        }
        derived += actual;
      }
      if (mismatch) {
        problems.push(
          `✖ ${rel}：表形态的交叉核对失败——${mismatch}。`,
          "  两者不一致时无法判断哪个是真的 ⇒ 结构红。",
          "  常见原因：把计数写死成了一个常量（= 作弊）、改了表名、或换了另一张表。",
          "  修法：计数与表名必须由 `printTableCoverageBanner` 从**当前那张表**现算。",
        );
        continue;
      }
      if (parsed.count !== derived) {
        problems.push(
          `✖ ${rel}：计数对不上——守卫打印 ${parsed.count}，哨兵独立数出的各表条目之和是 ${derived}。`,
          "  常见原因：把计数写死成了一个常量（= 作弊），或某张表的长度被改了。",
        );
        continue;
      }
    } else {
      const derived = countAssertionCallSites(srcText, helper);
      if (parsed.count !== derived) {
        problems.push(
          `✖ ${rel}：计数对不上——守卫打印 ${parsed.count}，源码里实际数出 ${derived}（helper=${helper}）。`,
          "  两者不一致时无法判断哪个是真的 ⇒ 结构红。",
          "  常见原因：把计数写死成了一个常量（= 作弊），或改了断言函数名/调用形态。",
          "  修法：计数必须由 `printCoverageBanner(import.meta.url, \"<helper>\")` 从源码现算。",
        );
        continue;
      }
    }

    // ③ 下界 + 非零
    if (parsed.count === 0) {
      problems.push(
        `✖ ${rel}：用例计数为 0——这个守卫一条用例都没有了（空壳守卫 = 假绿）。`,
        "  修法：把用例补回去；若它确实该退休，从登记表里删掉并列进未覆盖清单。",
      );
      continue;
    }
    if (parsed.count < floor) {
      problems.push(
        `✖ ${rel}：用例计数 ${parsed.count} < 下界 ${floor}——`,
        "  用例被删了一大半（或整族被掏空）。修法：补回用例，或下调 floor 并写明理由。",
      );
      continue;
    }

    // 计数没问题，但守卫自己退非 0 ⇒ 只提示不判红（理由见文件头注释）
    if (result.code !== 0) {
      notes.push(
        `⚠ ${rel}：计数 ${parsed.count}（≥ floor ${floor}）正常，但守卫自己退出码 ${result.code}——`,
        "  这是「守卫自己失败了」（例如缺 admin-api 依赖），不是覆盖问题，由该守卫自己的 job 负责。",
      );
    }
  }

  return {
    ok: problems.length === 0,
    out: problems,
    notes,
    counts: { registered: entries.length, universe: universe.length, uncovered: uncovered.length },
  };
}

function runCli(root, { allowlist = ALLOWLIST, selftestAllowlist = SELFTEST_ALLOWLIST } = {}) {
  const { problems, selftestProblems, errors, warnings, counts } = checkGuardsWired({
    root,
    allowlist,
    selftestAllowlist,
  });

  // 判据④：覆盖计数（登记表驱动）。**独立于判据①②③**：①②③ 说「守卫被跑到
  // 没有」，④ 说「它被跑到了，还剩下用例吗」。放在一起判红，好让「没被跑到」
  // 与「被跑到了但空了」在报告里能分开看见。
  const coverage = checkCoverageCounts(root);

  if (errors.length > 0) {
    console.error("");
    console.error("✖ 守卫接线自检结构错误：");
    for (const e of errors) console.error("  · " + e);
    process.exit(1);
  }

  if (problems.length > 0) {
    console.error("");
    console.error(`✖ ${problems.length} 个守卫**没有被任何 CI workflow 执行**：`);
    for (const p of problems) {
      console.error("  · " + p.rel);
      if (p.invoking.length > 0) {
        console.error(
          "    （package.json 里有 " +
            p.invoking.join(", ") +
            "，但 workflow 没调用它）",
        );
      } else {
        console.error("    （package.json 里也没有脚本包装它）");
      }
    }
    console.error("");
    console.error(
      "  修法：把它接进 .github/workflows/ci.yml（直接 node scripts/… 或 npm run check:…）。",
    );
    console.error(
      "  若它本就只报告、不该产生红绿判定，加进本脚本的 ALLOWLIST 并写明理由。",
    );
  }

  if (selftestProblems.length > 0) {
    printSelftestProblems({ selftestProblems, warns: warnings });
  }

  if (coverage.out.length > 0) {
    console.error("");
    console.error("✖ 覆盖计数自检失败（判据④：被登记的守卫必须报出可解析的用例计数，0 即红）：");
    for (const p of coverage.out) console.error("  · " + p);
    console.error("");
    console.error(
      "  修法：守卫跑起来时必须打印一行 `COVERAGE_CASES: N`（N = 源码里的断言调用点数），",
    );
    console.error(
      "  且 N ≥ 登记表里的 floor。计数对不上源码 ⇒ 有人在写死数字（作弊），必须改回现算。",
    );
  }

  if (coverage.notes.length > 0) {
    console.error("");
    console.error("⚠ 覆盖计数提示：");
    for (const n of coverage.notes) console.error("  · " + n);
  }

  if (problems.length > 0 || selftestProblems.length > 0 || coverage.out.length > 0) {
    process.exit(1);
  }

  console.log(
    `✔ 守卫接线自检通过：${counts.guards - counts.allowlisted} 个守卫（check-* ∪ agent-*）全部被 CI 执行` +
      `（另有 ${counts.allowlisted} 个显式豁免）。`,
  );
  console.log(
    `✔ 自检面：${counts.withSelftest} 个守卫有自检，其中 ${counts.withSelftest - counts.selftestAllowlisted} 个在本地 ${LOCAL_GATE} 与 CI 都真的执行了自检` +
      `（另有 ${counts.selftestAllowlisted} 个自检豁免，${counts.oneSide} 个只接一面）。`,
  );
  console.log(
    `✔ 覆盖计数：${coverage.counts.registered} 个已登记守卫都报出了可解析的用例计数且 ≥ 下界` +
      `（扫描面 ${coverage.counts.universe} 个判别型脚本 = check-* ∪ agent-*，` +
      `另有 ${coverage.counts.uncovered} 个**未登记** ⇒ 尚无覆盖计数保护）。`,
  );
  if (warnings.length > 0) {
    // 只告警不判红：这些豁免已经多余，但不是假绿（方向安全，见文件头）。
    console.log("");
    console.log("⚠ 豁免提示（已过期但方向安全，建议回收）：");
    for (const w of warnings) console.log("  · " + w);
  }
}

// ── 自检（T4：真子进程 + 退出码 + 报错文本）────────────────────────────────
const SELF = fileURLToPath(import.meta.url);

/** 一份最小 CI workflow：只要求「有 steps:」，判据本身是纯文本匹配。 */
const workflowYaml = (stepLines) =>
  ["name: fixture", "on: push", "jobs:", "  check:", "    runs-on: ubuntu-latest", "    steps:", ...stepLines].join("\n") + "\n";

const SELF_GUARD_BODY =
  'if (process.argv.includes("--selftest")) { console.log("selftest ok"); process.exit(0); }\n' +
  'console.log("main ok");\n';

/**
 * fixture 用的 agent 守卫（判据④ 的被测对象；R162 起也进判据①②③ 的扫描面）。
 *
 * 它必须**自洽**：打印的计数 = 源码里数出来的断言调用点数（= 3），否则判据④
 * 的交叉核对会判红 —— fixture 自己就成了「作弊示例」。
 *
 * 刻意**不带** `--selftest`：「该绿的树」里它只贡献一个无自检的已接线守卫，
 * 于是判据③ 的「N 个守卫有自检」不会被它悄悄改数（专门验 agent 自检的用例
 * 自己换 body，见 runSelftest 的 ㉙–㉛）。
 *
 * 刻意用**写死的字面量**而不是现算：fixture 树里没有 `scripts/lib/agent-coverage.mjs`
 * 可 import，而哨兵要能在任意临时树上跑（不能依赖本仓的库）。
 */
const FIXTURE_AGENT_GUARD_BODY = [
  "// fixture agent guard（判据④ 的被测对象）",
  "let failures = 0;",
  "function check(name, cond) { if (!cond) { failures++; console.error(name); } }",
  'check("a", true);',
  'check("b", true);',
  'check("c", true);',
  'console.log("COVERAGE_CASES: 3");',
  "process.exit(failures ? 1 : 0);",
  "",
].join("\n");

/** fixture 树里那个 agent 守卫的路径（登记表的 key）。 */
const FIXTURE_AGENT_REL = "scripts/agent-fixture-check.mjs";

/**
 * 造一棵 fixture 仓库树。
 *
 * 每棵树都放 22 个 `check-*` 守卫 + 1 个 `agent-*` fixture 守卫（`FIXTURE_AGENT_REL`）。
 * 判据里有 `MIN_GUARD_COUNT = 20` 的扫描面下界，小于它就是结构性错误；这样
 * 「下界」本身在**每条**用例里都被顺带钉住，而不是只在专门的下界用例里。
 *
 * `selftests` 里的守卫带 `--selftest` 实现；`companions` 里的守卫有伴生
 * `<stem>.selftest.mjs`（不带 --selftest 字面量，专测「伴生自检」这条识别路径）。
 * 默认 `test:guards` 存在但什么都不跑（判据③ 的本地起点必须存在，否则是结构错误）。
 *
 * ## R162：agent fixture 守卫默认**接线**
 *
 * 扫描面扩到 `agent-*` 后，这棵树里那个 agent 守卫（原来只服务判据④）也会被
 * 判据①②③ 看见。它若默认不接线，所有「该绿」的用例都会因为多出一个未接线守卫
 * 而红 —— 那不是判据变严，是 fixture 自己没跟上扫描面。所以默认在 CI 里补一行
 * 直接调用（`agentWired: false` 可关掉：专门用来验「agent 族未接线也报红」）。
 *
 * ## 判据④ 的登记表也要造
 *
 * fixture 树里**没有** `scripts/coverage-registry.json`，判据④ 会因「登记表读不到」
 * 判结构红 ⇒ 所有「该绿」的用例都会红。所以每棵树都带一张**自己的**登记表
 * （`coverage` 参数），内容由用例自己指定 —— 这正是把登记表做成**数据文件**的
 * 好处：判据④ 在临时树上跑的是那张表，不是本仓的表。
 */
function guardTree({
  guards,
  stepLines,
  scripts = {},
  selftests = [],
  companions = [],
  coverage = {},
  agentWired = true,
}) {
  const files = {
    "package.json": {
      name: "fixture",
      private: true,
      scripts: {
        "test:guards": "npm run test:guards:repo",
        "test:guards:repo": "echo no-selftest-here",
        ...scripts,
      },
    },
    ".github/workflows/ci.yml": workflowYaml(
      agentWired ? [...stepLines, `      - run: node ${FIXTURE_AGENT_REL}`] : stepLines,
    ),
    // 判据④ 的登记表（数据文件）。默认登记那个 fixture agent 守卫（计数 3 ≥ floor 1）
    // ⇒ 判据④ 在「该绿」的树上是绿的。
    "scripts/coverage-registry.json": {
      scopePrefix: "agent-",
      covered: Object.keys(coverage).length
        ? coverage
        : { [FIXTURE_AGENT_REL]: { helper: "check", floor: 1, args: [] } },
    },
    [FIXTURE_AGENT_REL]: FIXTURE_AGENT_GUARD_BODY,
  };
  for (const g of guards) {
    files[`scripts/${g}`] = selftests.includes(g)
      ? SELF_GUARD_BODY
      : "// fixture guard（本守卫只看文件名，不看内容）\n";
    if (companions.includes(g)) {
      files[`scripts/${g.replace(/\.mjs$/, ".selftest.mjs")}`] =
        'console.log("companion selftest ok");\n';
    }
  }
  return files;
}

const names = (n) => Array.from({ length: n }, (_, i) => `check-fake${String(i).padStart(2, "0")}.mjs`);
const direct = (guards) => guards.map((g) => `      - run: node scripts/${g}`);

/**
 * 自检：41 条用例（子进程断言退出码 + 关键文本 + <1s；其余为 API 级断言）。
 *
 * 为什么要子进程：本脚本的事故形态恰好都发生在 **CLI 层**（`process.exit`
 * 是否真的执行、报错文本是否还在），抽函数在内存里断言的 selftest 对它们完全盲。
 * 旧版 selftest 正是「函数级 + 手搓 ok 布尔」，删掉 runCli 里的 exit(1) 它照样全绿。
 *
 * 判据③ 的 6 条（⑥–⑪）各钉一件事：缺本地面 / 缺 CI 面 / 两面都接（经 npm 间接）/
 * 注释掉的 step 不算接 / 伴生 selftest 只接一面 / 只接主跑（没带 --selftest）。
 *
 * 9 条 API 级用例（⑫–⑳）走子进程做不到：CLI 没有 `--allowlist` 参数，给 fixture
 * 加一个可写 allowlist 的开关等于给判据开后门，所以这些直接调用导出函数
 * `checkGuardsWired({ root, allowlist, selftestAllowlist })`（runCli 调的就是它）。
 */
function runSelftest() {
  const cases = [];
  const subprocess = (name, files, expect) => {
    cases.push({
      name,
      fn: () => {
        const repo = makeFixtureRepo(files, { prefix: "guards-wired-selftest-" });
        try {
          expectExit(runGuard(SELF, { args: ["--root", repo.dir] }), {
            ...expect,
            withinMs: 1000,
            label: name,
          });
        } finally {
          repo.cleanup();
        }
      },
    });
  };
  const api = (name, fn) => cases.push({ name, fn });

  // ① 正常树：21 条直接接线 + 1 条经 npm script 间接接线 → 绿
  {
    const guards = names(22);
    subprocess(
      "① 正常树（直接 + npm 间接都算接线；守卫无自检）→ 绿",
      guardTree({
        guards,
        stepLines: [...direct(guards.slice(0, 21)), "      - run: npm run check:last"],
        scripts: { "check:last": `node scripts/${guards[21]}` },
      }),
      {
        code: 0,
        contains: [
          "守卫接线自检通过",
          // R162：扫描面 = 22 个 check-* + 1 个 agent-* fixture 守卫。
          "23 个守卫（check-* ∪ agent-*）全部被 CI 执行",
          "0 个显式豁免",
          "0 个守卫有自检",
        ],
        absent: ["没有被任何 CI workflow 执行", "结构错误", "自检没有被真正执行"],
      },
    );
  }

  // ② 注释掉的 CI 步骤不算接线（第 4 轮审计实证的误绿形态）
  {
    const guards = names(22);
    subprocess(
      "② 注释掉的 CI 步骤不算接线 → 红",
      guardTree({
        guards,
        stepLines: [...direct(guards.slice(0, 21)), `#      - run: node scripts/${guards[21]}`],
      }),
      {
        code: 1,
        contains: [guards[21], "没有被任何 CI workflow 执行", "package.json 里也没有脚本包装它"],
        absent: ["守卫接线自检通过"],
      },
    );
  }

  // ③ `npm run check:all` 不得把名为 `check` 的脚本判成已接线（前缀误配）
  {
    const guards = names(22);
    subprocess(
      "③ npm run 名字边界：check:all 不得命中 check → 红",
      guardTree({
        guards,
        stepLines: [...direct(guards.slice(0, 21)), "      - run: npm run check:all"],
        scripts: { check: `node scripts/${guards[21]}`, "check:all": "echo all" },
      }),
      {
        code: 1,
        contains: [guards[21], "package.json 里有 check，但 workflow 没调用它"],
        absent: ["守卫接线自检通过"],
      },
    );
  }

  // ④ 脚本完全没被调用（workflow 不提、package.json 也不包装）
  {
    const guards = names(22);
    subprocess(
      "④ 守卫完全没被调用（没接线、也没脚本包装）→ 红",
      guardTree({ guards, stepLines: direct(guards.slice(0, 21)) }),
      {
        code: 1,
        contains: [guards[21], "package.json 里也没有脚本包装它", "修法：把它接进"],
        absent: ["守卫接线自检通过"],
      },
    );
  }

  // ⑤ 扫描面下界：守卫少到不可能是真的（正则/路径失效）
  {
    const guards = names(3);
    subprocess(
      "⑤ 扫描面失效（只扫到 4 个守卫：3 check-* + 1 agent-*）→ 结构错误红",
      guardTree({ guards, stepLines: direct(guards) }),
      {
        code: 1,
        contains: ["守卫接线自检结构错误", "明显少于历史规模", "只扫到 4 个守卫"],
        absent: ["守卫接线自检通过"],
      },
    );
  }

  // ── 判据③ 的六条（⑥–⑪）────────────────────────────────────────────
  const guardWithSelf = names(22);
  const selfGuard = guardWithSelf[21];

  // ⑥ 有自检、CI 跑了自检，但本地 test:guards 没跑 → 红（只点名本地面）
  subprocess(
    "⑥ 自检未接本地（test:guards 展开不到）→ 红，只点名本地面",
    guardTree({
      guards: guardWithSelf,
      selftests: [selfGuard],
      stepLines: [...direct(guardWithSelf.slice(0, 21)), `      - run: node scripts/${selfGuard} --selftest`],
    }),
    {
      code: 1,
      contains: [
        selfGuard,
        "自检没有被真正执行",
        "缺本地面",
        "test:guards",
        "该补的一行",
        "完全没跑到这个脚本",
      ],
      absent: ["缺 CI 面", "没有被任何 CI workflow 执行", "守卫接线自检通过"],
    },
  );

  // ⑦ 有自检、本地跑了，但 CI 只跑主跑 → 红（只点名 CI 面）
  subprocess(
    "⑦ 自检未接 CI（CI 只跑主跑、没带 --selftest）→ 红，只点名 CI 面",
    guardTree({
      guards: guardWithSelf,
      selftests: [selfGuard],
      stepLines: [...direct(guardWithSelf.slice(0, 21)), `      - run: node scripts/${selfGuard}`],
      scripts: { "test:guards:repo": `node scripts/${selfGuard} --selftest` },
    }),
    {
      code: 1,
      contains: [selfGuard, "缺 CI 面", "只跑了主跑", "该补的一行"],
      absent: ["缺本地面", "没有被任何 CI workflow 执行", "守卫接线自检通过"],
    },
  );

  // ⑧ 两面都接（且都经 npm script 间接接）→ 绿
  subprocess(
    "⑧ 自检两面都接（经 npm script 间接）→ 绿",
    guardTree({
      guards: guardWithSelf,
      selftests: [selfGuard],
      stepLines: [...direct(guardWithSelf.slice(0, 21)), "      - run: npm run check:self"],
      scripts: {
        "check:self": `node scripts/${selfGuard} --selftest && node scripts/${selfGuard}`,
        "test:guards:repo": "npm run check:self",
      },
    }),
    {
      code: 0,
      contains: [
        "守卫接线自检通过",
        "1 个在本地 test:guards 与 CI 都真的执行了自检",
        "0 个自检豁免",
      ],
      absent: ["自检没有被真正执行", "缺本地面", "缺 CI 面"],
    },
  );

  // ⑨ 注释掉的 CI step 不算接（判据③ 沿用同一套剥注释逻辑）
  subprocess(
    "⑨ CI 里的自检 step 被注释掉 → 红（注释不算接）",
    guardTree({
      guards: guardWithSelf,
      selftests: [selfGuard],
      stepLines: [
        ...direct(guardWithSelf.slice(0, 21)),
        `      - run: node scripts/${selfGuard}`,
        "      - run: |",
        "          npm ci",
        `          # node scripts/${selfGuard} --selftest`,
      ],
      scripts: { "test:guards:repo": `node scripts/${selfGuard} --selftest` },
    }),
    {
      code: 1,
      contains: [selfGuard, "缺 CI 面"],
      absent: ["守卫接线自检通过"],
    },
  );

  // ⑩ 伴生 <stem>.selftest.mjs 只接本地 → 红（CI 面缺失；证明伴生识别路径）
  subprocess(
    "⑩ 伴生 selftest 只接本地、CI 没跑 → 红（伴生识别）",
    guardTree({
      guards: guardWithSelf,
      companions: [selfGuard],
      stepLines: [...direct(guardWithSelf.slice(0, 21)), `      - run: node scripts/${selfGuard}`],
      scripts: {
        "test:guards:repo": `node scripts/${selfGuard.replace(/\.mjs$/, ".selftest.mjs")}`,
      },
    }),
    {
      code: 1,
      contains: [selfGuard, "缺 CI 面", ".selftest.mjs"],
      absent: ["守卫接线自检通过"],
    },
  );

  // ⑪ 两面都只跑主跑（没有 --selftest）→ 红，两面都点名
  subprocess(
    "⑪ 两面都只跑主跑（没带 --selftest）→ 红，两面都点名",
    guardTree({
      guards: guardWithSelf,
      selftests: [selfGuard],
      stepLines: direct(guardWithSelf),
    }),
    {
      code: 1,
      contains: [selfGuard, "缺本地面", "缺 CI 面"],
      absent: ["守卫接线自检通过"],
    },
  );

  // ── 豁免校验（API 级：CLI 无法注入 allowlist，加开关等于开后门）─────────
  const withFixture = (fn) => {
    const guards = names(22);
    const repo = makeFixtureRepo(
      guardTree({
        guards,
        selftests: [guards[21]],
        stepLines: [...direct(guards.slice(0, 21)), `      - run: node scripts/${guards[21]} --selftest`],
      }),
      { prefix: "guards-wired-selftest-" },
    );
    try {
      fn(repo, guards);
    } finally {
      repo.cleanup();
    }
  };

  api("⑫ 判据①②豁免（covered-elsewhere）的 mustProve 文件不存在 → 结构错误", () => {
    withFixture((repo, guards) => {
      const r = checkGuardsWired({
        root: repo.dir,
        selftestAllowlist: {},
        allowlist: {
          [`scripts/${guards[0]}`]: {
            kind: "covered-elsewhere",
            reason: "fixture 理由（必须可证）",
            mustProve: "does/not/exist.spec.ts",
          },
        },
      });
      const errs = r.errors.join("\n");
      if (!errs.includes("mustProve 文件不存在")) {
        throw new Error(`预期 mustProve 结构错误，实际 errors=${JSON.stringify(r.errors)}`);
      }
      if (r.counts.allowlisted !== 1) {
        throw new Error(`豁免应被计入 counts.allowlisted=1，实际 ${r.counts.allowlisted}`);
      }
    });
  });

  api("⑬ 陈旧豁免（目录里已没有这个守卫）→ 结构错误", () => {
    withFixture((repo) => {
      const r = checkGuardsWired({
        root: repo.dir,
        selftestAllowlist: {},
        allowlist: { "scripts/check-already-deleted.mjs": { kind: "report-only", reason: "fixture" } },
      });
      if (!r.errors.some((e) => e.includes("陈旧豁免"))) {
        throw new Error(`预期陈旧豁免错误，实际 errors=${JSON.stringify(r.errors)}`);
      }
    });
  });

  api("⑭ 自检豁免（one-side）缺理由 → 结构错误", () => {
    withFixture((repo, guards) => {
      const r = checkGuardsWired({
        root: repo.dir,
        allowlist: {},
        selftestAllowlist: {
          [`scripts/${guards[21]}`]: {
            kind: "one-side",
            reason: "   ",
            sides: { local: "wired", ci: "exempt" },
          },
        },
      });
      if (!r.errors.some((e) => e.includes("缺理由"))) {
        throw new Error(`预期「自检豁免缺理由」，实际 errors=${JSON.stringify(r.errors)}`);
      }
    });
  });

  api("⑮ 自检豁免声明「另一面已跑」但事实没有 → 结构错误（理由与事实不符）", () => {
    // 该 fixture 的守卫只接了 CI 自检，本地没跑；豁免却声明 local=wired。
    withFixture((repo, guards) => {
      const r = checkGuardsWired({
        root: repo.dir,
        allowlist: {},
        selftestAllowlist: {
          [`scripts/${guards[21]}`]: {
            kind: "one-side",
            reason: "声称本地已跑（假的）",
            sides: { local: "wired", ci: "exempt" },
          },
        },
      });
      if (!r.errors.some((e) => e.includes("理由与事实不符"))) {
        throw new Error(`预期「理由与事实不符」，实际 errors=${JSON.stringify(r.errors)}`);
      }
    });
  });

  api("⑯ 自检豁免指向没有自检的守卫 / 已删除的守卫 → 结构错误（豁免必须回收）", () => {
    withFixture((repo, guards) => {
      const r = checkGuardsWired({
        root: repo.dir,
        allowlist: {},
        selftestAllowlist: {
          [`scripts/${guards[0]}`]: { kind: "covered-elsewhere", reason: "该守卫根本没有自检", mustProve: "package.json" },
          "scripts/check-gone.mjs": { kind: "covered-elsewhere", reason: "已删除", mustProve: "package.json" },
        },
      });
      const errs = r.errors.join("\n");
      if (!errs.includes("没有自检")) {
        throw new Error(`预期「该守卫没有自检」，实际 errors=${JSON.stringify(r.errors)}`);
      }
      if (!errs.includes("陈旧自检豁免")) {
        throw new Error(`预期「陈旧自检豁免」，实际 errors=${JSON.stringify(r.errors)}`);
      }
    });
  });

  api("⑰ 解析器：`>` 折叠块 / 引号内 $GITHUB_WORKSPACE / `\\` 续行 三种写法都识别得出自检", () => {
    const yaml = [
      "jobs:",
      "  check:",
      "    steps:",
      "      - run: >-",
      "          node scripts/check-deep.mjs \\",
      "            --selftest",
      '      - run: node "$GITHUB_WORKSPACE/scripts/check-quoted.mjs" --selftest',
      "      - run: |",
      "          # node scripts/check-commented.mjs --selftest",
      '          node "scripts/check-block.mjs" --selftest',
      "",
    ].join("\n");
    const blocks = extractRunBlocks(yaml);
    const inv = collectInvocations(blocks.join("\n"), "/repo");
    for (const name of ["check-deep", "check-quoted", "check-block"]) {
      const rec = inv.get(`/repo/scripts/${name}.mjs`);
      if (!rec?.selftest) {
        throw new Error(
          `预期 ${name}.mjs 被识别成「跑了自检」，实际 ${JSON.stringify([...inv.keys()])}`,
        );
      }
    }
    if (inv.has("/repo/scripts/check-commented.mjs")) {
      throw new Error("注释掉的 selftest 步骤不该被识别（剥注释失效）");
    }
  });

  api("⑱ detectSelftest：注释里裸写 --selftest 不算自检；引号字面量 / 伴生文件才算", () => {
    const repo = makeFixtureRepo(
      {
        "scripts/check-comment-only.mjs": "// 用法: node scripts/check-comment-only.mjs --selftest\nprocess.exit(0);\n",
        "scripts/check-flag.mjs": 'if (process.argv.includes("--selftest")) process.exit(0);\n',
        "scripts/check-companion.mjs": "process.exit(0);\n",
        "scripts/check-companion.selftest.mjs": "process.exit(0);\n",
      },
      { prefix: "guards-wired-selftest-" },
    );
    try {
      const commentOnly = detectSelftest(repo.pathOf("scripts/check-comment-only.mjs"));
      if (commentOnly.has) {
        throw new Error("只有注释/文档里的 --selftest 不应算「有自检」");
      }
      const flagged = detectSelftest(repo.pathOf("scripts/check-flag.mjs"));
      if (!flagged.has || !flagged.viaFlag) {
        throw new Error("argv.includes(\"--selftest\") 应被识别成有自检");
      }
      const companion = detectSelftest(repo.pathOf("scripts/check-companion.mjs"));
      if (!companion.has || companion.viaFlag || !companion.companionAbs) {
        throw new Error("伴生 <stem>.selftest.mjs 应被识别成有自检（viaFlag=false）");
      }
    } finally {
      repo.cleanup();
    }
  });

  api("⑱b 【R156 反例】注释里**带引号/反引号**的 `--selftest` 也不算自检", () => {
    // 实测踩到的真形态：头注里写「它没有 `--selftest` 形态」——**反引号包裹**，
    // 此前用裸正则 `/["'\`]--selftest["'\`]/` 扫全文 ⇒ 被误判成「有自检」⇒
    // 进而要求它接线（接线了又跑不起来，因为根本没有这个开关）。
    // 修法：先 `stripCommentsKeepStrings` 只抹注释、**保留字面量**，再匹配。
    const repo = makeFixtureRepo(
      {
        "scripts/check-comment-quoted.mjs":
          "// 它没有 `--selftest` 形态（反引号包裹的注释）\n" +
          "/* 也没有 \"--selftest\" （块注释里的双引号）*/\n" +
          "process.exit(0);\n",
        "scripts/check-real-flag.mjs":
          '// 注释里提到 `--selftest` 但下面有真实开关\n' +
          'if (process.argv.includes("--selftest")) process.exit(0);\n',
      },
      { prefix: "guards-wired-selftest-q-" },
    );
    try {
      const commentOnly = detectSelftest(repo.pathOf("scripts/check-comment-quoted.mjs"));
      if (commentOnly.has) {
        throw new Error("注释里带引号/反引号的 --selftest 不应算「有自检」（裸正则会误判）");
      }
      const real = detectSelftest(repo.pathOf("scripts/check-real-flag.mjs"));
      if (!real.has || !real.viaFlag) {
        throw new Error("注释 + 真实开关并存时，必须仍判「有自检」（剥注释不能把实现也剥掉）");
      }
    } finally {
      repo.cleanup();
    }
  });

  api("⑲ 递归展开深度 ≥8：8 层 npm run 链路仍能展开到自检", () => {
    const scripts = {};
    for (let i = 0; i < 9; i += 1) {
      scripts[`s${i}`] = i === 8 ? "node scripts/check-deep.mjs --selftest" : `npm run s${i + 1}`;
    }
    const expanded = expandNpmScripts(["npm run s0"], scripts);
    if (expanded.length < 10) {
      throw new Error(`8 层链路应展开出 ≥10 条命令，实际 ${expanded.length} 条`);
    }
    const inv = collectInvocations(expanded.join("\n"), "/repo");
    if (!inv.get("/repo/scripts/check-deep.mjs")?.selftest) {
      throw new Error("深度 8 处的自检没有被展开到（MAX_SCRIPT_DEPTH 太小？）");
    }
  });

  api("⑳ 合法的豁免真的能免红：covered-elsewhere + one-side 同时存在 → 无 problem 且计数正确", () => {
    const guards = names(22);
    const repo = makeFixtureRepo(
      guardTree({
        guards,
        selftests: [guards[20], guards[21]],
        stepLines: [
          ...direct(guards.slice(0, 20)),
          `      - run: node scripts/${guards[20]}`,
          `      - run: node scripts/${guards[21]}`,
        ],
        scripts: { "test:guards:repo": `node scripts/${guards[21]} --selftest` },
      }),
      { prefix: "guards-wired-selftest-" },
    );
    try {
      const r = checkGuardsWired({
        root: repo.dir,
        allowlist: {},
        selftestAllowlist: {
          [`scripts/${guards[20]}`]: {
            kind: "covered-elsewhere",
            reason: "判据本体在别处跑（fixture）",
            mustProve: "package.json",
          },
          [`scripts/${guards[21]}`]: {
            kind: "one-side",
            reason: "CI 面刻意不跑自检（fixture）",
            sides: { local: "wired", ci: "exempt" },
          },
        },
      });
      if (r.errors.length > 0) {
        throw new Error(`合法豁免不该产生结构错误，实际 ${JSON.stringify(r.errors)}`);
      }
      if (r.selftestProblems.length > 0) {
        throw new Error(`合法豁免不该再报缺面，实际 ${JSON.stringify(r.selftestProblems.map((p) => p.rel))}`);
      }
      if (r.counts.selftestAllowlisted !== 2 || r.counts.oneSide !== 1) {
        throw new Error(
          `计数应为 selftestAllowlisted=2 / oneSide=1，实际 ${JSON.stringify(r.counts)}`,
        );
      }
    } finally {
      repo.cleanup();
    }
  });

  // ㉑ 第 6 轮八域审计实证的误绿：守卫名只出现在 step 的 `name:`（合法 YAML
  // 文本），run 是 echo —— 匹配面若用整份 workflow 就会判「已接线」。
  subprocess(
    "㉑ 守卫名只在 step name 里（run 是 echo）→ 红",
    guardTree({
      guards: names(22),
      stepLines: [
        ...direct(names(22).slice(0, 21)),
        "      - name: Guard check-fake21.mjs（只写在名字里，从未执行）\]\n        run: echo hi",
      ],
    }),
    {
      code: 1,
      contains: ["check-fake21.mjs", "没有被任何 CI workflow 执行"],
    },
  );

  // ── 判据④（覆盖计数）的自检用例 ㉒–㉘ ────────────────────────────────
  //
  // 判据④ 的七条红线，每条钉一件「不许放过」的事。全部走**真子进程**：
  // 判据④ 的主体是「跑起来看它报什么」，只有真跑才能验。
  //
  // 造 fixture 守卫的工具：一个 N 条断言 + 一行计数行的守卫（计数必须与源码
  // 自洽，否则哨兵的交叉核对会判红 —— fixture 不能自己作弊）。

  /** 造一个 fixture agent 守卫：`n` 条断言 + 打印对应计数。 */
  const agentGuard = (n, { banner = null, helper = "check" } = {}) =>
    [
      "// fixture agent guard",
      "let failures = 0;",
      `function ${helper}(name, cond) { if (!cond) { failures++; console.error(name); } }`,
      ...Array.from({ length: n }, (_, i) => `${helper}("case-${i}", true);`),
      banner === null ? `console.log("COVERAGE_CASES: ${n}");` : banner,
      "process.exit(failures ? 1 : 0);",
      "",
    ].join("\n");

  /** 造一棵只含一个 agent 守卫 + 一张指定登记表的 fixture 树。 */
  const coverageTree = (guardBody, covered, extraFiles = {}) => ({
    ...guardTree({
      guards: names(22),
      stepLines: direct(names(22)),
    }),
    [FIXTURE_AGENT_REL]: guardBody,
    "scripts/coverage-registry.json": { scopePrefix: "agent-", covered },
    ...extraFiles,
  });

  // ㉒ 正常：计数 ≥ floor → 绿
  {
    const guards = names(22);
    subprocess(
      "㉒ 覆盖计数正常（计数 ≥ floor）→ 绿",
      coverageTree(
        agentGuard(5),
        { [FIXTURE_AGENT_REL]: { helper: "check", floor: 1, args: [] } },
      ),
      {
        code: 0,
        contains: ["覆盖计数", "1 个已登记守卫"],
        absent: ["覆盖计数自检失败"],
      },
    );
  }

  // ㉓ 计数为 0（用例被删光）⇒ 红，且**点名这个脚本**
  {
    subprocess(
      "㉓ 覆盖计数为 0（用例被删光）→ 红，且点名脚本",
      coverageTree(
        agentGuard(0),
        { [FIXTURE_AGENT_REL]: { helper: "check", floor: 1, args: [] } },
      ),
      {
        code: 1,
        contains: ["agent-fixture-check.mjs", "用例计数为 0", "覆盖计数自检失败"],
        absent: ["守卫接线自检通过"],
      },
    );
  }

  // ㉔ 计数 < floor（用例被删了一大半）⇒ 红，且**点名这个脚本**
  {
    subprocess(
      "㉔ 覆盖计数低于下界（用例被删大半）→ 红，且点名脚本",
      coverageTree(
        agentGuard(2),
        { [FIXTURE_AGENT_REL]: { helper: "check", floor: 10, args: [] } },
      ),
      {
        code: 1,
        contains: ["agent-fixture-check.mjs", "下界 10", "覆盖计数自检失败"],
      },
    );
  }

  // ㉕ 守卫没打印计数行 ⇒ **结构红**（不是绿：「解析不出来」绝不能当通过）
  {
    subprocess(
      "㉕ 守卫不输出计数行（解析不出来）→ 结构红，不是绿",
      coverageTree(
        [
          "// fixture agent guard（故意不报计数）",
          "console.log('done');",
          "",
        ].join("\n"),
        { [FIXTURE_AGENT_REL]: { helper: "check", floor: 1, args: [] } },
      ),
      {
        code: 1,
        contains: ["agent-fixture-check.mjs", "没有 COVERAGE_CASES: 计数行", "结构红"],
        absent: ["守卫接线自检通过", "用例计数为 0"],
      },
    );
  }

  // ㉖ 计数被**写死**成一个与源码不符的大数（作弊）⇒ 结构红（交叉核对）
  {
    subprocess(
      "㉖ 计数被写死成与源码不符的数（作弊）→ 结构红",
      coverageTree(
        agentGuard(3, { banner: 'console.log("COVERAGE_CASES: 999");' }),
        { [FIXTURE_AGENT_REL]: { helper: "check", floor: 1, args: [] } },
      ),
      {
        code: 1,
        contains: ["agent-fixture-check.mjs", "计数对不上", "999", "3"],
        absent: ["守卫接线自检通过"],
      },
    );
  }

  // ㉗ 登记表指向一个**不存在的文件**（登记腐烂）⇒ 结构红
  {
    subprocess(
      "㉗ 登记表指向不存在的文件（登记腐烂）→ 结构红",
      coverageTree(
        agentGuard(3),
        { "scripts/agent-gone-check.mjs": { helper: "check", floor: 1, args: [] } },
      ),
      {
        code: 1,
        contains: ["登记表指向的文件不存在", "agent-gone-check.mjs"],
        absent: ["守卫接线自检通过"],
      },
    );
  }

  // ㉘ 登记表是**空的** ⇒ 结构红（否则判据④ 变成永远绿的死条文）
  {
    subprocess(
      "㉘ 覆盖登记表为空 → 结构红（判据不许变成死条文）",
      coverageTree(agentGuard(3), {}),
      {
        code: 1,
        contains: ["覆盖登记表是空的", "覆盖计数自检失败"],
        absent: ["守卫接线自检通过"],
      },
    );
  }

  // ── R168：判据④ 的「数据驱动用例表」一等形态（4 条）────────────────────
  //
  // 背景：有些守卫的用例是**表**（数据驱动），`helper` 指向的断言助手数出来是「断言语句数」、
  // 删表纹丝不动 ⇒ 假保护（→ 314）。R168 补了 `derivation: { kind: "table-length", tables }`：
  // 守卫打 `COVERAGE_CASES`（总数）+ `COVERAGE_TABLE`（表名 + 各表长度），哨兵用
  // `countTableEntries` **独立**在源码里数每张表的**顶层条目**，三方（守卫打印 / 登记 / 哨兵现数）
  // 逐张对照。下面四条钉住：**正常绿**、**删用例红**、**写死数字红**、**换表红**。
  const tableGuard = ({ n = 3, printed = null, tableLine = null } = {}) => {
    const rows = Array.from({ length: n }, (_, i) => `  { name: "case-${i}" },`).join("\n");
    const total = printed === null ? n : printed;
    const line = tableLine === null ? `T=${n}` : tableLine;
    return [
      "// fixture table-driven guard",
      "const T = [",
      rows,
      "];",
      `console.log("COVERAGE_CASES: ${total}");`,
      `console.log("COVERAGE_TABLE: ${line}");`,
      "process.exit(0);",
      "",
    ].join("\n");
  };
  const tableTree = (src, declared) =>
    coverageTree(src, {
      [FIXTURE_AGENT_REL]: {
        derivation: { kind: "table-length", tables: { T: declared } },
        floor: 2,
        args: [],
      },
    });

  subprocess(
    "R168-① 表形态：守卫打印的表长 == 哨兵现数 == 登记 ⇒ 绿（正例控制组）",
    tableTree(tableGuard({ n: 3 }), 3),
    { code: 0, contains: ["覆盖计数"], absent: ["覆盖计数自检失败"] },
  );
  subprocess(
    "R168-② 表形态：**删掉一条用例**（哨兵现数 2 ≠ 登记 3）⇒ 红",
    tableTree(tableGuard({ n: 2, printed: 2, tableLine: "T=2" }), 3),
    { code: 1, contains: ["表形态的交叉核对失败", "哨兵数出 2", "登记写的是 3"] },
  );
  subprocess(
    "R168-③ 表形态：**把计数写死**（表里 2 条、打印仍是 3）⇒ 红",
    tableTree(tableGuard({ n: 2, printed: 3, tableLine: "T=3" }), 2),
    { code: 1, contains: ["表形态的交叉核对失败", "守卫打印表「T」长度 3", "哨兵数出 2"] },
  );
  subprocess(
    "R168-④ 表形态：**换一张表**（打印的表名不在登记里）⇒ 红",
    tableTree(tableGuard({ n: 3, tableLine: "OTHER=3" }), 3),
    { code: 1, contains: ["表形态的交叉核对失败", "没有**表「T」"] },
  );

  // ── R162：`agent-*` 族进判据①②③ 的四条（两反例 + 两正例控制组）──────────
  //
  // 扩面前 `scanGuards` 只认 `check-*`，`agent-*` 一族**完全不进扫描面** ⇒ 下面
  // 的两条反例在旧实现下都会被判绿。这正是「补了自检 / 加了守卫，但没人跑它」
  // 能长期存活的机制：判据看不见它。反例各配一条正例控制组 —— 否则「红」也可能
  // 只是因为 fixture 本身坏了。

  /** fixture agent 守卫 + 真实 `--selftest` 开关（打印的计数 3 与源码自洽）。 */
  const agentSelftestBody = [
    'if (process.argv.includes("--selftest")) { console.log("agent selftest ok"); process.exit(0); }',
    "let failures = 0;",
    "function check(name, cond) { if (!cond) { failures++; console.error(name); } }",
    'check("a", true);',
    'check("b", true);',
    'check("c", true);',
    'console.log("COVERAGE_CASES: 3");',
    "process.exit(failures ? 1 : 0);",
    "",
  ].join("\n");

  /**
   * 一棵「agent 守卫由我用例自己接线」的树：默认**不**自动接 agent fixture，
   * 便于逐条验「接了这一面 / 没接那一面」。
   */
  const agentSelfTree = ({ stepLines, scripts = {}, agentBody = agentSelftestBody, extraFiles = {} }) => ({
    ...guardTree({ guards: names(22), stepLines, scripts, agentWired: false }),
    [FIXTURE_AGENT_REL]: agentBody,
    ...extraFiles,
  });

  // ㉙ 反例：agent 守卫**完全没接线** ⇒ 红（旧实现只扫 check-* 会判绿）
  subprocess(
    "㉙ 【R162】agent-* 守卫没接线 → 红（扩面前这条被判绿）",
    guardTree({ guards: names(22), stepLines: direct(names(22)), agentWired: false }),
    {
      code: 1,
      contains: [
        "agent-fixture-check.mjs",
        "没有被任何 CI workflow 执行",
        "package.json 里也没有脚本包装它",
      ],
      absent: ["守卫接线自检通过"],
    },
  );

  // ㉚ 反例：agent 守卫有自检、只接 CI 面 ⇒ 红，只点名缺本地面
  subprocess(
    "㉚ 【R162】agent-* 自检只接 CI 面 → 红，只点名缺本地面",
    agentSelfTree({
      stepLines: [...direct(names(22)), `      - run: node ${FIXTURE_AGENT_REL} --selftest`],
    }),
    {
      code: 1,
      contains: ["scripts/agent-fixture-check.mjs", "自检没有被真正执行", "缺本地面", "test:guards"],
      absent: ["缺 CI 面", "守卫接线自检通过"],
    },
  );

  // ㉛ 正例控制组：同一入口两面都接 ⇒ 绿（证明 ㉙/㉚ 的红不是 fixture 自身坏了）
  subprocess(
    "㉛ 【R162】agent-* 自检两面都接（同一 npm script）→ 绿",
    agentSelfTree({
      stepLines: [...direct(names(22)), "      - run: npm run agent:selftest"],
      scripts: {
        "agent:selftest": `node ${FIXTURE_AGENT_REL} --selftest && node ${FIXTURE_AGENT_REL}`,
        "test:guards:repo": "npm run agent:selftest",
      },
    }),
    {
      code: 0,
      contains: [
        "守卫接线自检通过",
        "23 个守卫（check-* ∪ agent-*）全部被 CI 执行",
        "1 个在本地 test:guards 与 CI 都真的执行了自检",
      ],
      absent: ["自检没有被真正执行", "缺本地面", "缺 CI 面", "结构错误"],
    },
  );

  // ㉜ 正例控制组：`scripts/lib/` 是共用库不是守卫 ⇒ 未接线也不算问题
  //     （`scripts/lib/agent-coverage.mjs` 恰好也匹配 agent-*；若把 lib 算进扫描面，
  //      真仓会凭空多出一个「未接线守卫」，所以这条必须钉住）
  subprocess(
    "㉜ 【R162】scripts/lib/agent-coverage.mjs 不算守卫（未接线也不红）→ 绿",
    {
      ...guardTree({ guards: names(22), stepLines: direct(names(22)) }),
      "scripts/lib/agent-coverage.mjs": "export const notAGuard = true;\n",
    },
    {
      code: 0,
      contains: [
        "守卫接线自检通过",
        "23 个守卫（check-* ∪ agent-*）全部被 CI 执行",
        "扫描面 23 个判别型脚本",
      ],
      absent: ["agent-coverage.mjs", "没有被任何 CI workflow 执行"],
    },
  );

  // ㉝ `//` 注释键不算包装者（R162：新加的 `//test:agent` 逐字提到两个 audit 的
  //     文件名，若不排除，判据② 的候选包装者与修法建议都会指向 `npm run //test:agent`
  //     —— 那是一条**永远跑不到**的命令）
  subprocess(
    "㉝ package.json 的 `//` 注释键不算包装者 → 仍红，且修法建议照抄不了 `npm run //`",
    guardTree({
      guards: names(22),
      stepLines: direct(names(22).slice(0, 21)),
      scripts: { "//note": `check-fake21.mjs 只被注释键提到，不是可执行的 script` },
    }),
    {
      code: 1,
      contains: [names(22)[21], "package.json 里也没有脚本包装它"],
      absent: ["npm run //", "package.json 里有 //note"],
    },
  );

  // ── R163：examples 扫描面扩面（两条反证 + 控制组）────────────────────────
  // 夹具名必须带 check- 前缀才落进判据面（walk 只认 check-* ∪ agent-*）：
  // 任务书举例的裸名 `orphan-guard.mjs` 会被正则过滤，反而证明不了扩面有没有牙。
  // 两条路径分别钉住 examples/<子目录>/scripts（同款遍历）与 examples/scripts
  // （check-task-examples.mjs 实际所在的直接层，只走同款遍历会漏掉它）。
  const ORPHAN_EXAMPLE_REL = "examples/demo/scripts/check-orphan-example-guard.mjs";
  const ORPHAN_DIRECT_REL = "examples/scripts/check-orphan-direct-guard.mjs";
  subprocess(
    "㉞ 【R163】examples/<子目录>/scripts 的 orphan 守卫没接线 → 红（扩面前判绿）",
    {
      ...guardTree({ guards: names(22), stepLines: direct(names(22)) }),
      [ORPHAN_EXAMPLE_REL]: "// examples/demo 的孤儿守卫：未接线\n",
    },
    {
      code: 1,
      contains: ["check-orphan-example-guard.mjs", "没有被任何 CI workflow 执行"],
      absent: ["守卫接线自检通过", "结构错误"],
    },
  );

  subprocess(
    "㉟ 【R163】examples/scripts 直接层的 orphan 守卫没接线 → 红（真实缺口形态）",
    {
      ...guardTree({ guards: names(22), stepLines: direct(names(22)) }),
      [ORPHAN_DIRECT_REL]: "// examples/scripts 的孤儿守卫：未接线\n",
    },
    {
      code: 1,
      contains: ["check-orphan-direct-guard.mjs", "没有被任何 CI workflow 执行"],
      absent: ["守卫接线自检通过", "结构错误"],
    },
  );

  subprocess(
    "㊱ 【R163】直接层 orphan 守卫接进 CI → 绿（证明 ㉟ 的红不是 fixture 自身坏了）",
    {
      ...guardTree({
        guards: names(22),
        stepLines: [...direct(names(22)), `      - run: node ${ORPHAN_DIRECT_REL}`],
      }),
      [ORPHAN_DIRECT_REL]: "// examples/scripts 的守卫：已接线\n",
    },
    {
      code: 0,
      contains: ["守卫接线自检通过", "24 个守卫（check-* ∪ agent-*）全部被 CI 执行"],
      absent: ["没有被任何 CI workflow 执行", "结构错误"],
    },
  );

  const failed = reportCases(cases, { title: "check-guards-wired selftest" });
  if (failed > 0) process.exit(1);
}

if (
  process.argv[1] &&
  import.meta.url.endsWith(process.argv[1].split("/").pop())
) {
  if (process.argv.includes("--selftest")) {
    runSelftest();
  } else {
    const rootArg = argValue(process.argv, "--root");
    runCli(
      resolve(rootArg ?? process.cwd()),
      rootArg ? { allowlist: {}, selftestAllowlist: {} } : {},
    );
  }
}

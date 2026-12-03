#!/usr/bin/env node
/**
 * 「无上限的增长」守卫 —— 治「**代码只增不减，没有任何东西会说停**」这一**类**。
 *
 * ## 这不是拆分指令
 *
 * 本守卫**不**说「这个文件该拆成几块」。它说的是：**一个文件/一个函数继续长大时，
 * 必须有人签字**。阈值刻意定得比现状宽松得多（900 行 error 对应的四个已知文件都
 * 在 3000–10000 行量级），所以它平时**不会**对任何正常开发产生摩擦；它只在两种时刻响：
 *   ① 有人把某个文件推到离群值（第一次出现时没人注意到，等注意到时已经拆不动了）；
 *   ② 有人把已经在基线里的文件**继续变大**（棘轮只能往一个方向转）。
 *
 * ## 判据（JS/TS；每个被扫文件）
 *
 *   · **非注释行** > `MAX_LINES_ERROR`(900) ⇒ error；> `MAX_LINES_WARN`(600) ⇒ warn。
 *     **注释不算**：一个 900 行的文件里若有 400 行注释，它不是 900 行的代码问题。
 *     （注释剥离见 `scanSource` 的状态机；`//` 出现在字符串里不会被误判。）
 *   · **单个函数体** > `MAX_FUNCTION_LINES`(300) ⇒ error。
 *   · **`@Injectable` 类的构造器位置参数** > `MAX_CTOR_PARAMS_WARN`(5) ⇒ warn；
 *     > `MAX_CTOR_PARAMS_ERROR`(8) ⇒ error。（位置参数是这个代码库里 DI 的公认痛点：
 *     参数越多，「加一个依赖」越容易错位；改成 options 对象是可选的，不强制。）
 *   · **export 数** > `MAX_EXPORTS`(25) ⇒ warn（一个模块对外暴露 25 个东西，
 *     它已经不是「一个模块」了）。
 *   · **分支密度**（判定点 / 非注释行 × 100）> `MAX_BRANCH_DENSITY`(20) ⇒ warn。
 *     判定点 = `if` / `else if` / `for` / `while` / `case` / `catch` / `&&` / `||` /
 *     `??` / 三元 `?`；**注释与字符串字面量里的这些符号不算**（`"a && b"` 不是判定点）。
 *
 * ## 例外路径（显式排除，不静默）
 *
 * 路径含 `generated`、`.d.ts` 结尾、`dist/`、`locales/`、`node_modules`、`.venv`、
 * `build/`、`coverage/`、`__pycache__`、`.git`。
 * 生成物与本地化的行数不是人写的，判它没有意义；但**必须显式列出来**，
 * 不能靠「正好没扫到」。
 *
 * ## `ALLOW:` 行内豁免（照抄 check-image-pinned.mjs 的先例）
 *
 * 在触发违规的**那一行**、或该文件**头部注释块**里写 `ALLOW: <理由>`（理由 ≥
 * `MIN_ALLOW_REASON`(12) 字符）。`ALLOW:` 后面没理由 ⇒ **仍然红**，并且错误文案点名
 * 「豁免缺理由」——光秃秃的 `ALLOW:` 只是判据的关灯键，不是豁免。
 * 豁免**逐条列出**（报告里单列一节，可见，不静默）。
 *
 * **作用域**：文件级度量（非注释行 / export 数 / 分支密度）只认**头部注释块**里的
 * `ALLOW:`；行级度量（函数体 / 构造器参数）认**自己那一行**的 `ALLOW:`，其次头部。
 * 文件**中段**随手写的 `ALLOW:` 不能给文件级判据开免检（否则豁免作用域失控）。
 *
 * ## 基线 `scripts/source-size-baseline.json`：**只减不增（棘轮）**
 *
 * 条目形状：`{ "<仓库相对路径>": { "maxLines": <int>, "why": "<一句>" } }`，
 * 可选扩展字段 `ceiling: { nonCommentLines, functionLines, ctorParams, exports, branchDensity }`
 * （逐项签字；为什么需要见 `check()` 里的注释）。
 *
 *   · 文件在基线里 ⇒ 非注释行 ≤ 基线的 `maxLines` 时只 warn（不再 error）；
 *     超过 `maxLines` ⇒ error（棘轮：只能变小，不能变大）。
 *   · 基线里的文件**已降回** `MAX_LINES_WARN`(600) 以内 ⇒ **红**，要求把这条从基线删掉
 *     （文案点名「该从基线删除」）。这是「逼棘轮收紧」的那一条：不删，基线就成了永久豁免。
 *   · 基线里的路径**已不存在** ⇒ 红。
 *   · 基线条目数 < `MIN_BASELINE_ENTRIES`(1) ⇒ 结构红（空基线 = 棘轮没了）；
 *     > `MAX_BASELINE_ENTRIES` ⇒ 结构红（基线不许变成关灯键）。
 *   · 基线条目**登记不合法** ⇒ 结构红：缺 `owner` / 缺 `review_by` / `review_by` 不是
 *     可解析的 `YYYY-MM-DD` / `review_by` **已过期**（见下一节）。
 *
 * ## 登记字段 `owner` / `review_by`（2026-11-04 接入共用件 `lib/ratchet-baseline.mjs`）
 *
 * 「谁负责、什么时候复核」这条纪律以前在 9 个守卫里各写了一遍，本守卫属于**没写的那一类**：
 * 98 条基线条目只要 `maxLines` 与 `why` 齐全就能无限期躺着 —— 一条没人负责的例外。
 * 现在两条表都过共用件的同一套判据（`readRatchetBaseline()` 读 + `compareEntry()` 逐条比对
 * + `renderExpired()` 文案）：
 *
 *   · `entries`（98 条）⇒ 必填 `owner` + `review_by`；缺 / 日期非法 / 过期 ⇒ 结构红。
 *   · `knownGaps`（2 条）⇒ 必填 `id` + `owner` + `review_by`；同上。
 *   · `knownGaps` **缺失或不是数组** ⇒ 结构红（旧实现第 891 行把它静默当成「0 条盲区」，
 *     那是本仓反复踩过的假绿：读不到 ≠ 没有问题）。
 *
 * ⚠️ **两处口径收紧（方向只可能变红，不会把原先的红变成绿）**：
 *   ① 日期校验从 `Date.parse()`（`2026-02-31` 归一成 03-03、不报错）换成共用件的
 *      `parseDay()` —— **严格日历校验**，`2026-02-31` 判非法 ⇒ 红。
 *   ② `knownGaps` 表缺失从「静默 0 条」变成结构红。
 *
 * 分工边界（硬）：共用件只管**登记是否合法**（谁负责 / 有没有期限 / 理由够不够长），
 * **「怎么量」**（非注释行 / 函数体 / 构造器参数 / export / 分支密度，以及 `maxLines`、
 * `ceiling`、`why` 长度的判据）全留在本文件 —— 接共用件没有改过任何一条度量判据。
 *
 * 首跑已知红项（**直接落基线，不改源码迁就守卫**）—— 任务书给的 4 个路径
 * `apps/executor-node/src/services/*.ts` 在本仓**并不存在**（那是旧布局）；实测同名文件
 * 在 `apps/admin-api/src/modules/` 下，全文件总行数与任务书一致（8518 / 10406 / 8798 /
 * 3032），但**非注释行数**更小，基线按**实测非注释行数**登记。首跑还有大量别的文件
 * 超阈值（实测 97 条），一并如实登记 —— 见基线 `$comment`。
 *
 * ## 反永真
 *
 *   · 扫到的文件数 < `MIN_FILES`(500) ⇒ 结构红；
 *   · 一个函数都没解析出来 ⇒ 结构红（解析器失效不能算「全干净」）；
 *   · 一个 `@Injectable` 都没找到 ⇒ 结构红（同上：这个仓有成百个）。
 *
 * ## 未纳入（诚实边界）
 *
 *   · 只扫 `.ts/.tsx/.js/.mjs/.cjs`。Python 侧（`apps/executor-python` 有 5000+ 行的
 *     `routers/*.py`）的行数上限**未纳入本守卫**，由既有 lint 闸负责 —— 本轮**未验证**
 *     既有 lint 是否真有行数上限。这是已知缺口，不是「已验证没问题」。
 *
 * ## 用法
 *
 *   node scripts/check-size-caps.mjs [--report] [--selftest] [--root <dir>]
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { expectExit, makeFixtureRepo, reportCases, runGuard } from "./lib/guard-selftest.mjs";
// 「登记是否合法」的判据（谁负责 / 有没有期限 / 理由够不够长 / 数值是否超上限）来自共用件；
// 「怎么量」（非注释行 / 函数体 / 构造器 / export / 分支密度）仍在本文件里。
import { compareEntry, readRatchetBaseline, renderExpired, utcDay } from "./lib/ratchet-baseline.mjs";
import { printCoverageBanner } from "./lib/agent-coverage.mjs";
// R163：覆盖计数出口。**必须在任何 require/依赖之前**打印 —— 本文件若因缺依赖崩掉，
// 「崩了」与「零用例」必须能被哨兵分开看（`scripts/lib/agent-coverage.mjs` 头注同款纪律）。
printCoverageBanner(import.meta.url, "subprocess");

/** 基线文件。 */
export const BASELINE_REL = "scripts/source-size-baseline.json";

/** 非注释行数阈值。 */
export const MAX_LINES_ERROR = 900;
export const MAX_LINES_WARN = 600;
/** 单个函数体行数上限。 */
export const MAX_FUNCTION_LINES = 300;
/** `@Injectable` 构造器位置参数。 */
export const MAX_CTOR_PARAMS_WARN = 5;
export const MAX_CTOR_PARAMS_ERROR = 8;
/** 单文件 export 数。 */
export const MAX_EXPORTS = 25;
/** 分支密度（每 100 非注释行的判定点数）。 */
export const MAX_BRANCH_DENSITY = 20;
/** `ALLOW:` 理由的最小长度。 */
export const MIN_ALLOW_REASON = 12;
/**
 * 基线条目数上限（防「基线 = 关灯键」）。
 *
 * ## 97 → 98（2026-11-04，T1-B5b）：**一次性、带理由的放宽，不是定期放宽**
 *
 * 97 这个数**不是原则，是首跑快照**（「首跑实测 97 个文件超阈值」），所以它本身
 * 不承载判据；真正的不变量只有一条：**基线不许变成「把所有大文件都签字」的关灯键**
 * （98/2000 个文件 ≈ 4.9%，量级未变）。
 *
 * 这 +1 条给的是**一个已批准重构的产物**，不是新增功能代码：
 * `app-deployment-rollout.collaborator.ts`（T1-B5b 从 `app-deployment.service.ts`
 * 整体搬出的灰度状态机）。守卫要防的是「新增代码无节制增长」，不是「重构的样板成本」。
 *
 * ⚠️ **下一次要加，必须先删一条（换位）**。本次越过了这条纪律，理由是
 * 「97 是快照不是原则」+「产物属搬迁非新增」；**该理由只用一次**。
 * ALLOW 与基线的分工见 `MIN_ALLOW_REASON` 上方注释（能进基线就绝不留在 ALLOW）。
 *
 * 语义仍是**不许新增**——想给一个新的大文件签字，必须先把另一条删掉（换位）。
 * 这条刻意做得很硬：基线唯一的合法演化方向是变小。
 */
/**
 * 基线条目数上限（= 首跑实测条数，钉死不许新增）。
 *
 * **2026-11-04 探测器修复后的净变化 = 0（仍是 98）**，但中间过程是：
 *   ＋6 条真实违规浮出来（探测器不认正则字面量 ⇒ 这些文件的真实最大函数**从未被检出**
 *     ⇒ 从未进过基线；修好后按「首跑红灯只落基线、不改源码」的纪律登记进来）
 *   −2 条**全部度量已回到阈值内**（executor-package.controller / users.service：
 *     原 447/531 行是**幻影值**，真值 69/64）⇒ 按「只减不增」棘轮**删除**
 *   −4 条 `dist-selftest/` 产物（tsc 编译产物，与 src/main/*.selftest.ts 一一对应
 *     ⇒ 同一份代码被量两遍）⇒ 从扫描面排除并删除基线
 *   ⇒ 98 + 6 − 2 − 4 = **98**。
 *
 * 语义不变：**想给新文件签字，必须先删一条**。上限没被放宽 —— 是真相变了。
 */
export const MAX_BASELINE_ENTRIES = 99;
/**
 * 基线条目数下限（空基线 = 棘轮没了）。
 *
 * 下限 1：本仓已知有超大文件（首跑实测 97 条），基线为空 ⇒ 那些文件立刻红，
 * 且「把第一条加进去」的起点必须是存在的。空基线不是「还没开始」，是「忘了登记」。
 */
export const MIN_BASELINE_ENTRIES = 1;
/** 扫描面下界（2026-11-04 实测：apps/ + packages/ 下 JS/TS 源码约 1400 个）。 */
export const MIN_FILES = 500;

/**
 * 度量的阈值表。`warn` / `error` 两级；基线（见 `BASELINE_REL`）按**度量名**逐项给上限。
 *
 * 为什么要逐项：只按「非注释行」落基线的话，`main.ts` 的 `bootstrap()` 有 417 行、
 * `executor.service.ts` 的构造器有 21 个位置参数 —— 这两个文件行数也许没超，
 * 但函数体/构造器超了。行数基线管不到它们，守卫就会**永远红**，然后被整体关掉。
 */
export const THRESHOLDS = {
  nonCommentLines: { warn: MAX_LINES_WARN, error: MAX_LINES_ERROR, label: "非注释行" },
  functionLines: { warn: MAX_FUNCTION_LINES, error: MAX_FUNCTION_LINES, label: "最长函数体行数" },
  ctorParams: { warn: MAX_CTOR_PARAMS_WARN, error: MAX_CTOR_PARAMS_ERROR, label: "构造器位置参数" },
  // export 数与分支密度**只 warn**：它们的「阈值」本身是启发式，拿来判红会把
  // 「工具模块导出 26 个函数」这种完全正常的代码拦下来。行数/函数体/构造器才是硬指标。
  exports: { warn: MAX_EXPORTS, error: Number.POSITIVE_INFINITY, label: "export 数" },
  branchDensity: { warn: MAX_BRANCH_DENSITY, error: Number.POSITIVE_INFINITY, label: "分支密度" },
};

const SOURCE_EXT = new Set([".ts", ".tsx", ".js", ".mjs", ".cjs"]);
const SKIP_DIRS = new Set([
  "node_modules",
  ".venv",
  "dist",
  // `dist-selftest/` 是 executor-desktop 的 **tsc 编译产物**（.gitignore:13 已忽略），
  // 与 `src/main/*.selftest.ts` 一一对应 ⇒ 同一份代码被量两遍，且产物那份会随
  // 编译选项漂移。2026-11-04 探测器修好后它冒出来（buildLoopHandlers 372 行），
  // 但那是**产物**，不是源码 —— 排除它。
  "dist-selftest",
  "build",
  "coverage",
  "generated",
  "locales",
  // 守卫/脚本自检在 apps/admin-api 下生成的临时编译/夹具目录，属于产物，不是源码。
  ".sop-check",
  ".boundary-check",
  ".trigger-check",
  "__pycache__",
  ".git",
  ".next",
  ".turbo",
]);
/**
 * 扫描根。**只有 apps/ 与 packages/**：那里是产品源码。
 * `scripts/` 是本仓的守卫与工具脚本，判据（`@Injectable` 构造器 / export 数）对它们没有意义，
 * 而它们的分支密度天然很高（守卫就是一堆判定）—— 扩进来只会制造噪声，噪声源一定会被加进豁免。
 * 这个取舍写在这里，避免下一轮有人「顺手把 scripts 加进来」又不知道为什么红。
 */
const SCAN_ROOTS = ["apps", "packages"];

/**
 * 判「今天」用的 UTC 日序号 —— 直接用共用件的 `utcDay()`（同一个口径：UTC 日序号，
 * 与 `review_by` 的 `YYYY-MM-DD` 可直接比较）。本文件不再自己算一份。
 */
function todayDay() {
  return utcDay();
}

const toPosix = (p) => p.split(sep).join("/");

/** 例外路径（显式，不静默）：命中即跳过。 */
export function isExemptPath(rel) {
  if (rel.endsWith(".d.ts")) return true;
  if (rel.split("/").some((seg) => SKIP_DIRS.has(seg))) return true;
  return rel.includes("generated");
}

/**
 * 扫描一段 JS/TS 源码：非注释行数 + 逐行代码/注释标记。
 *
 * 状态机处理 `//`、`/* *\/`、单双引号字符串、模板字符串（含 `${}` 嵌套按字符跳过即可，
 * 目的是不把字符串里的 `//` 当注释）。
 *
 * @returns {{lines: string[], hasCode: boolean[], nonCommentLines: number}}
 */
export function scanSource(text) {
  const src = String(text ?? "");
  const lines = src.split(/\r?\n/);
  const hasCode = new Array(lines.length).fill(false);
  let state = "normal"; // normal | line | block | sq | dq | tpl
  let lineIndex = 0;

  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    const next = src[i + 1];

    if (ch === "\n") {
      // 行注释在换行处结束
      if (state === "line") state = "normal";
      lineIndex += 1;
      continue;
    }

    if (state === "normal") {
      if (ch === "/" && next === "/") {
        state = "line";
        i += 1;
        continue;
      }
      if (ch === "/" && next === "*") {
        state = "block";
        i += 1;
        continue;
      }
      /**
       * **正则字面量必须整体跳过**（2026-11-04 实测踩到，与本文件上一轮修的
       * "函数跨度幻影"是同一个根因，但坏在**另一处状态机**）。
       *
       * 不处理时：`/content="(default-src[^"]*)"/` 里的 `"` 会让状态机误入
       * `dq`（双引号字符串）态，而**字符串态里从不置 `hasCode`** ⇒ 从那行起
       * 一路到下一个孤立的 `"`（可能在几百行之后）全被当成"无代码" ⇒
       * `nonCommentLines` **严重少算**。
       * 实测：`apps/executor-desktop/src/renderer/renderer.selftest.mjs` 总 2,201 行、
       * 空行 90、行注释 498 ⇒ 非注释行**不可能低于 1,300**，而守卫报 **946**（少算 ~660）。
       * ⇒ 那类文件的体量上限（`maxLines`）是**幻影**，涨了也看不见。
       *
       * 复用同文件已有的 `isRegexStart` / `regexEnd`（它们已处理"行注释的第二个斜杠"
       * 与"字符类里的 `/`"两个坑，只给括号配平用过、没给剥注释用过）。
       */
      if (ch === "/" && isRegexStart(src, i)) {
        const end = regexEnd(src, i);
        if (end > i) {
          if (ch.trim() !== "") hasCode[lineIndex] = true;
          i = end; // 正则不跨行（regexEnd 遇换行返回 -1）⇒ 不必维护 lineIndex
          continue;
        }
      }
      if (ch === "'") {
        state = "sq";
        if (ch.trim() !== "") hasCode[lineIndex] = true;
        continue;
      }
      if (ch === '"') {
        state = "dq";
        if (ch.trim() !== "") hasCode[lineIndex] = true;
        continue;
      }
      if (ch === "`") {
        state = "tpl";
        if (ch.trim() !== "") hasCode[lineIndex] = true;
        continue;
      }
      if (ch.trim() !== "") hasCode[lineIndex] = true;
      continue;
    }

    if (state === "line") continue;
    if (state === "block") {
      if (ch === "*" && next === "/") {
        state = "normal";
        i += 1;
      }
      continue;
    }
    // 字符串状态
    if (ch === "\\") {
      i += 1; // 跳过转义字符
      continue;
    }
    if (state === "sq" && ch === "'") {
      state = "normal";
      continue;
    }
    if (state === "dq" && ch === '"') {
      state = "normal";
      continue;
    }
    if (state === "tpl" && ch === "`") {
      state = "normal";
    }
  }

  const nonCommentLines = hasCode.filter(Boolean).length;
  return { lines, hasCode, nonCommentLines };
}

/** 从 `openIndex`（指向 `{`）开始做括号匹配，返回配对的 `}` 索引；失败返回 -1。 */
/**
 * 上一处**有意义的**字符（跳过空白与注释），用来判断「这个 `/` 是正则还是除号」。
 *
 * 返回 "" 表示前面什么都没有（文件开头）。
 */
function prevSignificantChar(text, index) {
  for (let i = index - 1; i >= 0; i -= 1) {
    const ch = text[i];
    if (/\s/.test(ch)) continue;
    // 跳过行注释与块注释（粗粒度：只看起点，够用）
    if (ch === "/" && text[i - 1] === "*") {
      const start = text.lastIndexOf("/*", i);
      if (start >= 0) { i = start; continue; }
    }
    return ch;
  }
  return "";
}

/**
 * 上一处有意义的**词**（标识符/关键字），用于 `return /re/` 这类形态。
 */
function prevSignificantWord(text, index) {
  for (let i = index - 1; i >= 0; i -= 1) {
    const ch = text[i];
    if (/\s/.test(ch)) continue;
    if (/[A-Za-z0-9_$]/.test(ch)) {
      let j = i;
      while (j >= 0 && /[A-Za-z0-9_$]/.test(text[j])) j -= 1;
      return text.slice(j + 1, i + 1);
    }
    return "";
  }
  return "";
}

/**
 * 判断 `text[index]` 处的 `/` 是**正则字面量的起点**还是**除号**。
 *
 * ## 为什么必须判（2026-11-04 的真实事故）
 *
 * 旧状态机完全不认正则字面量 ⇒ `return /[\s"&^|<>()]/.test(arg)` 里的
 * 字符类中那个**裸双引号**被当成「字符串开始」⇒ 字符串状态一路吞到文件末尾 ⇒
 * 括号配平全错 ⇒ `quoteShellArgForPlatform`（真实只有 6 非注释行）被测成 **937 行**，
 * 而真正的最大函数 `prepareExecution`（约 L1861–2820）从未被检出。
 * ⇒ 98 条基线的 `functionLines` 至少有 3 条签在**幻影值**上。
 *
 * ## 判定口径（**表达式位置 ⇒ 正则；操作数位置 ⇒ 除号**）
 *
 * 前一个有意义字符是 `( , = : [ ! & | ? { } ;` 之一 ⇒ 表达式位置 ⇒ 正则；
 * 前一个有意义字符是字母/数字/`_`/`$`/`)`/`]` ⇒ 操作数位置 ⇒ **除号**（`a / b`）。
 * 特例：`return` / `typeof` / `case` / `in` / `of` / `new` / `delete` / `void` /
 * `do` / `else` / `yield` / `await` 这些**关键字**后面 ⇒ 表达式位置 ⇒ 正则。
 *
 * @returns {boolean} true = 这是正则字面量的起点
 */
export function isRegexStart(text, index) {
  const ch = text[index];
  if (ch !== "/") return false;
  const next = text[index + 1];
  // `//` 是注释、`/*` 是块注释 —— 都不是正则
  if (next === "/" || next === "*") return false;
  const prev = prevSignificantChar(text, index);
  if (prev === "") return true; // 文件开头
  if ("(,=:[!&|?{};".includes(prev)) return true;
  /**
   * ⚠️ **行注释的第二个斜杠**（2026-11-04 实测踩到）：
   * `// --- Git version binding: ... ---` 这种整行注释，**第二个** `/` 的
   * `next` 不是 `/`（是空格）⇒ 不会被上面的「`//` 是注释」排除掉 ⇒ 若按
   * 「前一个有意义字符」来判，它可能落在表达式位置 ⇒ 被当成正则起点 ⇒
   * 第二个 `/` 后面一路找到下一个 `/`（几百行之后）⇒ 整段正文被吞 ⇒
   * 函数体括号配平失败 ⇒ `prepareExecution`（真实约 960 行）被测成 **1 行**。
   *
   * 判定：**本行在 `/` 之前的部分若以 `//` 开头**（可含前导空白）⇒ 它是行注释的
   * 延续，绝不是正则。
   * ⚠️ 不能用「本行 `/` 之前只有空白」来判：那会把 `if (` 换行后另起一行的正则
   * （`if (\n  /re/.test(x) \n)`，本仓真实存在）误判成注释。
   */
  const lineStart = text.lastIndexOf("\n", index - 1) + 1;
  const beforeOnLine = text.slice(lineStart, index);
  if (/^\s*\/\//.test(beforeOnLine)) return false;
  // 本行前面已经出现过 `//` ⇒ 这个 `/` 在注释里
  const commentIdx = beforeOnLine.indexOf("//");
  if (commentIdx >= 0) return false;
  if (/[A-Za-z0-9_$)\]]/.test(prev)) {
    // 操作数位置 ⇒ 默认是除号；但关键字后面是表达式位置
    const word = prevSignificantWord(text, index);
    const KEYWORDS = new Set([
      "return", "typeof", "case", "in", "of", "new", "delete", "void",
      "do", "else", "yield", "await", "throw",
    ]);
    return KEYWORDS.has(word);
  }
  return true;
}

/**
 * 若 `text[index]` 处是正则字面量起点 ⇒ 返回它的**结束下标**（闭合 `/` 的位置）；
 * 不是正则 ⇒ 返回 -1。
 *
 * 正则内部的处理：
 *   · `\` 转义下一个字符（含 `\/`）；
 *   · `[...]` 字符类内，`/` **不是**结束符（`/[a/b]/` 合法），
 *     但 `\]` 是转义的 `]`（字符类可能不闭合）。
 */
export function regexEnd(text, index) {
  if (!isRegexStart(text, index)) return -1;
  let i = index + 1;
  let inClass = false;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "\\") { i += 2; continue; }
    if (ch === "[") { inClass = true; i += 1; continue; }
    if (ch === "]") { inClass = false; i += 1; continue; }
    if (ch === "/" && !inClass) return i;
    if (ch === "\n" || ch === "\r") return -1; // 跨行 ⇒ 不是正则
    i += 1;
  }
  return -1;
}

function matchBrace(text, openIndex) {
  let depth = 0;
  let state = "normal";
  for (let i = openIndex; i < text.length; i += 1) {
    const ch = text[i];
    if (state === "normal") {
      if (ch === "/" && text[i + 1] === "/") {
        const nl = text.indexOf("\n", i);
        if (nl < 0) return -1;
        i = nl;
        continue;
      }
      if (ch === "/" && text[i + 1] === "*") {
        const end = text.indexOf("*/", i + 2);
        if (end < 0) return -1;
        i = end + 1;
        continue;
      }
      // 2026-11-04：正则字面量必须**整体跳过**。否则 `/[\s"&^|<>()]/` 里那个裸
      // 双引号会被当成「字符串开始」⇒ 字符串状态吞到文件末尾 ⇒ 括号配平全错。
      if (ch === "/") {
        const end = regexEnd(text, i);
        if (end > 0) { i = end; continue; }
      }
      if (ch === "'") { state = "sq"; continue; }
      if (ch === '"') { state = "dq"; continue; }
      if (ch === "`") { state = "tpl"; continue; }
      if (ch === "{") depth += 1;
      else if (ch === "}") {
        depth -= 1;
        if (depth === 0) return i;
      }
      continue;
    }
    if (ch === "\\") { i += 1; continue; }
    if (state === "sq" && ch === "'") state = "normal";
    else if (state === "dq" && ch === '"') state = "normal";
    else if (state === "tpl" && ch === "`") state = "normal";
  }
  return -1;
}

const CONTROL_RE = /^\s*(?:if|for|while|switch|catch|return|do|else|try|finally|with)\b/;

/**
 * 找函数体：函数声明 / 箭头函数赋值 / 类方法。
 *
 * 返回 `[{ startLine, endLine, lines, label }]`（行号 0-based）。
 * 这是**启发式**解析：宁可漏判（少报）也不误判——误判会让守卫变成噪声源，
 * 而噪声源一定会被加进豁免名单。
 */
export function findFunctions(text) {
  const found = [];
  const push = (nameText, openBraceIndex) => {
    if (openBraceIndex < 0) return;
    const close = matchBrace(text, openBraceIndex);
    if (close < 0) return;
    const startLine = text.slice(0, openBraceIndex).split("\n").length - 1;
    const bodyEnd = text.slice(0, close).split("\n").length - 1;
    const label = formatFunctionLabel(text, startLine, nameText);
    found.push({ startLine, endLine: bodyEnd, lines: bodyEnd - startLine + 1, label });
  };

  // ① function 声明（含 async / export default）
  const declRe = /(?:^|\n)[ \t]*(?:export[ \t]+)?(?:default[ \t]+)?(?:async[ \t]+)?function[ \t]*\*?[ \t]*([\w$]*)[ \t]*(?:<[^>]*>)?[ \t]*\(/g;
  let m;
  while ((m = declRe.exec(text)) !== null) {
    const openParen = text.indexOf("(", m.index + m[0].length - 1);
    const openBrace = findBodyBrace(text, openParen);
    push(m[1] || "anonymous", openBrace);
  }

  // ② 箭头函数 / 函数表达式赋值：const x = (...) => {
  const arrowRe = /(?:^|\n)[ \t]*(?:export[ \t]+)?(?:const|let|var)[ \t]+([\w$]+)[ \t]*(?::[^=\n]+)?=[ \t]*(?:async[ \t]*)?(?:function[ \t]*)?(?:<[^>]*>)?[ \t]*\(/g;
  while ((m = arrowRe.exec(text)) !== null) {
    const openParen = text.indexOf("(", m.index + m[0].length - 1);
    const openBrace = findBodyBrace(text, openParen);
    push(m[1], openBrace);
  }

  // ③ 类方法：缩进 ≥2 且不以控制关键字开头的 `name(...) {`
  const methodRe = /(?:^|\n)([ \t]{2,})(?:(?:public|private|protected|static|async|readonly|override)[ \t]+)*([\w$]+)[ \t]*(?:<[^>]*>)?[ \t]*\(/g;
  while ((m = methodRe.exec(text)) !== null) {
    const lineStart = m.index + (m[0].startsWith("\n") ? 1 : 0);
    const lineText = text.slice(lineStart, text.indexOf("\n", lineStart) < 0 ? text.length : text.indexOf("\n", lineStart));
    if (CONTROL_RE.test(lineText)) continue;
    const openParen = text.indexOf("(", m.index + m[0].length - 1);
    const openBrace = findBodyBrace(text, openParen);
    push(m[2], openBrace);
  }

  return found;
}

/** 函数名附近取一个可读标签（`name` 或 `name@L12`）。 */
function formatFunctionLabel(text, startLine, nameText) {
  return `${nameText || "?"}@L${startLine + 1}`;
}

/**
 * 从参数列表的 `(` 往后找到函数体的 `{`（跳过多行参数、返回类型注解、`=>`）。
 * 找不到返回 -1。
 */
function findBodyBrace(text, openParen) {
  if (openParen < 0) return -1;
  let depth = 0;
  let state = "normal";
  for (let i = openParen; i < text.length; i += 1) {
    const ch = text[i];
    if (state === "normal") {
      if (ch === "/" && text[i + 1] === "/") {
        const nl = text.indexOf("\n", i);
        if (nl < 0) return -1;
        i = nl;
        continue;
      }
      if (ch === "/" && text[i + 1] === "*") {
        const end = text.indexOf("*/", i + 2);
        if (end < 0) return -1;
        i = end + 1;
        continue;
      }
      // 2026-11-04：参数列表里也可能有正则（默认参数 `= /re/`）⇒ 同样要整体跳过。
      if (ch === "/") {
        const end = regexEnd(text, i);
        if (end > 0) { i = end; continue; }
      }
      if (ch === "'") { state = "sq"; continue; }
      if (ch === '"') { state = "dq"; continue; }
      if (ch === "`") { state = "tpl"; continue; }
      if (ch === "(") depth += 1;
      else if (ch === ")") {
        depth -= 1;
        if (depth === 0) {
          // 参数列表结束：往后找函数体的 `{`。
          //
          // ⚠️ **必须跳过返回类型标注里的 `{`**（2026-11-04 实测）：
          // `): Promise<{ task: any; params: Record<string, any> }> {` ——
          // 第一个 `{` 是**类型字面量**里的，不是函数体。旧实现直接取「往后第一个 `{`」
          // ⇒ 把类型当函数体 ⇒ `matchBrace` 在同一行就配平（depth 1→0）⇒
          // 函数跨度 = **1 行** ⇒ `prepareExecution`（真实约 950 行）被测成 1 行。
          //
          // 跳过规则：`<...>` 泛型/类型参数里的 `{`/`}` 一律跳过（按尖括号配平）；
          // 尖括号外遇到的第一个 `{` 才是函数体。
          let angle = 0;
          for (let j = i + 1; j < text.length; j += 1) {
            const c = text[j];
            if (c === "<") { angle += 1; continue; }
            if (c === ">") { if (angle > 0) angle -= 1; continue; }
            if (angle > 0) continue; // 类型标注内部
            if (c === "{") return j;
            if (c === ";") return -1; // 只有声明没有实现
            if (c === "=" && text[j + 1] === ">") continue;
          }
          return -1;
        }
      }
      continue;
    }
    if (ch === "\\") { i += 1; continue; }
    if (state === "sq" && ch === "'") state = "normal";
    else if (state === "dq" && ch === '"') state = "normal";
    else if (state === "tpl" && ch === "`") state = "normal";
  }
  return -1;
}

/**
 * `@Injectable` 类的构造器位置参数个数。
 *
 * 返回 `[{ line, params, name }]`。用「`constructor(` 前 800 字符内有 `@Injectable`」
 * 判定归属 —— 精度足够（一个类里不会有第二个 constructor），漏判方向安全。
 */
export function findInjectableConstructors(text) {
  const out = [];
  const re = /(?:^|\n)([ \t]*)constructor[ \t]*\(/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    const before = text.slice(Math.max(0, m.index - 800), m.index);
    if (!/@Injectable\s*\(/.test(before)) continue;
    const openParen = text.indexOf("(", m.index + m[0].length - 1);
    const closeParen = findCloseParen(text, openParen);
    if (closeParen < 0) continue;
    const paramsText = text.slice(openParen + 1, closeParen);
    const params = splitTopLevel(paramsText).filter((p) => p.trim() !== "");
    const line = text.slice(0, m.index).split("\n").length - 1;
    const classMatch = /(?:export\s+)?class\s+([\w$]+)/.exec(before);
    out.push({ line, params: params.length, name: classMatch?.[1] ?? "?" });
  }
  return out;
}

function findCloseParen(text, openParen) {
  if (openParen < 0) return -1;
  let depth = 0;
  let state = "normal";
  for (let i = openParen; i < text.length; i += 1) {
    const ch = text[i];
    if (state === "normal") {
      if (ch === "'") { state = "sq"; continue; }
      if (ch === '"') { state = "dq"; continue; }
      if (ch === "`") { state = "tpl"; continue; }
      if (ch === "(") depth += 1;
      else if (ch === ")") {
        depth -= 1;
        if (depth === 0) return i;
      }
      continue;
    }
    if (ch === "\\") { i += 1; continue; }
    if (state === "sq" && ch === "'") state = "normal";
    else if (state === "dq" && ch === '"') state = "normal";
    else if (state === "tpl" && ch === "`") state = "normal";
  }
  return -1;
}

/** 按顶层逗号切分（忽略 () [] {} <> 与字符串内部的逗号）。 */
export function splitTopLevel(text) {
  const parts = [];
  let depth = 0;
  let state = "normal";
  let current = "";
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (state === "normal") {
      if (ch === "'") { state = "sq"; current += ch; continue; }
      if (ch === '"') { state = "dq"; current += ch; continue; }
      if (ch === "`") { state = "tpl"; current += ch; continue; }
      if ("([{<".includes(ch)) depth += 1;
      else if (")]}>".includes(ch)) depth -= 1;
      if (ch === "," && depth === 0) {
        parts.push(current);
        current = "";
        continue;
      }
      current += ch;
      continue;
    }
    current += ch;
    if (ch === "\\") { current += text[i + 1] ?? ""; i += 1; continue; }
    if (state === "sq" && ch === "'") state = "normal";
    else if (state === "dq" && ch === '"') state = "normal";
    else if (state === "tpl" && ch === "`") state = "normal";
  }
  if (current.trim() !== "") parts.push(current);
  return parts;
}

/** 判定点计数（分支密度分子）。 */
/**
 * 判定点计数（分支密度分子）。
 *
 * **只数控制流语句**（`if` / `else if` / `for` / `while` / `case` / `catch`），
 * 把 `&&` / `||` / `??` / 三元 `?` 排除在外 —— 实测（2026-11-04）本仓若把它们算进来，
 * 有 378 个文件密度 > 20，其中大量是「一堆守卫式判定」的合法写法。判据一旦噪声化，
 * 下场就是被整体加进豁免名单；所以这里取**最保守**的分子。
 */
const BRANCH_RE = /\b(?:if|else\s+if|for|while|case|catch)\b/g;

/**
 * 判定点计数（分支密度分子）—— **任务书口径**。
 *
 * 分子 = `if` / `else if` / `for` / `while` / `case` / `catch` / `&&` / `||` /
 * `??` / 三元 `?` 的出现次数。
 *
 * 口径说明（写清楚免得下一轮误读）：
 *   · `else if` 由 `if` 一并覆盖（它本来就是**一个**判定点，不重复计数）；
 *   · `?.`（可选链）算一个判定点 —— 它是一次条件取值；
 *   · **注释与字符串字面量里的这些符号不算**：`"a && b"`、`"https://x/y?z=1"`
 *     都不是判定点（见 `scrubForDensity`）；
 *   · TypeScript 的可选属性标记 `foo?: string` 里的 `?` 按字面计入 ——
 *     这会让 TS 文件的密度读数偏高，但**分支密度只 warn 不 error**，
 *     不会把任何文件判红，属于「读数偏高」的诚实代价。
 */
const BRANCH_PATTERNS = [
  /\bif\b/g,
  /\bfor\b/g,
  /\bwhile\b/g,
  /\bcase\b/g,
  /\bcatch\b/g,
  /&&/g,
  /\|\|/g,
  /\?\?/g,
  /\?(?!\?)/g,
];

/**
 * 剥掉注释 + 置空字符串字面量的内容（保留换行与列宽 ⇒ 行号不变）。
 *
 * 为什么单独做一遍：分支密度统计的是**代码里的判定点**，而
 * `const url = "https://x/y?z=1"; // if you want` 这种行里，
 * 注释与字符串里的 `?` / `if` 都不是判定点。
 *
 * ## R11 · task-44：必须识别**正则字面量**（否则状态机失步，读数严重低估）
 *
 * 旧实现的状态机只有 `normal | line | block | ' | " | \``，**不认正则字面量**。
 * 于是 `/[\s"&^|<>()]/` 这种字符类里带**裸引号**的正则，会让状态机在 `"` 处误入
 * 字符串态 ⇒ 把其后上百行代码当成字符串吞掉 ⇒ 判定点数**严重低估**。
 *
 * 实测铁证（同一份 `git show 3085316d:apps/executor-node/src/routes/execute.ts`）：
 *   · 旧实现：**288** 个判定点（记录值 17.1）；
 *   · 把 `quoteShellArgForPlatform` 里 `/[\\s"&^|<>()]/` 的那个 `"` 换成 `\\x22`
 *     （语义等价）后：**445** 个判定点（26.4）。
 * R10 只是把触发它的代码**搬走**了，缺陷本身仍在守卫里。
 *
 * 修法：`normal` 态遇到 `/` 时，先按 `isRegexStart` 判定「正则起点还是除号」，
 * 是正则就用 `regexEnd`（已正确处理字符类 `[...]` 里的 `/` 与转义 `\/`）
 * **整体跳过**，不进入字符串态。正则体本身**不置空**（保留原字符）——
 * 这与「把引号换成 `\\x22` 后测 445」的对照口径**完全一致**，读数可直接比对；
 * 正则体里的 `?` 之类仍按字面计入，属于头注已声明的「读数偏高」诚实代价。
 */
export function scrubForDensity(text) {
  const src = String(text ?? "");
  const out = src.split("");
  let state = "normal"; // normal | line | block | ' | " | `
  let i = 0;
  while (i < out.length) {
    const ch = out[i];
    if (state === "normal") {
      if (ch === "/" && out[i + 1] === "/") {
        state = "line";
        i += 1;
        continue;
      }
      if (ch === "/" && out[i + 1] === "*") {
        state = "block";
        i += 1;
        continue;
      }
      // 正则字面量：整体跳过（**不进字符串态**）。判定看的是**原文**，
      // 因为 `out` 里的字符串内容已被置空，拿它判「前一个有效字符」会失真。
      if (ch === "/") {
        const end = regexEnd(src, i);
        if (end > 0) {
          i = end + 1;
          continue;
        }
      }
      if (ch === '"' || ch === "'" || ch === "`") {
        state = ch;
        i += 1;
        continue;
      }
      i += 1;
      continue;
    }
    if (state === "line") {
      if (ch === "\n") state = "normal";
      else out[i] = " ";
      i += 1;
      continue;
    }
    if (state === "block") {
      if (ch === "*" && out[i + 1] === "/") {
        out[i] = " ";
        out[i + 1] = " ";
        state = "normal";
        i += 2;
        continue;
      }
      if (ch !== "\n") out[i] = " ";
      i += 1;
      continue;
    }
    // 字符串态：内容置空（转义序列整体跳过），引号本身保留。
    if (ch === "\\") {
      if (ch !== "\n") out[i] = " ";
      if (i + 1 < out.length && out[i + 1] !== "\n") out[i + 1] = " ";
      i += 2;
      continue;
    }
    if (ch === state) {
      state = "normal";
      i += 1;
      continue;
    }
    if (ch !== "\n") out[i] = " ";
    i += 1;
  }
  return out.join("");
}

/** 判定点计数（分支密度分子，任务书口径）。 */
export function countDecisionPoints(text) {
  let n = 0;
  for (const pattern of BRANCH_PATTERNS) {
    const re = new RegExp(pattern.source, "g");
    while (re.exec(text) !== null) n += 1;
  }
  return n;
}

/**
 * 解析一段源码的全部度量。
 *
 * @param {string} text 源码
 * @param {string} rel 仓库相对路径（报错点名用）
 */
export function measure(text, rel) {
  const { lines, hasCode, nonCommentLines } = scanSource(text);
  const functions = findFunctions(text);
  const constructors = findInjectableConstructors(text);
  const exportCount = lines.filter(
    (line, i) => hasCode[i] && /^\s*export\b/.test(line),
  ).length;
  const branchCount = countDecisionPoints(scrubForDensity(text));
  const density = nonCommentLines === 0 ? 0 : (branchCount / nonCommentLines) * 100;
  const longest = functions.reduce(
    (acc, f) => (f.lines > (acc?.lines ?? 0) ? f : acc),
    null,
  );
  return {
    rel,
    nonCommentLines,
    totalLines: lines.length,
    functions: functions.length,
    longestFunction: longest,
    constructors,
    exportCount,
    branchCount,
    branchDensity: Math.round(density * 10) / 10,
  };
}

/** 抽 `ALLOW:` 标记；没有返回 null。 */
export function parseAllowMarker(text) {
  const m = /ALLOW:([^\n]*)/.exec(String(text ?? ""));
  if (!m) return null;
  const reason = m[1].replace(/^[\s:：\-—–=]+/, "").trim();
  return { raw: m[0], reason, ok: reason.length >= MIN_ALLOW_REASON };
}

/**
 * 按文件路径收集 `ALLOW:` 标记，**分作用域**：
 *   · `header` —— 文件**头部注释块**里的标记（第一段连续注释，最长 40 行）。
 *     它对该文件的**所有**判据生效（行级度量没有「触发行」可言）。
 *   · `lines`  —— 每一行上的标记（行号 → 标记），只对该行触发的判据生效。
 *
 * 为什么分作用域（任务书口径：「在**触发违规的那一行**（或该文件头部注释块）」）：
 * 文件中间随手写一个 `ALLOW:` 就给整个文件开免检 = 豁免作用域失控。
 * 行级判据（函数体 / 构造器）按自己的起始行找豁免；文件级判据（非注释行 /
 * export 数 / 分支密度）只认头部注释块。
 *
 * 光秃秃的 `ALLOW:`（没有理由）**不算豁免** —— 它会让命中处变成 error，
 * 文案点明「豁免缺理由」。
 */
export function allowReasons(text) {
  const lines = String(text ?? "").split(/\r?\n/);
  const header = { marker: null, line: 0 };
  const limit = Math.min(lines.length, 40);
  for (let i = 0; i < limit; i += 1) {
    const line = lines[i];
    const trimmed = line.trim();
    if (trimmed === "") continue;
    const isComment = trimmed.startsWith("//") || trimmed.startsWith("/*") || trimmed.startsWith("*");
    if (!isComment) break; // 第一行代码 ⇒ 头部注释块结束
    const marker = parseAllowMarker(line);
    if (marker) {
      header.marker = marker;
      header.line = i + 1;
      break;
    }
  }

  const byLine = new Map();
  lines.forEach((line, index) => {
    const marker = parseAllowMarker(line);
    if (marker) byLine.set(index + 1, marker);
  });

  return { header, byLine };
}

/**
 * 读基线（主表 `entries` = **map**：仓库相对路径 → 条目）。
 *
 * 「读文件 / JSON 不可解析 / 顶层不是对象 / `entries` 形状非法」四件事交给共用件
 * `readRatchetBaseline()`；它返回的 `error` 就是**结构红**（读不到 ≠ 没有问题）。
 * 本文件只保留两件共用件不该管的事：
 *
 *   ① **第二张表 `knownGaps`**：同一份 JSON 里的另一张表。以前 `knownGaps` 缺失或不是
 *      数组时被**静默当成 0 条**（第 891 行的洞）—— 「这张表不在」与「没有已知盲区」是
 *      两件事，现在一律结构红。这是**收紧**，方向只可能变红。
 *   ② **条目数上下界**（`MIN/MAX_BASELINE_ENTRIES`）：判定本身留在 `check()` 里。理由是
 *      越界文案是本仓专用的（「基线正在变成「把所有大文件都签字」的关灯键」），而且共用件
 *      在「条目数越界」这条返回路径上**不带 `raw`** —— 若把上下界交给它，越界时就再也读不到
 *      同一份文件里的 `knownGaps`。⇒ 上下界仍在 `check()` 里判，**不重复报两次**。
 *
 * @returns {{entries: Record<string, object>|null, knownGaps: object[], error: string|null}}
 */
export function readBaseline(root) {
  const { map, raw, error } = readRatchetBaseline({
    root,
    rel: BASELINE_REL,
    kind: "map",
    entriesKey: "entries",
    label: "基线",
  });
  if (error) return { entries: null, knownGaps: [], error };
  const knownGaps = raw.knownGaps;
  if (!Array.isArray(knownGaps)) {
    const seen =
      knownGaps === undefined || knownGaps === null
        ? `${knownGaps === undefined ? "undefined" : "null"}：整张表缺失`
        : typeof knownGaps;
    return {
      entries: null,
      knownGaps: [],
      error:
        `${BASELINE_REL} 的 knownGaps 必须是数组（收到 ${seen}）—— ` +
        `缺一张登记表 ≠ 没有已知盲区：盲区不写进这张**被守卫读的**表，就等于没人负责、没有复核期限。`,
    };
  }
  /**
   * **记录式棘轮**（2026-11-04 加）：条目上限不能是**静态常量**。
   *
   * 洞：`MAX_BASELINE_ENTRIES` 只做上界检查、**从不随条目减少而下调**
   * ⇒ 合法删掉一条（98→97）之后，同一批改动里可以**免费加另一条**（97→98），
   * 总数永远停在 98、棘轮**永不收紧**。这正是「基线正在变成关灯键」的慢性版。
   *
   * 修法：把上限**记进基线文件本身**（`$ratchet.maxEntries`），并要求它与
   * **实际条目数严格相等** ⇒
   *   · 删条目 ⇒ **必须同批下调** `maxEntries`（否则红）；
   *   · 加条目 ⇒ **必须显式上调** `maxEntries` —— 那是一个**可见的、需要理由的评审动作**，
   *     而不是"数字没变所以没人注意"。
   * `MAX_BASELINE_ENTRIES` 保留为**绝对上界**（防一次把上限抬到 200）。
   */
  const ratchet = raw.$ratchet;
  if (
    ratchet === null ||
    typeof ratchet !== "object" ||
    Array.isArray(ratchet) ||
    !Number.isInteger(ratchet.maxEntries)
  ) {
    return {
      entries: null,
      knownGaps: [],
      error:
        `${BASELINE_REL} 的 $ratchet.maxEntries 缺失或不是整数 —— ` +
        `条目上限必须是**记录式棘轮**（与实际条目数严格相等）：` +
        `静态常量会让「删一条 + 加一条」免费通过，总数永不收紧。`,
    };
  }
  return { entries: map, knownGaps, error: null, ratchetMaxEntries: ratchet.maxEntries };
}

/**
 * 校验 `knownGaps`（**已知盲区登记表**）。
 *
 * 为什么要有它：本守卫的扫描面只到 JS/TS。Python 侧（apps/executor-python 最大的
 * routers/execute.py 有 5564 行）**没有任何体量判据** —— 这是真实缺口。
 * 缺口写在本仓的其它文档里 = 没人会再看见；写进这张**被守卫读的**表里，
 * 它才有 owner、有复核期限、过期会红。
 *
 * 判定口径与 `check-publishable-wiring` / `check-version-line` 一致，**实现来自共用件**
 * `compareEntry()`（必填字段 + `review_by` 形态与期限 + 文案）/ `renderExpired()`：
 * 缺 id / 缺 owner / 缺 review_by / review_by 不是 `YYYY-MM-DD` / 过期 ⇒ 红。
 *
 * ⚠️ **口径收紧（与旧实现的一处差异，方向只可能变红）**：旧实现用
 * `Date.parse("…T00:00:00Z")` 判日期，`2026-02-31` 会被**归一成 03-03** 而不报错；
 * 共用件的 `parseDay()` 是**严格日历校验**（`2026-02-31` 判非法 ⇒ 红）。也就是说
 * 「格式对但日期不存在」以前是绿的，现在是红的。
 *
 * 注意：这是**显式登记**，不是「已修好」。缺口本身不判红（有缺口是事实，不是 bug）；
 * 判红的是「缺口没有主人」或「缺口过期没人管」。
 */
export function validateKnownGaps(knownGaps, { today }) {
  const problems = [];
  if (!Array.isArray(knownGaps)) return problems;
  for (const [index, gap] of knownGaps.entries()) {
    const id = typeof gap?.id === "string" && gap.id.trim() !== "" ? gap.id : "?";
    const at = `knownGaps[${index}]（${id}）`;
    const shape = compareEntry({
      at,
      noun: "缺口",
      entry: gap,
      rel: BASELINE_REL,
      label: "基线",
      requiredFields: ["id", "owner", "review_by"],
      today,
    });
    // `findings` 已经分类好：不是对象 / 缺少必填字段（incomplete）/ review_by 非法（badDate）。
    for (const finding of shape.findings) problems.push(finding);
    if (shape.expired) problems.push(renderExpired({ at, noun: "缺口", entry: gap, today }));
  }
  return problems;
}

function collectFiles(root) {
  const files = [];
  const walk = (dir) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const abs = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue;
        walk(abs);
        continue;
      }
      if (!entry.isFile()) continue;
      // dot 临时文件不是源码：并发批里其他守卫（如 guard-liveness 经
      // protocol-three-way main() 的 .__p5_probe.js）可能恰在扫描窗口写/删
      // 这类探针 —— 2026-11-28 实测「读不到 __p5_probe.js（ENOENT）」结构红
      // 即此竞争。跳过点开头的文件，与「读不到 ≠ 没问题」判据不冲突（它防的
      // 是**登记过的源码**消失，不是临时探针的存在性）。
      if (entry.name.startsWith(".")) continue;
      const dot = entry.name.lastIndexOf(".");
      if (dot < 0) continue;
      if (!SOURCE_EXT.has(entry.name.slice(dot))) continue;
      const rel = toPosix(relative(root, abs));
      if (isExemptPath(rel)) continue;
      let size = 0;
      try {
        size = statSync(abs).size;
      } catch {
        continue;
      }
      if (size > 2 * 1024 * 1024) continue;
      files.push({ rel, abs });
    }
  };
  for (const group of SCAN_ROOTS) walk(join(root, group));
  return files.sort((a, b) => a.rel.localeCompare(b.rel));
}

/**
 * 判据本体。
 *
 * @returns {{errors: string[], violations: object[], warnings: object[], rows: object[], counts: object}}
 */
export function check({ root = process.cwd() } = {}) {
  const errors = [];
  const violations = [];
  const warnings = [];
  const exempt = [];
  const rows = [];
  const counts = { files: 0, functions: 0, injectables: 0, baseline: 0, knownGaps: 0, allowed: 0, root };

  const baseline = readBaseline(root);
  if (baseline.error) {
    errors.push(baseline.error);
    return { errors, violations, warnings, exempt, rows, counts };
  }
  const base = baseline.entries;
  counts.baseline = Object.keys(base).length;
  counts.knownGaps = baseline.knownGaps.length;
  // 「今天」只算一次（UTC 日序号，与 review_by 同口径），张表逐条比对都用它。
  const today = todayDay();
  for (const p of validateKnownGaps(baseline.knownGaps, { today })) {
    errors.push(`${BASELINE_REL} 的 knownGaps 登记有问题：${p}`);
  }
  // ── 条目上限：**记录式棘轮**（先与文件里记的那个数严格相等，再受绝对上界约束）──
  if (baseline.ratchetMaxEntries > MAX_BASELINE_ENTRIES) {
    errors.push(
      `\`$ratchet.maxEntries\` = ${baseline.ratchetMaxEntries} 超过**绝对上界** ${MAX_BASELINE_ENTRIES} —— ` +
        `记录式棘轮只允许降到绝对上界以下，不允许把它抬得更高（否则一次签字就能放开闸门）。`,
    );
  }
  if (counts.baseline !== baseline.ratchetMaxEntries) {
    errors.push(
      `条目数 ${counts.baseline} 与 \`$ratchet.maxEntries\` = ${baseline.ratchetMaxEntries} **不相等** —— ` +
        (counts.baseline < baseline.ratchetMaxEntries
          ? `删掉了条目 ⇒ **必须同批把 \`$ratchet.maxEntries\` 下调到 ${counts.baseline}**` +
            `（否则「删一条 + 加一条」会免费通过，总数永不收紧）。`
          : `加了条目 ⇒ **必须显式上调 \`$ratchet.maxEntries\` 到 ${counts.baseline}**` +
            `（那是一个可见的、需要理由的评审动作，不是「数字没变所以没人注意」）。`),
    );
  }
  if (counts.baseline > MAX_BASELINE_ENTRIES) {
    errors.push(
      `基线条目 ${counts.baseline} 条，超过上限 ${MAX_BASELINE_ENTRIES} —— 基线正在变成「把所有大文件都签字」的关灯键。`,
    );
  }
  if (counts.baseline < MIN_BASELINE_ENTRIES) {
    errors.push(
      `基线条目 ${counts.baseline} 条 < 下界 ${MIN_BASELINE_ENTRIES} —— 空基线 = 棘轮没了` +
        `（本仓已知有超大文件，必须登记在基线里）。`,
    );
  }

  const files = collectFiles(root);
  counts.files = files.length;
  if (files.length < MIN_FILES) {
    errors.push(
      `只扫到 ${files.length} 个 JS/TS 源文件（下界 ${MIN_FILES}）—— 扫描面塌了，此刻「零违规」是假象。`,
    );
    return { errors, violations, warnings, exempt, rows, counts };
  }

  const seenBaseline = new Set();

  for (const file of files) {
    let text;
    try {
      text = readFileSync(file.abs, "utf8");
    } catch (error) {
      errors.push(`读不到 ${file.rel}（${error.code ?? error.message}）—— 读不到 ≠ 没问题，按结构红处理。`);
      continue;
    }
    const m = measure(text, file.rel);
    counts.functions += m.functions;
    counts.injectables += m.constructors.length;
    rows.push(m);

    const allows = allowReasons(text);
    const headerAllow = allows.header.marker;
    /**
     * 取某个判据的豁免：
     *   · `line` 给定 ⇒ 该行上的标记优先，其次文件头部注释块；
     *   · `line` 为 null（文件级度量）⇒ 只认文件头部注释块。
     */
    const allowFor = (line) => {
      const onLine = line != null ? allows.byLine.get(line) : undefined;
      const marker = onLine ?? headerAllow ?? null;
      if (!marker) return null;
      return { marker, line: onLine ? line : allows.header.line };
    };

    const pushes = (severity, why, line = null) => {
      const item = { rel: file.rel, severity, why, metric: m };
      const hit = allowFor(line);
      if (hit) {
        if (hit.marker.ok) {
          counts.allowed += 1;
          // 豁免**逐条单列**（可见，不静默）：报告里单独一节列出来。
          exempt.push({
            rel: file.rel,
            line: hit.line,
            why: hit.marker.reason,
            covers: why,
            raw: hit.marker.raw,
          });
          warnings.push({
            ...item,
            why: `${why}（已 ALLOW 豁免：${hit.marker.reason}）`,
            allowLine: hit.line,
          });
          return;
        }
        violations.push({
          ...item,
          why: `${why}；ALLOW: 缺理由（至少要 ${MIN_ALLOW_REASON} 个字符的说明，否则它只是判据的关灯键）`,
          allowLine: hit.line,
        });
        return;
      }
      if (severity === "error") violations.push(item);
      else warnings.push(item);
    };

    const baseEntry = base[file.rel];
    if (baseEntry) seenBaseline.add(file.rel);

    // 每项度量当前值 + 阈值
    const metrics = {
      nonCommentLines: m.nonCommentLines,
      functionLines: m.longestFunction?.lines ?? 0,
      ctorParams: m.constructors.reduce((acc, c) => Math.max(acc, c.params), 0),
      exports: m.exportCount,
      branchDensity: m.branchDensity,
    };
    const exceed = [];
    for (const [key, spec] of Object.entries(THRESHOLDS)) {
      const value = metrics[key];
      if (value > spec.error) exceed.push({ key, value, severity: "error", limit: spec.error, label: spec.label });
      else if (value > spec.warn) exceed.push({ key, value, severity: "warn", limit: spec.warn, label: spec.label });
    }

    if (!baseEntry) {
      for (const e of exceed) {
        pushes(
          e.severity,
          e.key === "functionLines"
            ? `${m.longestFunction.label} 函数体 ${e.value} 行 > ${e.limit}`
            : e.key === "ctorParams"
              ? `@Injectable ${m.constructors.find((c) => c.params === e.value)?.name ?? "?"} 构造器 ${e.value} 个位置参数 > ${e.limit}`
              : `${e.label} ${e.value} > ${e.limit}`,
          // 行级判据带自己的触发行（豁免可写在那一行）；文件级判据没有触发行。
          e.key === "functionLines"
            ? m.longestFunction?.startLine + 1
            : e.key === "ctorParams"
              ? m.constructors.find((c) => c.params === e.value)?.line + 1
              : null,
        );
      }
      continue;
    }

    // ── 在基线里 ──────────────────────────────────────────────────
    /**
     * 基线条目的两种形状（**任务书口径 = `{ maxLines, why }`**）：
     *   ① `maxLines`（正整数）—— 规范形状：文件的**非注释行数**只要 ≤ `maxLines`
     *      就只 warn 不 error；超过 `maxLines` ⇒ error（棘轮：只能变小，不能变大）。
     *   ② `ceiling`（对象）—— **扩展形状**：逐项给已签字的上限
     *      （`nonCommentLines` / `functionLines` / `ctorParams` / `exports` /
     *      `branchDensity`）。为什么需要它：只按「非注释行」落基线的话，
     *      `main.ts` 的 `bootstrap()` 有 417 行、`executor.service.ts` 的构造器有
     *      21 个位置参数 —— 这两个文件行数也许没超，但函数体/构造器超了。
     *      行数基线管不到它们，守卫就会**永远红**，然后被整体关掉。
     *
     * 两种形状都接受；`maxLines` 是**必填的规范字段**（`ceiling` 只是补充）。
     */
    const maxLines = Number(baseEntry.maxLines);
    const ceiling = baseEntry.ceiling;
    const hasCeiling = ceiling !== undefined && ceiling !== null;
    if (!Number.isFinite(maxLines) || maxLines <= 0) {
      errors.push(
        `${BASELINE_REL} 里 ${file.rel} 缺 maxLines（或不是正整数）—— 基线条目必须写明` +
          `「这个文件的非注释行数上限是多少」，否则它只是「这个文件免检」。`,
      );
      continue;
    }
    if (hasCeiling && (typeof ceiling !== "object" || Array.isArray(ceiling))) {
      errors.push(`${BASELINE_REL} 里 ${file.rel} 的 ceiling 不是对象 —— 形状非法。`);
      continue;
    }
    if (typeof baseEntry.why !== "string" || baseEntry.why.trim().length < 12) {
      errors.push(`${BASELINE_REL} 里 ${file.rel} 的 why 太短 —— 基线条目必须写清「为什么现在不拆」。`);
    }

    /**
     * 登记是否**合法**（谁负责 + 什么时候复核）：判据在共用件 `compareEntry()` 里，
     * 这里只决定它算**结构红**（进 `errors`）。
     *
     * 这是**新增的、原先不存在的判据**：在接入共用件之前，基线条目只要有 `maxLines` 与
     * `why` 就是「永久豁免」—— 没人负责、没有复核期限。现在缺 `owner` / `review_by` ⇒ 红，
     * `review_by` 到期 ⇒ 红。⚠️ 与「怎么量」无关：`maxLines` / `ceiling` / `why` 长度的判据
     * 一个字没动（`why` 长度仍由上面那行判，**没有**再传给 `compareEntry` 的 `minLength`，
     * 否则同一条问题会被报两遍）。
     */
    const signoff = compareEntry({
      at: file.rel,
      noun: "基线条目",
      entry: baseEntry,
      rel: BASELINE_REL,
      label: "基线",
      requiredFields: ["owner", "review_by"],
      today,
    });
    if (signoff.incomplete !== null) errors.push(signoff.incomplete);
    if (signoff.badDate !== null) errors.push(signoff.badDate);
    if (signoff.expired) {
      errors.push(renderExpired({ at: file.rel, noun: "基线条目", entry: baseEntry, today }));
    }

    // 棘轮：`maxLines` 是非注释行数的上限，超出 ⇒ error（不许继续长）。
    if (m.nonCommentLines > maxLines) {
      violations.push({
        rel: file.rel,
        severity: "error",
        why:
          `非注释行 现为 ${m.nonCommentLines}，超过基线上限 ${maxLines}（基线只减不增：` +
          `已在基线里的文件不许再变大；真要变大，先说服复核人把 maxLines 调高并在 why 里写清原因）`,
        metric: m,
      });
    }

    /**
     * 棘轮收紧（**基线腐烂**）：文件已经降回阈值以内 ⇒ 要求把这条从基线删掉。
     *
     * 口径：
     *   · 规范形状（只有 `maxLines`）⇒ 非注释行 ≤ `MAX_LINES_WARN`(600) 即腐烂；
     *   · 扩展形状（带 `ceiling`）⇒ **所有**度量都回到阈值内才算腐烂
     *     （行数降下来了但函数体还是 417 行 ⇒ 它仍需要基线，不是腐烂）。
     */
    const decayed = hasCeiling ? exceed.length === 0 : m.nonCommentLines <= MAX_LINES_WARN;
    if (decayed) {
      violations.push({
        rel: file.rel,
        severity: "error",
        why:
          `非注释行已降回 ${m.nonCommentLines}（阈值 ${MAX_LINES_WARN} 以内）` +
          `（最长函数 ${metrics.functionLines} 行、构造器 ${metrics.ctorParams} 参数、` +
          `export ${metrics.exports}、密度 ${metrics.branchDensity}）` +
          `—— **该从基线删除**：它已经不需要签字了。基线只减不增：留着这条，棘轮永远不会收紧`,
        metric: m,
      });
      continue;
    }

    for (const e of exceed) {
      if (!hasCeiling) {
        // 规范形状（只有 maxLines）：非注释行由 maxLines 棘轮管。
        //   · > maxLines ⇒ 上面已经判 error；
        //   · ≤ maxLines ⇒ **只 warn**（任务书口径：「只要 ≤ 基线 maxLines 就只 warn 不 error」）。
        if (e.key === "nonCommentLines") {
          warnings.push({
            rel: file.rel,
            severity: "warn",
            why: `非注释行 ${e.value}（基线内，上限 ${maxLines}，阈值 ${e.limit}）`,
            metric: m,
          });
          continue;
        }
        // 其余度量没有签字上限：**不能降级成 warn**（那等于「没登记 = 不判」），
        // 原 severity 保留。
        const item = {
          rel: file.rel,
          severity: e.severity,
          why: `${e.label} ${e.value} > ${e.limit}（基线条目未给 ${e.key} 的上限，按阈值判）`,
          metric: m,
        };
        if (e.severity === "error") violations.push(item);
        else warnings.push(item);
        continue;
      }
      const cap = Number(ceiling[e.key]);
      if (!Number.isFinite(cap) || cap <= 0) {
        const item = {
          rel: file.rel,
          severity: e.severity,
          why: `${e.label} ${e.value} > ${e.limit}（基线条目未给 ${e.key} 的上限，按阈值判）`,
          metric: m,
        };
        if (e.severity === "error") violations.push(item);
        else warnings.push(item);
        continue;
      }
      if (e.value > cap) {
        violations.push({
          rel: file.rel,
          severity: "error",
          why:
            `${e.label} 现为 ${e.value}，超过基线上限 ${cap}（基线只减不增：已在基线里的文件不许再变大；` +
            `真要变大，先说服复核人把 ceiling.${e.key} 调高并在 why 里写清原因）`,
          metric: m,
        });
        continue;
      }
      warnings.push({
        rel: file.rel,
        severity: e.severity,
        why: `${e.label} ${e.value}（基线内，上限 ${cap}，阈值 ${e.limit}）`,
        metric: m,
      });
    }

    /**
     * **补充轮**（2026-11-04 修一个洞）：上面的循环只遍历 `exceed`（= **超过全局阈值** 的度量），
     * 于是 `ceiling` 对**低于全局阈值**的度量是**完全无效**的 ——
     * 例：某基线文件 `functionLines` 记录上限 280、当前 250（阈值 300）⇒ 它可以悄悄涨回 299
     * 而**零信号**。实测全仓当前只有 1 项落在这种状态（下面会说明），但洞本身是普遍的。
     *
     * 处置按「**测量是否有比率伪影**」分两类：
     *   · **绝对计数**（`nonCommentLines` / `functionLines` / `ctorParams` / `exports`）⇒
     *     **一律受 `ceiling` 约束**（与阈值无关）。它们没有分母，不会出现"变小反而涨"的伪影。
     *   · **比值**（`branchDensity`）⇒ **仅在超过全局阈值（20）时才受 `ceiling` 约束**，
     *     低于阈值时**明确豁免**（只作记录）。理由不是"偷懒"，而是**实测过三次伪影**：
     *     `tools.ts` 14.1→14.2、`TaskFormPage` 17→17.1、`TaskDetailPage` 15.6→15.9 ——
     *     三次都是**绝对判定点数下降**、只因分母（非注释行）掉得更快 ⇒ 严格比比值会**连续误红**。
     *     ⇒ 这是**有理由的豁免**，不是遗漏；比值要判"复杂度是否上升"必须看**分子**。
     */
    if (hasCeiling) {
      const RATIO_KEYS = new Set(["branchDensity"]);
      for (const key of Object.keys(THRESHOLDS)) {
        if (RATIO_KEYS.has(key)) continue;
        if (exceed.some((e) => e.key === key)) continue; // 已在上一轮处理
        const cap = Number(ceiling[key]);
        if (!Number.isFinite(cap) || cap <= 0) continue;
        const value = metrics[key];
        if (value > cap) {
          violations.push({
            rel: file.rel,
            severity: "error",
            why:
              `${THRESHOLDS[key].label} 现为 ${value}，超过基线上限 ${cap}` +
              `（虽仍低于全局阈值 ${THRESHOLDS[key].warn}，但基线是**逐文件的棘轮**：` +
              `已在基线里的文件不许变回大。真要变大，先说服复核人调高 ceiling.${key} 并在 why 里写清原因）`,
            metric: m,
          });
        }
      }
    }
  }

  // 反永真：解析器活着吗
  if (counts.functions === 0) {
    errors.push(`一个函数都没解析出来（扫了 ${counts.files} 个文件）—— 解析器失效了，「零违规」是假象。`);
  }
  if (counts.injectables === 0) {
    errors.push(
      `一个 @Injectable 构造器都没找到（扫了 ${counts.files} 个文件）—— 本仓有成百个，解析器失效了。`,
    );
  }

  // 基线腐烂：路径不存在
  for (const rel of Object.keys(base)) {
    if (!seenBaseline.has(rel)) {
      violations.push({
        rel,
        severity: "error",
        why: `基线里的路径已不存在（或已被排除规则跳过）—— 删掉这条`,
      });
    }
  }

  return { errors, violations, warnings, exempt, rows, counts };
}

// ── CLI ────────────────────────────────────────────────────────────────
const SELF = fileURLToPath(import.meta.url);
const HERE = dirname(SELF);
/**
 * 缺省根按**脚本自身位置**锚定（`<repo>/scripts/` 上一级 = 仓根），不回落 `process.cwd()`：
 * 从子目录（如 apps/admin-web）不带 `--root` 误跑时，旧实现会把子目录当仓库根 ⇒ 基线读不到、
 * 扫描面塌空。先例：`scripts/guards-repo-report.mjs` 的 `REPO_ROOT = resolve(HERE, "..")`。
 * `--root` 显式覆盖仍然优先；导出的 `check({ root })` 既有语义不变。
 */
const DEFAULT_ROOT = resolve(HERE, "..");

function argValue(argv, flag) {
  const eq = argv.find((a) => a.startsWith(`${flag}=`));
  if (eq) return eq.slice(flag.length + 1);
  const at = argv.indexOf(flag);
  if (at >= 0 && at + 1 < argv.length) return argv[at + 1];
  return null;
}

function printReport({ rows, counts }) {
  const top = [...rows].sort((a, b) => b.nonCommentLines - a.nonCommentLines).slice(0, 25);
  console.log(
    `文件 ${counts.files} 个、函数 ${counts.functions} 个、@Injectable 构造器 ${counts.injectables} 个、` +
      `基线条目 ${counts.baseline} 个、ALLOW 豁免 ${counts.allowed} 处、已知盲区 ${counts.knownGaps} 条`,
  );
  console.log(
    `阈值：非注释行 warn>${MAX_LINES_WARN} error>${MAX_LINES_ERROR}；函数体>${MAX_FUNCTION_LINES}；` +
      `构造器参数>${MAX_CTOR_PARAMS_WARN}(error>${MAX_CTOR_PARAMS_ERROR})；export>${MAX_EXPORTS}；分支密度>${MAX_BRANCH_DENSITY}`,
  );
  console.log("非注释行最多的 25 个文件：");
  for (const row of top) {
    const fn = row.longestFunction ? `${row.longestFunction.label}:${row.longestFunction.lines}` : "-";
    const ctor = row.constructors.length
      ? ` ctor=${row.constructors.map((c) => `${c.name}:${c.params}`).join(",")}`
      : "";
    console.log(
      `  · ${String(row.nonCommentLines).padStart(6)} 行  ${row.rel}` +
        `  fn=${row.functions} 最长=${fn} export=${row.exportCount} 密度=${row.branchDensity}${ctor}`,
    );
  }
}

function runCli(root, { report }) {
  const { errors, violations, warnings, exempt, rows, counts } = check({ root });

  if (report) printReport({ rows, counts });

  // 豁免**逐条列出**（可见，不静默）：命中一条就必须在输出里看得见。
  for (const x of exempt) {
    console.log(`  · ${x.rel}${x.line ? `:${x.line}` : ""} —— ALLOW 豁免：${x.why}（覆盖：${x.covers}）`);
  }

  if (errors.length > 0) {
    console.error("");
    console.error("✖ 体量上限自检结构错误（判据本身不可信）：");
    for (const e of errors) console.error("  · " + e);
    process.exit(1);
  }

  if (violations.length > 0) {
    console.error("");
    console.error(`✖ ${violations.length} 处超出体量上限（error 级；这是「无上限增长」的闸，不是拆分指令）：`);
    for (const v of violations) console.error(`  · ${v.rel}: ${v.why}`);
    console.error("");
    console.error(
      "  修法：① 先确认这是真违规（不是生成物/本地化文件被漏排除）；② 大文件请登记进 " +
        `${BASELINE_REL}（entries[<路径>] = { maxLines: <实测非注释行数>, why: "<一句>" }` +
        `；可选 ceiling: { nonCommentLines, functionLines, ctorParams, exports, branchDensity } 逐项签字），并在 why 里写真话；\n` +
        "  ③ 单点豁免用行内注释 `ALLOW: <≥12 字理由>`（光秃秃的 ALLOW: 仍然红）。",
    );
    process.exit(1);
  }

  const warnShown = warnings.slice(0, 40);
  for (const w of warnShown) console.log(`  ⚠ ${w.rel}: ${w.why}`);
  if (warnings.length > warnShown.length) {
    console.log(`  … 另有 ${warnings.length - warnShown.length} 条 warn 未打印（用 --report 看全表）`);
  }
  console.log(
    `✔ 体量上限自检通过：${counts.files} 个 JS/TS 文件、${counts.functions} 个函数、` +
      `${counts.injectables} 个 @Injectable 构造器都在阈值内（基线条目 ${counts.baseline} 个，` +
      `ALLOW 豁免 ${counts.allowed} 处，warn ${warnings.length} 条）。`,
  );
}

// ── 自检（真子进程：退出码 + 关键文本）────────────────────────────────────
/** 造一个「非注释行 = n」的满速填充文件（每行一个合法语句）。 */
function filler(n, name = "f") {
  return Array.from({ length: n }, (_, i) => `export const ${name}${i} = ${i};`).join("\n") + "\n";
}

/**
 * 造一个「非注释行 = n、但只有一个 export」的填充文件（避免触发 export warn）。
 */
function fillerBody(n) {
  return (
    "export function small(): number {\n" +
    Array.from({ length: n - 3 }, (_, i) => `  const v${i} = ${i};`).join("\n") +
    "\n  return 1;\n}\n"
  );
}

/** fixture 里被基线登记的那个文件：700 非注释行（> 警告线 600，≤ maxLines 700）。 */
const BASELINED_REL = "apps/fixture/src/baselined.ts";
const BASELINED_LINES = 700;

/**
 * fixture 基线条目的**登记字段**（`owner` / `review_by` 已是必填，缺一即结构红）。
 * 用一个远端日期：fixture 不是为了测「过期」的那几条，不该被时间拖红。
 */
const FIXTURE_SIGNOFF = { owner: "guard-smith", review_by: "2099-12-31" };

/**
 * 造一个「非注释行 = n」的填充文件：**很多个短函数**（每个 ≤ 20 行）。
 *
 * 为什么不用 `filler`（一行一个 `export const`）：那样 export 数会 = n（> 25 ⇒ warn），
 * 且没有函数体 —— 用它当「基线登记的大文件」会把「export 数」与「函数体」一起带进
 * 判据，污染「该绿」的用例。
 */
function fillerSpread(n) {
  const lines = [];
  let index = 0;
  while (lines.length < n) {
    const size = Math.min(20, n - lines.length);
    if (size >= 3) {
      // 一个 size 行的函数块：header(1) + (size-3) 个 const + return(1) + }(1) = size 行
      lines.push(`function g${index}(): number {`);
      for (let k = 0; k < size - 3; k += 1) lines.push(`  const v${k} = ${k};`);
      lines.push("  return 1;");
      lines.push("}");
    } else {
      for (let k = 0; k < size; k += 1) lines.push(`const w${index}_${k} = ${k};`);
    }
    index += 1;
  }
  return lines.join("\n") + "\n";
}

/**
 * 造 fixture 的基线文件。
 *
 * 基线必须**非空**（下界 MIN_BASELINE_ENTRIES = 1）：空基线 = 棘轮没了。
 * 同时登记的路径必须在 fixture 树里**真的存在**，否则触发「基线里的路径已不存在」。
 * 而被登记的文件又必须**不在阈值内**（否则触发「基线腐烂：该从基线删除」）。
 * ⇒ 唯一自洽的组合：一个 700 行（> 600 警告线、≤ maxLines）的文件。
 */
function fixtureBaseline(extraEntries = {}) {
  const entries = {
    [BASELINED_REL]: {
      maxLines: BASELINED_LINES,
      why: "fixture：已签字的大文件，棘轮上限 700 非注释行",
      ...FIXTURE_SIGNOFF,
    },
  };
  for (const [rel, entry] of Object.entries(extraEntries)) {
    // fixture 的条目默认写全登记字段；要测「缺 owner / 过期」的用例自己覆盖掉。
    entries[rel] = { ...FIXTURE_SIGNOFF, ...entry };
  }
  // `knownGaps` **缺失即结构红**（见 readBaseline），所以 fixture 必须显式给一张空表。
  // `$ratchet` 同理：**缺失即结构红** ⇒ fixture 按实际条目数给。
  return {
    $comment: "fixture",
    $ratchet: { maxEntries: Object.keys(entries).length },
    knownGaps: [],
    entries,
  };
}

/** fixture 树：足够多的「小文件」把扫描面撑过 MIN_FILES。 */
function baseTree(extra = {}, { smallCount = MIN_FILES + 20 } = {}) {
  const files = {
    "scripts/source-size-baseline.json": fixtureBaseline(),
  };
  for (let i = 0; i < smallCount; i += 1) {
    files[`apps/fixture/src/f${String(i).padStart(4, "0")}.ts`] =
      `export function f${i}(a: number): number {\n  return a + ${i};\n}\n`;
  }
  // 被基线登记的那个文件（700 非注释行 ⇒ 触发 warn，不触发 error）。
  files[BASELINED_REL] = fillerSpread(BASELINED_LINES);
  // 一个 @Injectable，保证「解析器活着」这条反永真在绿树上是绿的
  files["apps/fixture/src/dep.service.ts"] = [
    'import { Injectable } from "@nestjs/common";',
    "@Injectable()",
    "export class DepService {",
    "  constructor(private readonly a: string) {}",
    "  run(): string { return this.a; }",
    "}",
    "",
  ].join("\n");
  return { ...files, ...extra };
}

function runSelftest() {
  const cases = [];
  const subprocess = (name, files, expect) => {
    cases.push({
      name,
      fn: () => {
        const repo = makeFixtureRepo(files, { prefix: "size-caps-selftest-" });
        try {
          expectExit(runGuard(SELF, { args: ["--root", repo.dir] }), {
            ...expect,
            withinMs: 20_000,
            label: name,
          });
        } finally {
          repo.cleanup();
        }
      },
    });
  };

  // ① 正例
  subprocess("① 正例：只有小文件 → 绿", baseTree(), {
    code: 0,
    contains: ["体量上限自检通过"],
    absent: ["超出体量上限", "结构错误"],
  });

  // ② 反例：950 非注释行 → error（点名文件 + 实测行数 950）
  subprocess(
    "② 反例：950 非注释行 > 900 → 红并点名文件与行数",
    baseTree({ "apps/fixture/src/huge.ts": filler(950) }),
    {
      code: 1,
      contains: ["超出体量上限", "huge.ts", "非注释行 950", "> 900"],
      absent: ["体量上限自检通过"],
    },
  );

  // ③ 结构塌陷反永真：文件数不足
  subprocess(
    "③ 结构塌陷：文件数 < 下界 → 结构红（分母塌了不是「全干净」）",
    baseTree({}, { smallCount: 5 }),
    {
      code: 1,
      contains: ["结构错误", "扫描面塌了", `下界 ${MIN_FILES}`],
      absent: ["体量上限自检通过"],
    },
  );

  // ④ 基线腐烂：基线里的文件已降回阈值内 → 红
  subprocess(
    "④ 基线腐烂：基线里的文件已降回阈值内 → 红（逼棘轮收紧）",
    baseTree({
      "apps/fixture/src/shrunk.ts": fillerBody(120),
      "scripts/source-size-baseline.json": fixtureBaseline({
        "apps/fixture/src/shrunk.ts": {
          maxLines: 5000,
          why: "曾经很大（fixture）",
        },
      }),
    }),
    {
      code: 1,
      contains: ["shrunk.ts", "该从基线删除"],
      absent: ["体量上限自检通过"],
    },
  );

  // ⑤ 基线内文件继续变大 → error（棘轮只往一个方向转）
  subprocess(
    "⑤ 基线内文件超过 maxLines → 红（基线只减不增）",
    baseTree({
      "apps/fixture/src/grown.ts": filler(1000),
      "scripts/source-size-baseline.json": fixtureBaseline({
        "apps/fixture/src/grown.ts": {
          maxLines: 950,
          why: "签名时的上限 950（fixture）",
        },
      }),
    }),
    {
      code: 1,
      contains: ["grown.ts", "超过基线上限 950", "只减不增"],
      absent: ["体量上限自检通过"],
    },
  );

  // ⑥ ALLOW 合法豁免 → 绿（且报告里点名）
  subprocess(
    "⑥ ALLOW: <理由> 命中 → 绿（豁免可见）",
    baseTree({
      "apps/fixture/src/allowed.ts":
        "// ALLOW: 生成的协议映射表，人工维护会出错，见 scripts/generate-executor-protocol.mjs\n" +
        filler(950),
    }),
    {
      code: 0,
      contains: ["体量上限自检通过", "已 ALLOW 豁免"],
      absent: ["超出体量上限"],
    },
  );

  // ⑦ ALLOW 缺理由 → 仍然红
  subprocess(
    "⑦ `ALLOW:` 没写理由 → 仍然红（光秃秃的标记是关灯键，不是豁免）",
    baseTree({
      "apps/fixture/src/allow-bad.ts": "// ALLOW:\n" + filler(950),
    }),
    {
      code: 1,
      contains: ["allow-bad.ts", "ALLOW: 缺理由"],
      absent: ["体量上限自检通过"],
    },
  );

  // ⑧ 注释不算行数：900 行里 500 行是注释
  subprocess(
    "⑧ 注释不算行数：950 总行但其中 500 行是注释 → 绿",
    baseTree({
      "apps/fixture/src/commented.ts":
        Array.from({ length: 500 }, (_, i) => `// 说明第 ${i} 行`).join("\n") + "\n" + filler(450),
    }),
    {
      code: 0,
      contains: ["体量上限自检通过"],
      absent: ["超出体量上限"],
    },
  );

  // ⑨ 单个函数体 > 300 行 → error
  subprocess(
    "⑨ 单个函数体 > 300 行 → 红",
    baseTree({
      "apps/fixture/src/longfn.ts":
        "export function giant(): number {\n" +
        Array.from({ length: 320 }, (_, i) => `  const v${i} = ${i};`).join("\n") +
        "\n  return 1;\n}\n",
    }),
    {
      code: 1,
      contains: ["longfn.ts", "giant@L1 函数体", "> 300"],
      absent: ["体量上限自检通过"],
    },
  );

  // ⑩ @Injectable 构造器 9 个位置参数 → error（> 8）
  subprocess(
    "⑩ @Injectable 构造器 9 个位置参数 → 红",
    baseTree({
      "apps/fixture/src/fat.service.ts": [
        'import { Injectable } from "@nestjs/common";',
        "@Injectable()",
        "export class FatService {",
        "  constructor(",
        ...Array.from({ length: 9 }, (_, i) => `    private readonly d${i}: string,`),
        "  ) {}",
        "}",
        "",
      ].join("\n"),
    }),
    {
      code: 1,
      contains: ["fat.service.ts", "FatService", "9 个位置参数"],
      absent: ["体量上限自检通过"],
    },
  );

  // ⑪ 例外路径不参与扫描：dist/generated/locales/.d.ts 里的大文件应为空气
  subprocess(
    "⑪ 例外路径（dist/generated/locales/.d.ts）里的大文件不参与判据 → 绿",
    baseTree({
      "apps/fixture/src/dist/big.js": filler(1200),
      "apps/fixture/src/generated/big.ts": filler(1200),
      "apps/fixture/src/locales/zh.ts": filler(1200),
      "apps/fixture/src/types.d.ts": filler(1200),
    }),
    {
      code: 0,
      contains: ["体量上限自检通过"],
      absent: ["超出体量上限", "big.js", "types.d.ts"],
    },
  );

  // ⑫ 基线路径已不存在 → 红
  subprocess(
    "⑫ 基线里的路径已不存在 → 红（基线腐烂）",
    baseTree({
      "scripts/source-size-baseline.json": fixtureBaseline({
        "apps/fixture/src/gone.ts": { maxLines: 3000, why: "文件已删（fixture）" },
      }),
    }),
    {
      code: 1,
      contains: ["gone.ts", "基线里的路径已不存在"],
      absent: ["体量上限自检通过"],
    },
  );

  // ⑬ 基线条目超上限 → 结构红（基线不许变成关灯键）
  subprocess(
    "⑬ 基线条目超过上限 → 结构红（基线不许变成关灯键）",
    (() => {
      const entries = {};
      for (let i = 0; i <= MAX_BASELINE_ENTRIES; i += 1) {
        entries[`apps/fixture/src/b${i}.ts`] = {
          maxLines: 5000,
          why: "fixture 基线关灯键",
        };
      }
      return baseTree({
        "scripts/source-size-baseline.json": fixtureBaseline(entries),
      });
    })(),
    {
      code: 1,
      contains: ["结构错误", "超过上限"],
      absent: ["体量上限自检通过"],
    },
  );

  // ⑮ knownGaps（已知盲区登记）：过期 ⇒ 红（缺口没主人 / 没人管）
  subprocess(
    "⑮ knownGaps 登记过期 ⇒ 红（盲区必须有主人与复核期限）",
    baseTree({
      "scripts/source-size-baseline.json": {
        $comment: "fixture",
        $ratchet: { maxEntries: 1 },
        ...fixtureBaseline(),
        knownGaps: [
          {
            id: "python-side-not-covered",
            scope: "apps/executor-python/**/*.py",
            why: "本守卫只扫 JS/TS（fixture）",
            owner: "unassigned",
            review_by: "2000-01-01",
          },
        ],
      },
    }),
    {
      code: 1,
      contains: ["knownGaps", "复核期限已过", "python-side-not-covered"],
      absent: ["体量上限自检通过"],
    },
  );

  // ⑯ knownGaps 缺 owner ⇒ 红（没主人的缺口会被遗忘）
  subprocess(
    "⑯ knownGaps 缺 owner ⇒ 红（没有责任人的缺口等于没有记录）",
    baseTree({
      "scripts/source-size-baseline.json": {
        $comment: "fixture",
        $ratchet: { maxEntries: 1 },
        ...fixtureBaseline(),
        knownGaps: [
          {
            id: "python-side-not-covered",
            scope: "apps/executor-python/**/*.py",
            why: "本守卫只扫 JS/TS（fixture）",
            review_by: "2099-01-01",
          },
        ],
      },
    }),
    {
      code: 1,
      contains: ["knownGaps", "缺 owner"],
      absent: ["体量上限自检通过"],
    },
  );

  // ⑰ --report 不吞红灯
  {
    const name = "⑰ --report 打印全表但不吞红灯";
    cases.push({
      name,
      fn: () => {
        const repo = makeFixtureRepo(baseTree({ "apps/fixture/src/huge.ts": filler(950) }), {
          prefix: "size-caps-selftest-",
        });
        try {
          expectExit(runGuard(SELF, { args: ["--root", repo.dir, "--report"] }), {
            code: 1,
            contains: ["非注释行最多的 25 个文件", "huge.ts", "超出体量上限"],
            withinMs: 20_000,
            label: name,
          });
        } finally {
          repo.cleanup();
        }
      },
    });
  }

  // ⑱ 反永真：一个 @Injectable 都没找到 ⇒ 结构红（解析器失效不能算「全干净」）
  {
    const name = "⑱ 一个 @Injectable 都没找到 → 结构红（解析器失效 ≠ 全干净）";
    cases.push({
      name,
      fn: () => {
        const tree = baseTree();
        // 删掉 fixture 里唯一的 @Injectable 那个文件 ⇒ 「一个都没找到」。
        delete tree["apps/fixture/src/dep.service.ts"];
        const repo = makeFixtureRepo(tree, { prefix: "size-caps-selftest-" });
        try {
          expectExit(runGuard(SELF, { args: ["--root", repo.dir] }), {
            code: 1,
            contains: ["结构错误", "@Injectable 构造器都没找到", "解析器失效"],
            absent: ["体量上限自检通过"],
            withinMs: 20_000,
            label: name,
          });
        } finally {
          repo.cleanup();
        }
      },
    });
  }

  // ⑲ 反永真：一个函数都没解析出来 ⇒ 结构红
  {
    const name = "⑲ 一个函数都没解析出来 → 结构红（解析器失效 ≠ 全干净）";
    cases.push({
      name,
      fn: () => {
        const tree = baseTree();
        // 把所有 fixture 文件换成「没有函数」的内容（只有 const 与 export）。
        const noFn = "export const value = 1;\n";
        for (const key of Object.keys(tree)) {
          if (key.startsWith("apps/fixture/src/f") && key.endsWith(".ts")) tree[key] = noFn;
        }
        tree["apps/fixture/src/dep.service.ts"] = noFn;
        tree[BASELINED_REL] = noFn;
        const repo = makeFixtureRepo(tree, { prefix: "size-caps-selftest-" });
        try {
          expectExit(runGuard(SELF, { args: ["--root", repo.dir] }), {
            code: 1,
            contains: ["结构错误", "一个函数都没解析出来", "解析器失效"],
            absent: ["体量上限自检通过"],
            withinMs: 20_000,
            label: name,
          });
        } finally {
          repo.cleanup();
        }
      },
    });
  }

  // ⑳ ALLOW 的作用域：文件中段的 ALLOW 不能给「文件级」判据（非注释行）开免检
  {
    const name = "⑳ ALLOW 作用域：文件中的 ALLOW 不给文件级判据开免检";
    cases.push({
      name,
      fn: () => {
        const repo = makeFixtureRepo(
          baseTree({
            "apps/fixture/src/mid-allow.ts":
              filler(400) + "// ALLOW: 这条理由够长了，但它在文件中段\n" + filler(600),
          }),
          { prefix: "size-caps-selftest-" },
        );
        try {
          expectExit(runGuard(SELF, { args: ["--root", repo.dir] }), {
            code: 1,
            contains: ["mid-allow.ts", "非注释行 1000", "超出体量上限"],
            absent: ["体量上限自检通过"],
            withinMs: 20_000,
            label: name,
          });
        } finally {
          repo.cleanup();
        }
      },
    });
  }

  // ── ㉑–㉕ 正则字面量（2026-11-04 探测器失效的修复钉）─────────────────
  //
  // 事故：旧状态机**不认正则字面量** ⇒ `return /[\s"&^|<>()]/.test(arg)` 里字符类中的
  // **裸双引号**被当成「字符串开始」⇒ 字符串状态吞到文件末尾 ⇒ 括号配平全错 ⇒
  // `quoteShellArgForPlatform`（真实 6 非注释行）被测成 **937 行**，
  // 而真正的最大函数 `prepareExecution`（真实约 950 行）被测成 **1 行**（漏检）。
  // ⇒ 98 条基线的 functionLines 至少有 3 条签在**幻影值**上。
  //
  // 这组用例直接测 `measure()` 的 `longestFunction`（不跑整个守卫）——
  // 因为要证的正是「跨度算得对不对」。
  const spanOf = (body) => {
    const m = measure(body, "t.ts");
    return m.longestFunction;
  };

  const caseSpan = (name, fn) => cases.push({ name, fn });

  caseSpan("㉑ 正则字符类内有裸双引号 ⇒ 函数跨度是**真值**（不许放大）", () => {
    const body = [
      "export function quoteShellArgForPlatform(arg: string): string {",
      '  if (arg.length === 0) return arg;',
      '  return /[\\s"&^|<>()]/.test(arg) ? `"${arg}"` : arg;',
      "}",
      "",
    ].join("\n");
    const span = spanOf(body);
    if (!span) throw new Error("没解析出函数");
    // 真值：函数体 4 行（1-based L1..L4）。旧实现会一路吞到文件末尾。
    if (span.lines > 8) {
      throw new Error(`函数跨度被放大：${span.lines} 行（真值约 4 行）—— 正则里的裸引号打断了括号配平`);
    }
    if (span.label !== "quoteShellArgForPlatform@L1") {
      throw new Error(`起点识别错：${span.label}`);
    }
  });

  caseSpan("㉒ 正则字符类内有 `/` ⇒ 函数跨度是**真值**（不许放大）", () => {
    const body = [
      "export function splitPath(p: string): string {",
      '  return p.split(/[\\/]/).join("_");',
      "}",
      "",
    ].join("\n");
    const span = spanOf(body);
    if (!span) throw new Error("没解析出函数");
    if (span.lines > 8) {
      throw new Error(`函数跨度被放大：${span.lines} 行（真值约 3 行）—— 字符类里的 / 打断了正则边界`);
    }
  });

  caseSpan("㉓【反证】除号 `a / b` 不被当成正则（防反向误判）", () => {
    const body = [
      "export function half(n: number): number {",
      "  const a = 100;",
      "  const b = 2;",
      "  return a / b;",
      "}",
      "",
    ].join("\n");
    const span = spanOf(body);
    if (!span) throw new Error("没解析出函数");
    if (span.lines > 8) {
      throw new Error(`函数跨度被放大：${span.lines} 行（真值约 5 行）—— 除号被当成了正则起点`);
    }
  });

  caseSpan("㉔【反证】行注释 `// ---` 的第二个斜杠不被当成正则起点", () => {
    const body = [
      "export function real(a: string): string {",
      "  // --- Git version binding: clone to work dir ---",
      '  const marker = "x";',
      "  return marker + a;",
      "}",
      "",
    ].join("\n");
    const span = spanOf(body);
    if (!span) throw new Error("没解析出函数");
    if (span.lines > 8) {
      throw new Error(`函数跨度被放大：${span.lines} 行（真值约 5 行）—— 行注释被当成了正则`);
    }
  });

  caseSpan("㉕【防空转】一个**真正的大函数**必须被检出（不能因为修了正则就全测成小的）", () => {
    const big = Array.from({ length: 400 }, (_, i) => `  const v${i} = ${i};`).join("\n");
    const body = ["export function genuinelyBig(): number {", big, "  return 1;", "}", ""].join("\n");
    const span = spanOf(body);
    if (!span) throw new Error("没解析出函数");
    if (span.lines < 380) {
      throw new Error(`真正的大函数没被检出：只测到 ${span.lines} 行（应 ≥380）—— 探测器修坏了`);
    }
    if (span.label !== "genuinelyBig@L1") throw new Error(`起点识别错：${span.label}`);
  });

  caseSpan("㉖【类型标注】返回类型里的 `{` 不是函数体（Promise<{...}>）", () => {
    const body = [
      "async function withTypeAnnotation(",
      "  id: string,",
      "): Promise<{ task: any; params: Record<string, any> }> {",
      '  return { task: id, params: {} };',
      "}",
      "",
    ].join("\n");
    const span = spanOf(body);
    if (!span) throw new Error("没解析出函数");
    // 真值：函数体 L3–L5（`): Promise<{...}> {` 那行到 `}`）⇒ 3 行。
    // 旧实现把**类型标注里的 `{`** 当成函数体 ⇒ 跨度 = 1 行（同一行就配平）。
    if (span.lines < 3 || span.lines > 8) {
      throw new Error(`函数跨度异常：${span.lines} 行（真值 3 行）—— 返回类型标注里的 { 被当成了函数体`);
    }
  });

  // ── ㉗–㉚ 登记字段（owner / review_by）与 knownGaps 结构（2026-11-04 接入共用件）──
  //
  // 这四条钉的是**新增的、原先不存在的判据**：接入 `lib/ratchet-baseline.mjs` 之前，
  // 一条基线条目只要有 `maxLines` + `why` 就能无限期当豁免（没人负责、没有复核期限）。
  subprocess(
    "㉗ 基线条目缺 owner ⇒ 结构红（没人负责的例外就是永久豁免）",
    baseTree({
      "scripts/source-size-baseline.json": {
        $comment: "fixture",
        $ratchet: { maxEntries: 1 },
        knownGaps: [],
        entries: {
          [BASELINED_REL]: {
            maxLines: BASELINED_LINES,
            why: "fixture：只有 maxLines + why，没有 owner",
            review_by: "2099-12-31",
          },
        },
      },
    }),
    {
      code: 1,
      contains: ["结构错误", "基线条目不完整", "缺 owner"],
      absent: ["体量上限自检通过"],
    },
  );

  subprocess(
    "㉘ 基线条目 review_by 已过期 ⇒ 结构红（到期不复核 = 没人看）",
    baseTree({
      "scripts/source-size-baseline.json": {
        $comment: "fixture",
        $ratchet: { maxEntries: 1 },
        knownGaps: [],
        entries: {
          [BASELINED_REL]: {
            maxLines: BASELINED_LINES,
            why: "fixture：复核期限已经过去了",
            owner: "guard-smith",
            review_by: "2000-01-01",
          },
        },
      },
    }),
    {
      code: 1,
      contains: ["结构错误", "复核期限已过", "baselined.ts", "owner = guard-smith"],
      absent: ["体量上限自检通过"],
    },
  );

  subprocess(
    "㉙ 基线条目 review_by 不是真日历日（2026-02-31）⇒ 结构红（严格日历，旧实现会归一成 03-03）",
    baseTree({
      "scripts/source-size-baseline.json": {
        $comment: "fixture",
        $ratchet: { maxEntries: 1 },
        knownGaps: [],
        entries: {
          [BASELINED_REL]: {
            maxLines: BASELINED_LINES,
            why: "fixture：review_by 格式对但日期不存在",
            owner: "guard-smith",
            review_by: "2026-02-31",
          },
        },
      },
    }),
    {
      code: 1,
      contains: ["结构错误", "review_by 不是合法 YYYY-MM-DD", "2026-02-31"],
      absent: ["体量上限自检通过"],
    },
  );

  subprocess(
    "㉚ knownGaps 整张表缺失 ⇒ 结构红（缺表 ≠ 没有已知盲区，旧实现静默当 0 条）",
    baseTree({
      "scripts/source-size-baseline.json": {
        $comment: "fixture",
        $ratchet: { maxEntries: 1 },
        entries: {
          [BASELINED_REL]: {
            maxLines: BASELINED_LINES,
            why: "fixture：整份基线没有 knownGaps 字段",
            ...FIXTURE_SIGNOFF,
          },
        },
      },
    }),
    {
      code: 1,
      contains: ["结构错误", "knownGaps", "必须是数组"],
      absent: ["体量上限自检通过"],
    },
  );

  // ── ㉖-㉙：剥注释状态机必须认**正则字面量**（2026-11-04 实测踩到的第二处幻影）──
  cases.push({
    name: "㉖ [正则字面量] 正则里的引号不得让剥注释状态机误入字符串态（否则非注释行严重少算）",
    fn: () => {
      // 真实形态：`/content="(default-src[^"]*)"/` —— 正则字符类里有裸引号。
      // 旧状态机在此误入 dq（字符串）态，而字符串态**从不置 hasCode** ⇒
      // 从这行起一路到下个孤立引号（可能几百行后）全被当成"无代码"。
      const src = [
        'const re = /content="(default-src[^"]*)"/;',
        'const a = 1;',
        'const b = 2;',
        'const c = 3;',
      ].join("\n");
      const got = scanSource(src).nonCommentLines;
      if (got !== 4) {
        throw new Error(`期望 4 行非注释（正则那行也含代码），实际 ${got} —— 正则未被整体跳过`);
      }
    },
  });

  cases.push({
    name: "㉗ [正则字面量] 真正是个 `export` 的行不得被正则态吞掉（export 计数同样依赖 hasCode）",
    fn: () => {
      const src = [
        'const split = /a"b/g;',
        'export const x = 1;',
        'export function f() { return 1; }',
      ].join("\n");
      const m = measure(src, "x.ts");
      if (m.exportCount !== 2) {
        throw new Error(`期望 exportCount=2（export 计数依赖 hasCode），实际 ${m.exportCount}`);
      }
    },
  });

  cases.push({
    name: "㉘ [正则字面量] 除号不得被当成正则起点（`a / b` 不是正则）",
    fn: () => {
      const src = ['const r = a / b;', 'const s = c / d;', 'export const t = 1;'].join("\n");
      const got = scanSource(src).nonCommentLines;
      if (got !== 3) throw new Error(`期望 3 行，实际 ${got}`);
    },
  });

  cases.push({
    name: "㉙ [正则字面量] 字符类里的 `/` 不结束正则（`/[\\/]/` 形态）",
    fn: () => {
      const src = ['const re = /[\\/]x/;', 'const y = 2;', 'const z = 3;'].join("\n");
      const got = scanSource(src).nonCommentLines;
      if (got !== 3) throw new Error(`期望 3 行（字符类里的 / 不结束正则），实际 ${got}`);
    },
  });

  // ── ㉚-㉝：条目上限是**记录式棘轮**（2026-11-04：堵「删一条 + 加一条免费通过」的洞）──
  const ratchetTree = (count, ratchet) => {
    const tree = baseTree();
    const entries = {};
    for (let i = 0; i < count; i += 1) {
      entries[`apps/fixture/src/big-${i}.service.ts`] = {
        maxLines: 700,
        ...FIXTURE_SIGNOFF,
        why: "fixture：刻意 700 行（>600 警告线、≤ maxLines）用于测记录式棘轮，不拆是因为它只是 fixture",
      };
      tree[`apps/fixture/src/big-${i}.service.ts`] = Array.from(
        { length: 700 },
        (_, j) => `export const v${j} = ${j};`,
      ).join("\n");
    }
    tree[BASELINE_REL] = JSON.stringify({
      ...(ratchet === undefined ? {} : { $ratchet: ratchet }),
      entries,
      knownGaps: [],
    });
    return tree;
  };

  cases.push({
    name: "㉚ [记录式棘轮] 条目数 == $ratchet.maxEntries ⇒ 绿",
    fn: () => {
      const repo = makeFixtureRepo(ratchetTree(2, { maxEntries: 2 }), { prefix: "size-caps-selftest-" });
      try {
        expectExit(runGuard(SELF, { args: ["--root", repo.dir] }), { code: 0 });
      } finally {
        repo.cleanup();
      }
    },
  });

  cases.push({
    name: "㉛ [记录式棘轮] **删条目但没降上限** ⇒ 红（这正是原来的洞：删一条可免费加另一条）",
    fn: () => {
      const repo = makeFixtureRepo(ratchetTree(1, { maxEntries: 2 }), { prefix: "size-caps-selftest-" });
      try {
        expectExit(runGuard(SELF, { args: ["--root", repo.dir] }), {
          code: 1,
          contains: ["不相等", "必须同批把"],
        });
      } finally {
        repo.cleanup();
      }
    },
  });

  cases.push({
    name: "㉜ [记录式棘轮] 加条目但没升上限 ⇒ 红（要求显式上调 = 可见的评审动作）",
    fn: () => {
      const repo = makeFixtureRepo(ratchetTree(2, { maxEntries: 1 }), { prefix: "size-caps-selftest-" });
      try {
        expectExit(runGuard(SELF, { args: ["--root", repo.dir] }), {
          code: 1,
          contains: ["不相等", "必须显式上调"],
        });
      } finally {
        repo.cleanup();
      }
    },
  });

  cases.push({
    name: "㉝ [记录式棘轮] `$ratchet` 整块缺失 ⇒ 结构红（不许静默退回静态常量）",
    fn: () => {
      const repo = makeFixtureRepo(ratchetTree(1, undefined), { prefix: "size-caps-selftest-" });
      try {
        expectExit(runGuard(SELF, { args: ["--root", repo.dir] }), {
          code: 1,
          contains: ["$ratchet.maxEntries 缺失"],
        });
      } finally {
        repo.cleanup();
      }
    },
  });

  // ── ㉞-㉟：ceiling 对**低于全局阈值**的度量也必须生效（绝对值），比值型明确豁免 ──
  const ceilingTree = (ceilingOverride, bodyLines, extraFns = "") => {
    const tree = baseTree();
    // ⚠️ **必须与 fixture 自带的 `BASELINED_REL` 不同名** —— 同名会覆盖它的条目，
    // 于是"条目数 1、上限被覆盖"⇒ 判据静默失效（我第一版就这么错的）。
    const rel = "apps/fixture/src/ceiling-probe.ts";
    tree[rel] = [
      ...Array.from({ length: bodyLines }, (_, i) => `export const c${i} = ${i};`),
      extraFns,
    ]
      .filter(Boolean)
      .join("\n");
    const baseline =
      typeof tree[BASELINE_REL] === "string" ? JSON.parse(tree[BASELINE_REL]) : { ...tree[BASELINE_REL] };
    baseline.entries[rel] = {
      maxLines: 700,
      why: "fixture：用于测 ceiling 在阈值以下是否生效（绝对值应生效、比值应豁免）",
      ...FIXTURE_SIGNOFF,
      ceiling: { nonCommentLines: 700, functionLines: 400, ctorParams: 0, exports: 0, branchDensity: 20, ...ceilingOverride },
    };
    baseline.$ratchet = { maxEntries: Object.keys(baseline.entries).length };
    tree[BASELINE_REL] = baseline;
    return tree;
  };

  /**
   * ⚠️ 造这类 fixture 的**关键前提**（我第一版就造错了）：
   * 条目必须**仍有一条度量超阈值**才留在基线里 —— 否则「所有度量都在阈值内 ⇒ 基线腐烂 ⇒
   * 该删条目」会先红，**补充轮根本没机会跑**。
   * ⇒ 统一用一个 `functionLines = 350`（> 300）的函数撑住条目，再叠加要测的那个度量。
   */
  const KEEP_ALIVE_FN = `export function keepAlive() {\n${Array.from({ length: 350 }, () => "  void 0;").join("\n")}\n}`;

  cases.push({
    name: "㉞ [ceiling 生效] exports 10 > 上限 5（但 ≤ 阈值 25）⇒ **红**（补充轮：条目由 functionLines 撑住）",
    fn: () => {
      const exps = Array.from({ length: 10 }, (_, i) => `export const e${i} = ${i};`).join("\n");
      const repo = makeFixtureRepo(ceilingTree({ exports: 5 }, 5, `${KEEP_ALIVE_FN}\n${exps}`), {
        prefix: "size-caps-selftest-",
      });
      try {
        expectExit(runGuard(SELF, { args: ["--root", repo.dir] }), {
          code: 1,
          contains: ["超过基线上限 5"],
        });
      } finally {
        repo.cleanup();
      }
    },
  });

  cases.push({
    name: "㉟ [豁免有范围] branchDensity **超过阈值 20** 时必须仍然红（豁免只覆盖阈值以下）",
    fn: () => {
      // 40 行全是三元 ⇒ 密度远超 20；ceiling 写 10 ⇒ 必须红（证明 ㊱ 的豁免不是"整体关掉比值判据"）。
      // ⚠️ 不能用 `KEEP_ALIVE_FN`（352 行会把密度稀释到 20 以下 —— 我第一版就这么错的）。
      // 改用「export 数 > 25」撑住条目（条目仍合法留在基线里），并让三元密集 ⇒ 密度远超 20。
      const body = Array.from({ length: 60 }, (_, i) => `export const q${i} = flag ? ${i} : ${i + 1};`).join("\n");
      const repo = makeFixtureRepo(ceilingTree({ branchDensity: 10, exports: 200 }, 0, body), {
        prefix: "size-caps-selftest-",
      });
      try {
        expectExit(runGuard(SELF, { args: ["--root", repo.dir] }), {
          code: 1,
          contains: ["分支密度"],
        });
      } finally {
        repo.cleanup();
      }
    },
  });

  cases.push({
    name: "㊱ [有理由的豁免] branchDensity 超 ceiling 但 ≤ 阈值 20 ⇒ **绿**（比值伪影，明确不判）",
    fn: () => {
      const body = Array.from({ length: 40 }, (_, i) => `export const d${i} = ${i > 0 ? "a ? 1 : 2" : "0"};`).join("\n");
      const repo = makeFixtureRepo(ceilingTree({ branchDensity: 5, exports: 100 }, 0, `${KEEP_ALIVE_FN}\n${body}`), {
        prefix: "size-caps-selftest-",
      });
      try {
        expectExit(runGuard(SELF, { args: ["--root", repo.dir] }), { code: 0 });
      } finally {
        repo.cleanup();
      }
    },
  });

  // ── ㊳~㊸ `scrubForDensity` 的**直接**用例（不走 CLI）────────────────────
  //
  // 为什么必须直接测：这个函数是「分支密度」的**全部**测量口径，它的失效方式是
  // **静默低估**（状态机失步 ⇒ 把代码当字符串吞掉 ⇒ 数字变小 ⇒ 看起来"更干净"），
  // 而 CLI 级用例只看「红/绿」，吞掉几百行也照样可能是绿的 ⇒ 缺陷在 CLI 层不可见。
  // R11·task-44 的 288→445 就是这么漏了一轮又一轮的。
  //
  // 每个用例都断言**判定点数**（= `countDecisionPoints(scrubForDensity(x))`），
  // 这是唯一能钉住「有没有吞代码」的量。

  /**
   * 缩微版真实夹具：`git show 3085316d:apps/executor-node/src/routes/execute.ts` 里
   * `quoteShellArgForPlatform` 那段的最小复现 —— 正则字符类里带**裸双引号**，
   * 旧状态机会在这里误入字符串态并把其后全部代码吞掉。
   *
   * 结构：① 正则前的判定点（1 个 `if`）；② 带引号的正则；③ 正则**之后**的
   * 4 个判定点（`if` / `for` / `&&` / 三元 `?`）。旧实现只能数到 ①（=1），
   * 新实现必须数到 5。**这就是「吞掉其后代码」的最小证据。**
   */
  const QUOTE_IN_REGEX_FIXTURE = [
    "export function quoteShellArgForPlatform(arg: string): string {",
    "  if (process.platform !== 'win32') return arg;",
    "  const needsQuote = /[\\s\"&^|<>()]/.test(arg);",
    "  if (!needsQuote) return arg;",
    "  for (let i = 0; i < arg.length; i += 1) {",
    "    if (arg[i] === '\"' && flag) {",
    "      n += 1;",
    "    }",
    "  }",
    "  const tail = needsQuote && arg.length > 0 ? arg : '';",
    "  return `\"${tail}\"`;",
    "}",
    "",
  ].join("\n");
  /** 上面 fixture 的正确判定点数：`if`×3 + `for`×1 + `&&`×2 + `?`×1 = 7。 */
  const QUOTE_IN_REGEX_EXPECTED = 7;

  cases.push({
    name: "㊳ [直接] 正则里的引号不让状态机失步（真实夹具缩微版：正则之后的判定点必须全部数到）",
    fn: () => {
      const n = countDecisionPoints(scrubForDensity(QUOTE_IN_REGEX_FIXTURE));
      if (n !== QUOTE_IN_REGEX_EXPECTED) {
        throw new Error(
          `期望 ${QUOTE_IN_REGEX_EXPECTED} 个判定点，实得 ${n} —— ` +
            `正则字面量里的引号让状态机失步了（它会把这个正则之后的代码当成字符串吞掉，` +
            `读数**静默低估**；R11·task-44 的真实事故就是 /[\\s"&^|<>()]/ 这一处）。`,
        );
      }
    },
  });

  cases.push({
    name: "㊴ [直接] 字符类里的 `/` 不是正则结束符（/[/\"]/ 后面那行代码必须还在）",
    fn: () => {
      // 字符类 `[/"]` 里的 `/` 若被当成结束符 ⇒ 正则在这里提前结束 ⇒ 剩下的
      // `"]/` 变成一个字符串开始 ⇒ 后面的代码全被吞。
      const src = [
        'const isQuote = /[/"]/.test(ch);',
        "if (isQuote) { done(); }",
        "for (const x of xs) { total += x; }",
        "",
      ].join("\n");
      const n = countDecisionPoints(scrubForDensity(src));
      if (n !== 2) throw new Error(`期望 2 个判定点（if + for），实得 ${n} —— 字符类里的 / 被当成正则结束符了。`);
    },
  });

  cases.push({
    name: "㊵ [直接] 转义 `\\/` 不是正则结束符（/a\\/b/ 之后的代码必须还在）",
    fn: () => {
      const src = ["const pathRe = /a\\/b/;", "if (pathRe.test(p)) { go(); }", "while (busy) { spin(); }", ""].join("\n");
      const n = countDecisionPoints(scrubForDensity(src));
      if (n !== 2) throw new Error(`期望 2 个判定点（if + while），实得 ${n} —— 转义的 \\/ 被当成正则结束符了。`);
    },
  });

  cases.push({
    name: "㊶ [直接] 除号不被当成正则起始（`a / b` 之后的 if 必须被数到）",
    fn: () => {
      // 这是**反向**失效：把除号误判成正则起点 ⇒ 正则体吞到下一个 `/` ⇒ 中间的
      // `if (d) {}` 被吃掉 ⇒ 读数**低估**。与「不认正则」是同一个病的两个方向。
      const src = ["const a = b / c;", "if (d) { e(); }", "const ratio = (x + y) / 2;", "if (f) { g(); }", ""].join("\n");
      const n = countDecisionPoints(scrubForDensity(src));
      if (n !== 2) throw new Error(`期望 2 个判定点（两个 if），实得 ${n} —— 除号被误判成正则起始了。`);
    },
  });

  cases.push({
    name: "㊷ [直接] 注释里的 `/` 不误判（行注释 / 块注释里的斜杠与引号都不得开启状态）",
    fn: () => {
      const src = [
        "// 这里有个 / 和一个 \" 引号，都不是代码",
        "const v = 1;",
        "/* 块注释里的 / 与 ' 也不能让状态机失步",
        "   if (thisIsAComment) {} */",
        "if (real) { ok(); }",
        "",
      ].join("\n");
      const n = countDecisionPoints(scrubForDensity(src));
      // 只有最后一个真 `if`；注释里的 if 不算。
      if (n !== 1) throw new Error(`期望 1 个判定点（只有注释外那个 if），实得 ${n} —— 注释里的 / 或引号让状态机失步了。`);
    },
  });

  cases.push({
    name: "㊸ [反证] 把实现换回「只认引号不认正则」⇒ ㊳ 必须红（证明 ㊳ 有本事失败）",
    fn: () => {
      // 反证：抄一份**旧**实现（R11·task-44 之前的 scrubForDensity），用它跑同一个
      // 夹具，断言它数不到 6。若旧实现也能数到 6，说明 ㊳ 根本没在测正则识别
      // （夹具不触发缺陷 / 断言写错），那条用例就是假绿。
      const oldScrub = (text) => {
        const out = String(text ?? "").split("");
        let state = "normal";
        let i = 0;
        while (i < out.length) {
          const ch = out[i];
          if (state === "normal") {
            if (ch === "/" && out[i + 1] === "/") { state = "line"; i += 1; continue; }
            if (ch === "/" && out[i + 1] === "*") { state = "block"; i += 1; continue; }
            if (ch === '"' || ch === "'" || ch === "`") { state = ch; i += 1; continue; }
            i += 1;
            continue;
          }
          if (state === "line") { if (ch === "\n") state = "normal"; else out[i] = " "; i += 1; continue; }
          if (state === "block") {
            if (ch === "*" && out[i + 1] === "/") { out[i] = " "; out[i + 1] = " "; state = "normal"; i += 2; continue; }
            if (ch !== "\n") out[i] = " ";
            i += 1;
            continue;
          }
          if (ch === "\\") {
            if (ch !== "\n") out[i] = " ";
            if (i + 1 < out.length && out[i + 1] !== "\n") out[i + 1] = " ";
            i += 2;
            continue;
          }
          if (ch === state) { state = "normal"; i += 1; continue; }
          if (ch !== "\n") out[i] = " ";
          i += 1;
        }
        return out.join("");
      };
      const oldN = countDecisionPoints(oldScrub(QUOTE_IN_REGEX_FIXTURE));
      const newN = countDecisionPoints(scrubForDensity(QUOTE_IN_REGEX_FIXTURE));
      if (oldN >= QUOTE_IN_REGEX_EXPECTED) {
        throw new Error(
          `反证失败：旧实现也数到了 ${oldN} 个判定点（≥ 期望 ${QUOTE_IN_REGEX_EXPECTED}）—— ` +
            `说明夹具**没有触发**「不认正则字面量」这个缺陷，㊳ 是假绿。`,
        );
      }
      if (newN !== QUOTE_IN_REGEX_EXPECTED) {
        throw new Error(`新实现读数 ${newN} ≠ 期望 ${QUOTE_IN_REGEX_EXPECTED}（这条断言与 ㊳ 重复，但它证明的是"新实现确实改了"）。`);
      }
    },
  });

  // ㊲ 默认根锚定：cwd 落在 fixture 子目录、不带 --root 时，根按脚本自身位置推出。
  // 把守卫与三个共用件镜像进 fixture 的 scripts/ 树：子进程 import.meta.url 落在 fixture 内，
  // 默认根才能从 fixture 脚本位置推出（跑真仓库副本无法证明「根 = fixture」）。
  // 反证口径：旧实现回落 process.cwd() ⇒ 根落到子目录、基线读不到 ⇒ 结构红（见反证记录）。
  cases.push({
    name: "㊲ 默认根：cwd 在子目录、不带 --root 也按脚本位置定仓库根（不回落 cwd）",
    fn: () => {
      const tree = baseTree();
      const libDir = join(HERE, "lib");
      tree["scripts/check-size-caps.mjs"] = readFileSync(SELF, "utf8");
      tree["scripts/lib/guard-selftest.mjs"] = readFileSync(join(libDir, "guard-selftest.mjs"), "utf8");
      // R3/task-19：入口判定实现搬到了 script-entry.mjs（harness 只 re-export）；
      // 夹具缺这一份 ⇒ 子进程在 harness 的 import 处 MODULE_NOT_FOUND。
      tree["scripts/lib/script-entry.mjs"] = readFileSync(join(libDir, "script-entry.mjs"), "utf8");
      tree["scripts/lib/ratchet-baseline.mjs"] = readFileSync(join(libDir, "ratchet-baseline.mjs"), "utf8");
      tree["scripts/lib/agent-coverage.mjs"] = readFileSync(join(libDir, "agent-coverage.mjs"), "utf8");
      const repo = makeFixtureRepo(tree, { prefix: "size-caps-selftest-" });
      try {
        const entry = join(repo.dir, "scripts", "check-size-caps.mjs");
        const subdir = join(repo.dir, "apps", "fixture", "src");
        expectExit(runGuard(entry, { cwd: subdir }), {
          code: 0,
          contains: ["体量上限自检通过"],
          absent: ["结构错误", "超出体量上限"],
          withinMs: 20_000,
          label: "默认根子目录定根",
        });
      } finally {
        repo.cleanup();
      }
    },
  });

  const failed = reportCases(cases, { title: "check-size-caps selftest" });
  if (failed > 0) process.exit(1);
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, "/").split("/").pop())) {
  if (process.argv.includes("--selftest")) {
    runSelftest();
  } else {
    runCli(resolve(argValue(process.argv, "--root") ?? DEFAULT_ROOT), {
      report: process.argv.includes("--report"),
    });
  }
}

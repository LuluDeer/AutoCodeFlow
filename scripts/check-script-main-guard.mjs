#!/usr/bin/env node
/**
 * R46（2026-11-05）：**main-guard 守卫** —— 防「`import` 就触发副作用」。
 *
 * ## 为什么要它
 * R45 实测踩到两次：`import { readJunit } from "./health-snapshot.mjs"` **连带跑了一次全量体检**（12 分钟），
 * 因为脚本尾部是裸的 `process.exit(main())`。这类缺陷的共同特征是：
 * **既能被 import（有 `export`）又会在顶层就执行** —— import 的人根本不知道自己触发了什么。
 *
 * ## 判据（①~③ 只咬"可 import 且顶层有动作"这一类）
 * 对 `scripts/**\/*.mjs` 每个文件：
 * ① 有 `export`（⇒ 理论上可被 import 复用）**且** 顶层有动作（`process.exit(` / `main()` / 顶层 `await`）
 *    **且** 没有 main-guard ⇒ **红**（点名文件）；
 * ② 没有 `export` 的可执行脚本 ⇒ **豁免**（不可被 import 复用，引入即无意义）——但在输出里**逐类说明**，
 *    并在 `scripts/script-main-guard-exempt.json` 里登记（文件 + 原因），不许默认放过；
 * ③ 无顶层动作的纯库 ⇒ 天然通过。
 *
 * ## 判据 ④（R3/task-19 新增）：**入口判定必须走 `isMainEntry`**
 *
 * ①~③ 只保证「顶层动作被包住了」，**没管包住它的那个条件对不对**。而本仓实测有一种
 * 入口判定**恒为假**、且后果是最贵的假绿形态：
 *
 *   Node 26 的 ESM loader 把 `import.meta.url` 解析成 **realpath**（macOS 上
 *   `/var/...` → `/private/var/...`），而 `process.argv[1]` 保留**调用方字面路径**。
 *   于是把 `import.meta.url`（或其 `fileURLToPath`）与 `argv[1]` 做**严格相等比较**，
 *   在「脚本位于 tmpdir / 被软链调用」时**恒为假** ⇒ `main()` 静默不执行 ⇒
 *   子进程 **exit 0 且 stdout/stderr 全空**：闸没关，也没人喊。
 *
 * 所以 ④ 对 **`scripts/**` + `packages/<pkg>/scripts/**` + `apps/<app>/scripts/**` +
 * `examples/**`** 的 `.mjs/.js/.cjs`（含本守卫自己、含无 export 的 CLI）判：
 * **禁止**把「本文件身份」与 `argv[1]` 用 `===` / `!==` 直接比较，必须走
 * `scripts/lib/script-entry.mjs` 的 `isMainEntry(import.meta.url)`。
 *
 * **扫描面为什么扩到 apps/examples（R4/task-20）**：这两处是其它 owner 的目录树，
 * 但「裸入口比较」这个 bug 与目录归属无关。扩面**只做只读扫描**：apps/examples 的
 * 命中项一律登记进基线（owner=owner-platform + 近期 review_by），本守卫**不**
 * 改别人的文件。`$comment` 里有一行「扫描面自证」逐根给出「文件数 / 命中数」——
 * 它让「已扫、零命中」与「根本没扫」在文件里**长得不一样**（两者后果完全相反：
 * 前者是清白，后者是盲区）。
 *
 * 「本文件身份」= `import.meta.url` / `import.meta.filename` /
 * `fileURLToPath(import.meta.url)`（可被 `resolve()` 包一层），**以及指向它们的
 * 文件内常量**（`const HERE = fileURLToPath(import.meta.url)` 之后再拿 `HERE` 比 ——
 * 同一个 bug，实测占 42 处未迁移站点里的 16 处）。
 *
 * **`require.main === module`（CJS）是合法形态，不判**：CJS 的 `require.main`
 * 与 `module` 是同一套解析（不经过 ESM loader 的 realpath 归一），没有这个差异。
 *
 * ### 判据 ④ 的两个豁免口
 *
 * · **行内 `ALLOW: <理由>`**（理由 ≥12 字符，照抄 `check-size-caps.mjs` /
 *   `check-collaborator-self-call.mjs` 的先例）：写在该行或该行上方 3 行内。
 *   光秃秃的 `ALLOW:` 或理由 <12 字 ⇒ **仍然红**（只是判据的关灯键不算豁免）。
 * · **known 基线** `scripts/script-main-guard-baseline.json`：本轮没迁移的站点
 *   逐文件登记 `max`（该文件允许的裸比较处数）+ `owner` + `review_by` + `why`。
 *   棘轮语义（`scripts/lib/ratchet-baseline.mjs`）：超出 `max` ⇒ 红；文件已经
 *   不违规却还赖在表里 ⇒ 红（该删条目了）；`review_by` 过期 ⇒ 红；缺字段 ⇒ 红。
 *   **基线缺失 = 结构红**（「0 处违规」与「一条判据都没有」必须能分开）。
 *
 * ### 为什么是「按文件计数」而不是「按行号登记」
 *
 * 行号会随任意一次上方插入而漂移，登记表会在没人改动判据的情况下自己腐烂 ——
 * 那是把「有主有期限」变成「有主有期限但永远对不上」。按文件记 `max` 只钉
 * 「这个文件还剩几处裸比较」，迁移一处就要同步下调 `max`（棘轮只会变瘦）。
 *
 * ### 判据 ④ 的已知盲区 —— **不再只是「如实写在这里」，判据 ⑤ 会抽样真扫**
 *
 * 旧版把三条盲区写进头注就算「交代过了」。问题是：**头注不会变红**。盲区一旦
 * 从 0 处变成 3 处，没人会去改一行散文。R5/task-26 起，这三条由判据 ⑤
 * （`collectBlindSpotHits`）逐条真扫，命中非 0 且未登记 ⇒ 红并点名 `文件:行`：
 *
 * · **拆行比较**：`const a = …` / `const b = process.argv[1]` / `a === b` 三行
 *   （本仓实测 0 处，且这种写法在入口判定里极不自然）；
 * · **`Object.is(a, b)`**：与 `===` 等价，同样恒假（实测 0 处）；
 * · **`a.localeCompare(b)`**：路径的字典序比较不是同文件判定（实测 0 处）；
 * · **`pathToFileURL(process.argv[1]).href` 与 `import.meta.url` 的比较同样恒假**
 *   （URL 字面量 vs loader 的 realpath URL），本判据 ④ 已把它归入同一类
 *   （实测 14 处，全部登记在 ④ 的基线里；判据 ⑤ 不重复计）。
 *
 * 判据 ⑤ 的 known 基线是**独立文件** `scripts/script-main-guard-blindspots.json`：
 * ④ 的 `--update` 只重算 `entries`，不能顺手把盲区也「一键登记成绿」—— 盲区是
 * 判据面本身，新增一条必须人工签字（owner + review_by + why）。
 *
 * ### 判据 ⑥（R5/task-26）：**用了 `isMainEntry(` 但既没 import 也没定义**
 *
 * R4 实测 `w4-retention.mjs` 出现过 `ReferenceError: isMainEntry is not defined`：
 * 迁移时把裸比较换成了 `isMainEntry(...)`，却漏了 import。`node --check` **抓不到
 * 未定义标识符**（那是运行期错误），而这类脚本恰恰是「cron 里跑、没人看输出」的
 * 一族 —— 错误发生在入口判定那一行，进程直接崩，闸没关也没人喊。
 *
 * 判据：源码（剥注释/字符串后）出现**裸调用** `isMainEntry(`（`x.isMainEntry(` 不算，
 * 那是命名空间成员），且同一文件里既没有 `import … isMainEntry … from`（**含多行
 * import**）也没有同文件定义（`function isMainEntry` / `const isMainEntry =` /
 * 解构 `const { isMainEntry } = …`）⇒ 红，点名 `文件:行`。
 * 两个豁免口与 ④ 同款：行内 `ALLOW: <≥12 字理由>`、known 基线
 * （`script-main-guard-blindspots.json` 的 `unimported` 表，带 owner/review_by/why）。
 *
 * ### `--update`（R4/task-20）：基线的机械重算，**棘轮不被绕过**
 *
 * 棘轮要求「迁移一处 ⇒ 同步下调/删掉该条 max」。手工维护 20+ 条登记是纯机械劳动，
 * 而机械劳动的错误方向是固定的：漏改一条 ⇒ 守卫红，于是下一个人为了让绿，
 * **顺手把 max 调大**。那一步是整条棘轮唯一真正的破口 —— 它不是 bug，是
 * 「为了绿而放宽判据」。
 *
 * `--update` 把这件事变成「下调/删除一键、上调必须签字」：
 *
 *   ① **下调 / 删除自动**：实测 count < 旧 max ⇒ 写新 max；文件已无命中 ⇒ 删条目。
 *   ② **上调默认拒绝**（exit 非 0、**一个字节都不写**）：必须
 *      `--allow-raise=<≥12 字理由>`，理由原样追加进该条 `why`（下次复核的人看得到
 *      「当初是谁、为什么把它调大的」）。
 *   ③ **新增条目必须带三件套**：`--update-owner` / `--update-review-by` /
 *      `--update-why`（≥12 字）。缺一个就拒绝写 —— 否则 `--update` 会变成
 *      「一键把所有红登记成绿」的关灯键。
 *   ④ **保留条目的字段先过一遍**（owner / review_by / why / 期限）：`--update`
 *      只该改 max，**不该**把一条缺字段的条目原样续命。不合规 ⇒ 拒绝写。
 *   ⑤ **结构红 ⇒ 拒绝写**：`scripts/` 下 .mjs < 50（扫描面塌方）/ 基线不可解析 ⇒
 *      exit 非 0 且不落盘。理由照抄 `check-atlas-counts.mjs`：`--update` 的价值是
 *      **机械同步**，不是**判断**；解析瞎了还照写 = 用错的数字覆盖对的数字。
 *   ⑥ 落盘后**自洽**：用同一批判据函数复读刚写出的文件，断言「写出去的表 = 实测」；
 *      不一致就 exit 非 0（防序列化/偏移算错写出半张烂表）。
 *
 * 注意 ①②③ 合起来的性质：**`--update` 不可能让「实测命中总数」变大而不留痕**。
 * 它要么删/降（自动），要么新增/上调（显式签字 + 理由进文件）。
 *
 * ### 判据 ⑦（R5/task-26）：`--update` 的**幂等性**
 *
 * 「跑一次 `--update` 后基线字节不变」此前只是人工验证过 —— 而人工验证只覆盖
 * 验证的那一天。生成器一旦引入任何**随运行变化**的字段（时间戳、随机 id、
 * 按 cwd 变的绝对路径、非稳定排序），每一次 `--update` 都会产生 diff ⇒ 复核的人
 * 学会「基线 diff 不用看」⇒ 棘轮上唯一的可见信号被噪声淹没。
 *
 * 判据分两层，缺一不可：
 *   ① **运行期自证**（`runUpdate`）：落盘后用同一批函数**重算一次**，断言
 *      `plan2.text === 刚写出的字节`；不等 ⇒ exit 1，明说「生成器不幂等」。
 *      它抓的是**真的写进文件**的漂移，不依赖 selftest 是否被跑到。
 *   ② **selftest 端到端**（⑦-a）：在**临时 fixture 树**（绝不碰仓库真基线）上连跑
 *      两次 `--update`，断言第二次 **exit 0 且字节相等**，并且**第一次确实写了东西**
 *      （否则「两次都不写」也能让断言恒真 —— 那正是本仓最贵的假绿形态）。
 *   ③ **反证**（⑦-b）：把生成器副本改造成「每次多写一个 `generatedAt` 时间戳」，
 *      同一断言必须**红**。这证明 ① 的检查有牙，而不是一句注释。
 *
 * 为什么用 fixture 树：`--selftest` 若在仓库根上跑 `--update`，一次失败的实验就会
 * 把真基线写成半张表 —— 自检不能有「跑失败就改坏仓库」的副作用。
 *
 * ## 用法
 *   node scripts/check-script-main-guard.mjs [--selftest] [--root=<dir>]
 *   node scripts/check-script-main-guard.mjs --update [--allow-raise=<理由>]
 *        [--update-owner=<owner>] [--update-review-by=<YYYY-MM-DD>] [--update-why=<理由>]
 */
import { existsSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { expectExit, makeFixtureRepo, reportCases, runGuard } from "./lib/guard-selftest.mjs";
import { isMainEntry, realpathOrSelf, samePath } from "./lib/script-entry.mjs";
import {
  compareEntry,
  readRatchetBaseline,
  renderExpired,
  renderOverLimit,
  renderRot,
  renderStale,
  utcDay,
} from "./lib/ratchet-baseline.mjs";
import { printCoverageBanner } from "./lib/agent-coverage.mjs";

printCoverageBanner(import.meta.url, "push");

const HERE = fileURLToPath(import.meta.url);
export const REPO_ROOT = resolve(HERE, "../..");
export const EXEMPT_FILE = "scripts/script-main-guard-exempt.json";
export const GUARD_SELF = "scripts/check-script-main-guard.mjs";

/** 判据 ④ 的 known 基线（本轮未迁移站点，带 owner + review_by，只减不增）。 */
export const BARE_BASELINE_FILE = "scripts/script-main-guard-baseline.json";

/**
 * 这次检查的是不是**本仓库**（而不是 selftest 的夹具树）。
 *
 * 用途只有一个：判据 ④ 的**归零地板**（`BARE_BASELINE_MAX_ENTRIES = 0`）只对
 * 真仓库施加。夹具树必须能在 `entries` 里有条目 —— ④-e/④-f/④-i… 测的正是
 * 「max 怎么比、过期怎么判、`--update` 怎么删」，把地板也压到夹具上，那些用例
 * 会全部变成「反正一定红」，等于把机制测试换成地板测试。
 *
 * ## 判法为什么是「根下有没有本守卫本体」，而不是「root == REPO_ROOT」
 *
 * 第一版写的是 `samePath(root, REPO_ROOT)`，**被 ④-p 当场证伪**：那条用例会把
 * 本守卫的**变异副本**放进夹具树再跑，副本的 `REPO_ROOT` 由 `import.meta.url`
 * 推出 ⇒ 指向夹具自己 ⇒ 「夹具 == REPO_ROOT」成立，地板被误施加，用例撞上
 * 地板而不是它要测的幂等回滚（假红）。
 *
 * 判据改成**结构事实**：真仓库的 `scripts/` 下一定有本守卫本体
 * （`GUARD_SELF`）。夹具树是「只含被测定部分的最小骨架」，它不含守卫本体 ——
 * 这也正是「夹具」与「真仓库」在语义上的差别：前者没有判据，后者有。
 * 代价：拿 `--root` 指一个**不含本守卫**的子树时地板不施加；那种调用本来就会
 * 先撞上「扫描面塌方」（scripts/ 下 .mjs < 50）而拒绝写。
 */
export function isSelfRepo(root) {
  try {
    return existsSync(join(resolve(String(root)), GUARD_SELF));
  } catch {
    return false;
  }
}

/**
 * 判据 ⑤（盲区抽样）/ ⑥（用了 `isMainEntry(` 却没 import）的 known 基线。
 *
 * **为什么与 ④ 的基线分文件**：④ 的 `--update` 会整表重算 `entries`。若盲区表
 * 也在同一文件里，`--update` 就能把「判据面本身的漏洞」一键写成 known ——
 * 那不是机械同步，是关灯。盲区表只接受人工签字（owner + review_by + why）。
 */
export const BLIND_BASELINE_FILE = "scripts/script-main-guard-blindspots.json";

/** ⑤ 的三种形态 id（报错文案与基线共用；改 id = 改契约）。 */
export const BLIND_FORMS = {
  "split-compare": "拆成多行的比较（别名 × 别名）",
  "object-is": "Object.is(自身身份, argv[1])",
  "locale-compare": "localeCompare 比较自身身份与 argv[1]",
};

/** `--update` 生成器的落盘哨兵：它必须**跨 update 存活**（写明这份文件是谁写的）。 */
export const BASELINE_GENERATED_MARK = "由 `--update` 重算";

/** 扫描面自证行的标记（`--update` 用它定位并整行替换，见 `renderScanSurface`）。 */
export const SCAN_SURFACE_TAG = "扫描面自证（判据 ④";

/**
 * 判据 ④ 的**条目上限 = 记录式棘轮**（R14/task-56）：基线条目数必须 ≤ 这个数，
 * 且这个数就写在基线文件里（`$ratchet.maxEntries`），与实际条目数**严格相等**。
 *
 * ## 为什么归零之后还要这道判据
 *
 * R14 把最后 4 条跨 owner 登记迁完后 `entries` 变成 `{}`。但「空」这件事本身
 * **没有任何判据在守**：`--update` 是允许**新增条目**的（带 owner/review_by/why
 * 三件套即可），`maxEntries: 400` 又是个静态常量 ⇒ 下一个人只要跑一次
 *
 *     node scripts/check-script-main-guard.mjs --update \
 *       --update-owner=... --update-review-by=... --update-why=...
 *
 * 就能把一条裸比较**合法地**登记回去，基线从 0 变回 1，而**没有任何东西会红**。
 * 归零于是只是一次性事件，不是状态。这与 R12 给盲区表加「整表期限」是同型问题：
 * 空表让「没有违规」与「判据被关掉」长得一样。
 *
 * ## 为什么不是「把 maxEntries 设成 0 常量」
 *
 * 常量同样可以被下一个人改成 1，而且改常量**不产生任何 diff 里的语义信号**
 * （只是数字变了）。记录式棘轮把上限写进**基线文件本体**：想加条目就必须同批
 * 修改 `$ratchet.maxEntries`，那是一次**可见的、必须在 review 里解释的**动作
 * （照抄 `check-size-caps.mjs` 的 `$ratchet.maxEntries` 先例，理由逐字同型）。
 *
 * ## 与「新增条目必须带三件套」的关系
 *
 * 三件套管的是**新增条目有没有主**；本条管的是**这张表还许不许长**。两者不重复：
 * 前者是「谁负责」，后者是「闸门开度」。归零之后闸门开度必须是 0。
 */
export const BARE_BASELINE_MAX_ENTRIES = 0;

/**
 * `$ratchet` 校验（主判据与 `--update` 共用）。
 *
 * @param {Record<string, object>} entries 基线条目表
 * @param {object|null} raw 基线文件的整个文档（用来读 `$ratchet`）
 * @param {{maxEntries?: number}} [options] 本次生效的**条目上界**。缺省 =
 *   `BARE_BASELINE_MAX_ENTRIES`（0）。传 `Infinity` 表示只做「记录式棘轮」
 *   （上限必须与实测条目数严格相等），**不**施加归零地板 —— 自检夹具树用它：
 *   夹具不是交付物，`entries` 里有条目是**被允许的**（那是在测 max/下调机制）；
 *   而「真仓库基线必须为空」这件事由 `checkBareEntryComparisons` 按 `root`
 *   是否为本仓库来施加，并另有一条**只读**自检用例直接断言真仓库那份文件。
 */
export function bareRatchetErrors(entries, raw, { maxEntries = BARE_BASELINE_MAX_ENTRIES } = {}) {
  const errors = [];
  const count = Object.keys(entries).length;
  const ratchet = raw && typeof raw === "object" && !Array.isArray(raw) ? raw.$ratchet : null;
  const declared = ratchet && typeof ratchet === "object" && !Array.isArray(ratchet)
    ? ratchet.maxEntries
    : undefined;
  if (!Number.isInteger(declared)) {
    errors.push(
      `${BARE_BASELINE_FILE} 的 \`$ratchet.maxEntries\` 缺失或不是整数 —— ` +
        `条目上限必须是**记录式棘轮**（与实际条目数严格相等，当前应为 ${count}）：` +
        `静态常量会让「删一条 + 加一条」免费通过，归零后随时被重新填满。`,
    );
    return errors;
  }
  if (declared > maxEntries) {
    errors.push(
      `${BARE_BASELINE_FILE} 的 \`$ratchet.maxEntries\` = ${declared} 超过条目上界 ` +
        `${maxEntries} —— R14/task-56 已把基线迁空，**不许再开闸**。` +
        `\n      处置：真需要新登记，先证明它不是「换成 isMainEntry 就能修」的裸比较；` +
        `确属保留则同批上调本值并在 review 里写明理由（这是一次显式的放宽动作，不是顺手改数字）。`,
    );
  }
  if (count !== declared) {
    errors.push(
      `${BARE_BASELINE_FILE} 条目数 ${count} 与 \`$ratchet.maxEntries\` = ${declared} **不相等** —— ` +
        (count < declared
          ? `删掉了条目 ⇒ **必须同批把 \`$ratchet.maxEntries\` 下调到 ${count}**（否则「删一条 + 加一条」免费通过）。`
          : `加了条目 ⇒ **必须显式上调 \`$ratchet.maxEntries\` 到 ${count}**（可见的、需要理由的动作）。`),
    );
  }
  if (count > maxEntries) {
    // 点名具体条目：只说「超了 N 条」时，读的人还得自己去 diff 才知道是谁被塞回来了。
    errors.push(
      `${BARE_BASELINE_FILE} 有 ${count} 条登记，超过条目上界 ${maxEntries} —— ` +
        `裸入口比较必须走 isMainEntry，不允许重新登记成 known。` +
        `\n      当前条目：${Object.keys(entries).join("、")}`,
    );
  }
  return errors;
}

/** `ALLOW:` 理由的最小长度（照抄 check-size-caps.mjs）。 */
const MIN_ALLOW_REASON = 12;

/** main-guard 的两种等价写法（本仓既有两种都用过）。 */
const GUARD_PATTERNS = [
  /process\.argv\[1\][\s\S]{0,120}import\.meta\.url/,
  /import\.meta\.url[\s\S]{0,120}process\.argv\[1\]/,
];

/**
 * 「本文件身份」的字面形态（判据 ④ 的一侧）。
 *
 * `import.meta.filename` 也收：它同样由 ESM loader 解析成 realpath，与 `argv[1]`
 * 的字面路径有**完全相同**的差异（`agent-context-token-audit` 就是这么写的）。
 */
const SELF_LITERAL_RE =
  /import\.meta\.(?:url|filename)\b|fileURLToPath\(\s*import\.meta\.url\s*\)/;

/** 另一侧：`argv[1]`（含 `pathToFileURL(process.argv[1])` 形态）。 */
const ARGV_RE = /process\.argv\[1\]/;

const CMP_RE = /===|!==/g;

/** 扫描面：`scripts/` + `packages/<pkg>/scripts/` + `apps/<app>/scripts/` + `examples/**`。 */
function scanRoots(root) {
  const dirs = [join(root, "scripts")];
  const packagesDir = join(root, "packages");
  if (existsSync(packagesDir)) {
    for (const entry of readdirSync(packagesDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const scripts = join(packagesDir, entry.name, "scripts");
      if (existsSync(scripts)) dirs.push(scripts);
    }
  }
  // R4/task-20：扫描面扩到 `apps/*/scripts/**` 与 `examples/**`。
  // 这两处是**其它 owner 的目录树**：判据只读扫描，命中项一律登记进基线（不在
  // 本守卫里改别人的文件）。扩面不这么做的话，「apps 下的裸入口」是一块
  // 从来没被任何人量过的盲区 —— 而 apps/admin-web 的截图/走查脚本正是
  // 「cron/CI 里跑、没人看输出」的那一类。
  const appsDir = join(root, "apps");
  if (existsSync(appsDir)) {
    for (const entry of readdirSync(appsDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const scripts = join(appsDir, entry.name, "scripts");
      if (existsSync(scripts)) dirs.push(scripts);
    }
  }
  // `examples/**` 整棵递归（含 `examples/scripts/` 与 `examples/<示例>/scripts/`）。
  // 只推 `examples` 一个根就够 —— 子目录会被 `walk` 递归覆盖，再推子目录会让
  // 同一文件被数两遍（`max` 会凭空翻倍）。重复文件由 `collectBareEntryComparisons`
  // 的绝对路径去重兜底。
  const examplesDir = join(root, "examples");
  if (existsSync(examplesDir)) dirs.push(examplesDir);
  return dirs;
}

/**
 * 走目录。
 *
 * `extensions` 区分两个判据的扫描面：
 * · 判据 ①~③（main-guard 本体）**仍只扫 `.mjs`** —— 那是 R46 以来的口径，
 *   扩到 `.cjs/.js` 会平白多出「无 export 却未登记豁免」的红（如
 *   `scripts/verify-config.cjs`），那是**改判据造红**，不属于本轮的收口范围；
 * · 判据 ④（裸入口比较）扫 `.mjs/.js/.cjs` —— 同一个 bug 与扩展名无关，
 *   而且 CJS 里 `require.main === module` 是**合法**形态（判据不咬它）。
 */
function walk(dir, out = [], extensions = /\.mjs$/) {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, name.name);
    if (name.isDirectory()) {
      if (name.name !== "node_modules") walk(abs, out, extensions);
    } else if (extensions.test(name.name)) {
      out.push(abs);
    }
  }
  return out;
}

/**
 * 把「不是代码」的部分抹成等长空格，**只留代码**。
 *
 * 判据 ④ 是在**源码文本**上找「两个操作数严格相等」，所以必须先分清
 * 哪些字符是代码、哪些只是文字。三种都抹掉：
 *   · 注释（`//` / `/* *​/`）；
 *   · 单/双引号字符串；
 *   · **正则字面量**（`/["']/` 这类含引号的正则若不识别，会把后面整段源码
 *     误吞进"字符串"—— 实测 `check-docs.mjs` 的入口判定就是这样被抹没的）；
 * **保留模板字面量的 `${…}` 表达式部分**（`` `file://${process.argv[1]}` `` 的
 * argv[1] 在模板里，整段抹掉会把 E 形态整族漏判 —— 实测 4 处）。
 *
 * 为什么不用现成的 `stripComments` / `stripCommentsAndStrings`：
 * 前者不认正则字面量（会被含引号的正则带偏），后者连模板一起抹（漏 E 形态），
 * 且两者都不区分「字符串里的坏例子」与「真的坏代码」。本函数是这两者的并集
 * 减去各自盲区，等长输出保证行号不漂。
 *
 * 正则字面量的起点用「前一个有效字符」启发式判断（与
 * `scripts/lib/agent-coverage.mjs` 的 `stripCommentsAndStrings` 同一判据）：
 * 标识符/数字/右括号之后的 `/` 是除号，其余是正则。
 *
 * @param {string} src 源码
 * @returns {string} 与输入等长、换行位置不变的「仅代码」文本
 */
export function codeOnly(src) {
  const s = String(src ?? "");
  const n = s.length;
  const out = [];
  const blank = (ch) => (ch === "\n" ? "\n" : " ");
  let i = 0;
  let prev = ""; // 上一个有效字符（用于区分除号与正则起点）
  const push = (ch) => {
    out.push(ch);
    if (!/\s/.test(ch)) prev = ch;
  };
  const pushBlank = (ch) => {
    out.push(blank(ch));
  };

  while (i < n) {
    const c = s[i];
    const c2 = s[i + 1];

    // 行注释
    if (c === "/" && c2 === "/") {
      while (i < n && s[i] !== "\n") {
        pushBlank(s[i]);
        i += 1;
      }
      continue;
    }
    // 块注释（换行保留）
    if (c === "/" && c2 === "*") {
      pushBlank("/");
      pushBlank("*");
      i += 2;
      while (i < n && !(s[i] === "*" && s[i + 1] === "/")) {
        pushBlank(s[i]);
        i += 1;
      }
      if (i < n) {
        pushBlank("*");
        pushBlank("/");
        i += 2;
      }
      continue;
    }
    // 单/双引号字符串：整段抹掉
    if (c === '"' || c === "'") {
      const quote = c;
      pushBlank(c);
      i += 1;
      while (i < n) {
        if (s[i] === "\\") {
          pushBlank(s[i]);
          if (i + 1 < n) pushBlank(s[i + 1]);
          i += 2;
          continue;
        }
        const done = s[i] === quote;
        pushBlank(s[i]);
        i += 1;
        if (done) break;
      }
      continue;
    }
    // 模板字面量：文本部分抹掉，`${…}` 里的表达式保留（可嵌套花括号）
    if (c === "`") {
      pushBlank(c);
      i += 1;
      while (i < n) {
        if (s[i] === "\\") {
          pushBlank(s[i]);
          if (i + 1 < n) pushBlank(s[i + 1]);
          i += 2;
          continue;
        }
        if (s[i] === "`") {
          pushBlank(s[i]);
          i += 1;
          break;
        }
        if (s[i] === "$" && s[i + 1] === "{") {
          push("$");
          push("{");
          i += 2;
          let depth = 1;
          while (i < n && depth > 0) {
            const d = s[i];
            if (d === "{") depth += 1;
            else if (d === "}") {
              depth -= 1;
              if (depth === 0) {
                pushBlank(d);
                i += 1;
                break;
              }
            }
            push(d);
            i += 1;
          }
          continue;
        }
        pushBlank(s[i]);
        i += 1;
      }
      continue;
    }
    // 正则字面量：`/` 前面是「值」⇒ 除号；否则按正则扫到收尾 `/` + flags
    if (c === "/" && !/[A-Za-z0-9_$)\]]/.test(prev)) {
      pushBlank(c);
      i += 1;
      let closed = false;
      while (i < n) {
        if (s[i] === "\\") {
          pushBlank(s[i]);
          if (i + 1 < n) pushBlank(s[i + 1]);
          i += 2;
          continue;
        }
        if (s[i] === "[") {
          // 字符类里的 `/` 不结束正则
          pushBlank(s[i]);
          i += 1;
          while (i < n && s[i] !== "]") {
            if (s[i] === "\\") {
              pushBlank(s[i]);
              if (i + 1 < n) pushBlank(s[i + 1]);
              i += 2;
              continue;
            }
            if (s[i] === "\n") break;
            pushBlank(s[i]);
            i += 1;
          }
          if (i < n && s[i] === "]") {
            pushBlank(s[i]);
            i += 1;
          }
          continue;
        }
        if (s[i] === "/") {
          pushBlank(s[i]);
          i += 1;
          closed = true;
          break;
        }
        if (s[i] === "\n") break;
        pushBlank(s[i]);
        i += 1;
      }
      if (closed) {
        while (i < n && /[a-z]/i.test(s[i])) {
          pushBlank(s[i]);
          i += 1;
        }
      }
      continue;
    }

    push(c);
    i += 1;
  }
  return out.join("");
}

/**
 * 文件内「指向本文件身份」的常量名（判据 ④ 的别名侧）。
 *
 * 收 `const X = fileURLToPath(import.meta.url)` 与它的 `resolve(...)` /
 * `dirname(...)` 包装 —— 三种都被本仓真实用来判入口（或误判入口）。
 */
export function selfAliases(code) {
  const names = new Set();
  const decl = /(?:^|\n)[ \t]*(?:const|let|var)[ \t]+([A-Za-z_$][\w$]*)[ \t]*=[ \t]*([^\n;]+)/g;
  for (const m of code.matchAll(decl)) {
    if (SELF_LITERAL_RE.test(m[2])) names.add(m[1]);
  }
  return names;
}

/**
 * 取 `===` / `!==` **左侧**的「一个操作数」。
 *
 * 不能简单取「前 160 字符」：那样 `a && b === c` 里的 `a` 也会被算进左操作数，
 * 于是 `process.argv[1] && isMainEntry(import.meta.url)` 这种**已经合规**的写法
 * 会被误判（`===` 属于 `typeof process.argv[1] === "string"` 那个子表达式）。
 * 正确的边界是：从 `===` 往左扫，遇到顶层 `&&` / `||` / `?` / `:` / `,` / `;` /
 * `(`（且括号深度为 0）就停 —— 那些是「相邻表达式」的分界，不是操作数的一部分。
 */
function leftOperand(line, eqIndex) {
  let depth = 0;
  for (let i = eqIndex - 1; i >= 0; i -= 1) {
    const ch = line[i];
    if (ch === ")" || ch === "]") depth += 1;
    else if (ch === "(" || ch === "[") {
      if (depth === 0) return line.slice(i + 1, eqIndex);
      depth -= 1;
    } else if (depth === 0 && (ch === ";" || ch === "," || ch === "?" || ch === ":")) {
      return line.slice(i + 1, eqIndex);
    } else if (depth === 0 && (ch === "&" || ch === "|")) {
      return line.slice(i + 1, eqIndex);
    } else if (depth === 0 && ch === "\n") {
      return line.slice(i + 1, eqIndex);
    }
  }
  return line.slice(0, eqIndex);
}

/** 取 `===` / `!==` **右侧**的一个操作数（同一套边界规则，向右扫）。 */
function rightOperand(line, start) {
  let depth = 0;
  for (let i = start; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === "(" || ch === "[") depth += 1;
    else if (ch === ")" || ch === "]") {
      // 深度归零的**这个**右括号属于操作数本身（`resolve(fileURLToPath(import.meta.url))`），
      // 必须包进来 —— 少一个 `)` 会让 SELF_LITERAL_RE 匹配不上，整族漏判。
      if (depth === 0) return line.slice(start, i + 1);
      depth -= 1;
    } else if (depth === 0 && (ch === ";" || ch === "," || ch === "?" || ch === ":")) {
      return line.slice(start, i);
    } else if (depth === 0 && (ch === "&" || ch === "|")) {
      return line.slice(start, i);
    } else if (depth === 0 && ch === "\n") {
      return line.slice(start, i);
    }
  }
  return line.slice(start);
}

/**
 * 找出一行里「本文件身份 × argv[1]」的裸严格比较。
 *
 * 判的是**两个操作数**，不是「附近出现过」：`process.argv[1] && isMainEntry(import.meta.url)`
 * 合规（`&&` 左操作数里没有 `===`），`typeof process.argv[1] === "string" && isMainEntry(...)`
 * 也合规（`===` 两侧是 `typeof process.argv[1]` 与字符串字面量，都不匹配）。
 *
 * @returns {{op: string, side: "left"|"right"}[]} 命中位置（用于报错文案）
 */
export function bareComparisonsInLine(line, aliases = new Set()) {
  const hits = [];
  const selfRe = aliases.size
    ? new RegExp(`(?:${SELF_LITERAL_RE.source})|(?:\\b(?:${[...aliases].join("|")})\\b)`)
    : SELF_LITERAL_RE;
  for (const m of line.matchAll(CMP_RE)) {
    const left = leftOperand(line, m.index);
    const right = rightOperand(line, m.index + m[0].length);
    const leftIsArgv = ARGV_RE.test(left);
    const leftIsSelf = selfRe.test(left);
    const rightIsArgv = ARGV_RE.test(right);
    const rightIsSelf = selfRe.test(right);
    if ((leftIsArgv && rightIsSelf) || (leftIsSelf && rightIsArgv)) {
      hits.push({ op: m[0], side: leftIsArgv ? "left" : "right" });
    }
  }
  return hits;
}

/**
 * 该行（或其上方 3 行的注释块）是否有带理由的 `ALLOW:`。
 *
 * ⚠️ 理由必须用 `[ \t]*` 取（不能用 `\s*`）：`\s` 含换行，会把**下一行代码**
 * 当成理由 —— 那样光秃秃的 `ALLOW:` 也能靠下一行代码"凑够" 12 字符。
 */
export function hasAllowWithReason(lines, lineNo) {
  const ctx = lines.slice(Math.max(0, lineNo - 4), lineNo).join("\n");
  const m = /ALLOW:[ \t]*(.*)$/m.exec(ctx);
  if (!m) return false;
  return m[1].trim().length >= MIN_ALLOW_REASON;
}

/**
 * 扫描面清单（**去重** + 按根分组）。
 *
 * 去重的理由不是洁癖：`examples` 是整棵推入的根，若将来有人再单独推
 * `examples/scripts`，同一文件会进两次 ⇒ 该文件的裸比较被数两遍 ⇒ 基线 `max`
 * 凭空翻倍。那是一个「扫描面」bug 变成一条「棘轮悄悄放宽」的假绿。
 *
 * 按根分组是给 `--update` 写 `$comment` 用的：**必须能证明 apps/examples 真的被扫过**
 * （逐根给出「几个文件 / 几处命中」），否则「零命中」与「没扫」在文件里长得一样。
 *
 * @param {string} root 仓库根
 * @returns {{all: string[], perRoot: {label: string, files: number}[]}}
 */
export function scanFileList(root) {
  const seen = new Set();
  const all = [];
  const perRoot = [];
  for (const dir of scanRoots(root)) {
    const fresh = walk(dir, [], /\.(?:mjs|js|cjs)$/).filter((abs) => !seen.has(abs));
    for (const abs of fresh) seen.add(abs);
    all.push(...fresh);
    perRoot.push({ label: relative(root, dir).split("\\").join("/") || ".", files: fresh.length });
  }
  return { all, perRoot };
}

/**
 * 源文本缓存：判据 ④/⑤/⑥ 扫的是**同一批文件**，每个判据各读一遍、各跑一遍
 * `codeOnly` 是纯重复劳动（262 个文件约 100ms × 3）。键是绝对路径，值 =
 * `{ source, code }`。
 *
 * ⚠️ **只缓存源码，不缓存基线 JSON**：`--update` 会在同一个进程里「写基线 →
 * 立刻复读」，缓存基线会把刚写出去的表读成旧的 —— 那正是本仓最贵的假绿形态。
 * 源码在一次进程生命周期内不会变（`--update` 只写基线），所以缓存是安全的。
 */
const SOURCE_CACHE = new Map();

function readSourceCached(abs) {
  const hit = SOURCE_CACHE.get(abs);
  if (hit) return hit;
  const source = readFileSync(abs, "utf8");
  const value = { source, code: codeOnly(source) };
  SOURCE_CACHE.set(abs, value);
  return value;
}

/**
 * 收集一棵树里的全部裸入口比较。
 *
 * @param {string} root 仓库根
 * @returns {{file: string, line: number, op: string, text: string}[]}
 */
export function collectBareEntryComparisons(root) {
  const found = [];
  const { all: files } = scanFileList(root);
  for (const abs of files) {
    const rel = relative(root, abs).split("\\").join("/");
    // 先剥注释：注释里写的「A === B」是文档，不是判据对象。
    // **保留字符串**：`import.meta.url === \`file://${process.argv[1]}\`` 的
    // argv[1] 就在模板字面量里，剥掉字符串会把这一族整族漏掉（实测 6 处）。
    const { source, code } = readSourceCached(abs);
    const codeLines = code.split("\n");
    const rawLines = source.split("\n");
    const aliases = selfAliases(code);
    for (let i = 0; i < codeLines.length; i += 1) {
      // 窗口：本行；若 `===` 断行，则并上下一行；若本行以运算符起首，则并上一行。
      let window = codeLines[i];
      let lineNo = i + 1;
      const trimmed = codeLines[i].trim();
      if (/^(?:===|!==)$/.test(trimmed) && i > 0) {
        window = `${codeLines[i - 1]}\n${codeLines[i]}`;
        lineNo = i;
      } else if (/(?:===|!==)$/.test(trimmed) && i + 1 < codeLines.length) {
        window = `${codeLines[i]}\n${codeLines[i + 1]}`;
      }
      const hits = bareComparisonsInLine(window, aliases);
      if (hits.length === 0) continue;
      if (hasAllowWithReason(rawLines, lineNo)) continue;
      found.push({
        file: rel,
        line: lineNo,
        op: hits[0].op,
        text: rawLines[lineNo - 1]?.trim().slice(0, 160) ?? "",
      });
    }
  }
  return found;
}

/**
 * 文件内「指向 `process.argv[1]`」的常量名（判据 ⑤ 的 argv 侧别名）。
 *
 * 只认**直接赋值**（`const ENTRY = process.argv[1]` / `resolve(process.argv[1])`）。
 * 刻意**不做别名闭包**：实测闭包会把 `const root = resolve(HERE, "..")` 一类普通
 * 路径变量也算成「本文件身份」，于是 `root === other` 这种正常比较会被误判成盲区
 * —— 误报会把判据逼成一堆 `ALLOW` 噪声，最后没人再看它。而头注登记的「拆成三行」
 * 形态两侧都是**直接别名**（`const a = fileURLToPath(import.meta.url)` /
 * `const b = process.argv[1]` / `a === b`），直接别名就够覆盖它。
 */
export function argvAliases(code) {
  const names = new Set();
  const decl = /(?:^|\n)[ \t]*(?:const|let|var)[ \t]+([A-Za-z_$][\w$]*)[ \t]*=[ \t]*([^\n;]+)/g;
  for (const m of code.matchAll(decl)) if (ARGV_RE.test(m[2])) names.add(m[1]);
  return names;
}

/** 源码里第 `idx` 个字符所在的行号（1-based）。 */
function lineAt(code, idx) {
  let line = 1;
  for (let i = 0; i < idx && i < code.length; i += 1) if (code[i] === "\n") line += 1;
  return line;
}

/**
 * 取 `open`（一个 `(` 的下标）起的**顶层实参**（按顶层逗号切；深度 0 遇换行就停）。
 * `codeOnly` 已把字符串/正则抹成空格，所以这里只要数括号。
 */
function callArgsAt(code, open) {
  const args = [];
  let depth = 0;
  let start = open + 1;
  for (let i = open + 1; i < code.length; i += 1) {
    const ch = code[i];
    if (ch === "(" || ch === "[" || ch === "{") depth += 1;
    else if (ch === ")" || ch === "]" || ch === "}") {
      if (depth === 0) {
        args.push(code.slice(start, i));
        return args;
      }
      depth -= 1;
    } else if (ch === "," && depth === 0) {
      args.push(code.slice(start, i));
      start = i + 1;
    } else if (ch === "\n" && depth === 0) {
      args.push(code.slice(start, i));
      return args;
    }
  }
  return args;
}

/**
 * 判据 ⑤：**盲区抽样** —— 真扫 ④ 看不见的三类等价写法。
 *
 * 头注登记的三条盲区（拆行比较 / `Object.is` / `localeCompare`）此前只是散文；
 * 本函数把它们变成可判定的扫描面：命中非 0 且未登记 ⇒ 红并点名 `文件:行`。
 *
 * 判据口径与 ④ 对齐：只在**代码**上扫（`codeOnly` 抹掉注释/字符串/正则），
 * 只看「本文件身份 × `process.argv[1]`」这一对操作数（含文件内直接别名），
 * 支持行内 `ALLOW: <≥12 字理由>`。
 *
 * @param {string} root 仓库根
 * @returns {{file: string, line: number, kind: string, text: string}[]}
 */
export function collectBlindSpotHits(root) {
  const found = [];
  const { all: files } = scanFileList(root);
  for (const abs of files) {
    const rel = relative(root, abs).split("\\").join("/");
    const { source, code } = readSourceCached(abs);
    const rawLines = source.split("\n");
    const self = selfAliases(code);
    const argv = argvAliases(code);
    const selfRe = self.size
      ? new RegExp(`(?:${SELF_LITERAL_RE.source})|(?:\\b(?:${[...self].join("|")})\\b)`)
      : SELF_LITERAL_RE;
    const argvRe = argv.size
      ? new RegExp(`(?:${ARGV_RE.source})|(?:\\b(?:${[...argv].join("|")})\\b)`)
      : ARGV_RE;
    const seen = new Set();
    const addAt = (kind, line) => {
      if (seen.has(line)) return;
      seen.add(line);
      if (hasAllowWithReason(rawLines, line)) return;
      found.push({
        file: rel,
        line,
        kind,
        text: rawLines[line - 1]?.trim().slice(0, 160) ?? "",
      });
    };
    const add = (kind, index) => addAt(kind, lineAt(code, index));

    // 形态一：Object.is(自身身份, argv[1])（任一侧、含别名）
    for (const m of code.matchAll(/Object\s*\.\s*is\s*\(/g)) {
      const args = callArgsAt(code, m.index + m[0].length - 1);
      if (args.length !== 2) continue;
      const [a, b] = args;
      if ((selfRe.test(a) && argvRe.test(b)) || (argvRe.test(a) && selfRe.test(b))) {
        add("object-is", m.index);
      }
    }

    // 形态二：<自身身份>.localeCompare(<argv[1]>)（任一侧、含别名）
    for (const m of code.matchAll(/\.\s*localeCompare\s*\(/g)) {
      const args = callArgsAt(code, m.index + m[0].length - 1);
      if (args.length < 1) continue;
      const before = code.slice(Math.max(0, m.index - 200), m.index);
      const recv = leftOperand(before, before.length);
      if ((selfRe.test(recv) && argvRe.test(args[0])) || (argvRe.test(recv) && selfRe.test(args[0]))) {
        add("locale-compare", m.index);
      }
    }

    // 形态三：拆行比较 —— 两侧都是**直接别名**的 === / !==。
    // 含字面量的比较是 ④ 的面，这里跳过（避免同一处报两遍）。
    if (self.size > 0 && argv.size > 0) {
      const lines = code.split("\n");
      for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i];
        if (SELF_LITERAL_RE.test(line) || ARGV_RE.test(line)) continue;
        for (const m of line.matchAll(/===|!==/g)) {
          const left = line.slice(0, m.index).match(/(?:^|[^.\w$])([A-Za-z_$][\w$]*)\s*$/);
          const right = line.slice(m.index + 3).match(/^\s*([A-Za-z_$][\w$]*)(?![.\w$])/);
          if (!left || !right) continue;
          const a = left[1];
          const b = right[1];
          if ((self.has(a) && argv.has(b)) || (argv.has(a) && self.has(b))) {
            addAt("split-compare", i + 1);
          }
        }
      }
    }
  }
  return found;
}

/** `import … isMainEntry … from`（**含多行 import**；`[^;]*?` 不会跨过语句分号）。 */
const IS_MAIN_ENTRY_IMPORT_RE = /import\s+([^;]*?)\bfrom\b/g;

/** 同文件定义 `isMainEntry` 的四种形态（含解构 require / 动态 import）。 */
const IS_MAIN_ENTRY_DEF_RES = [
  /\bfunction\s+isMainEntry\b/,
  /\bclass\s+isMainEntry\b/,
  /\b(?:const|let|var)\s+isMainEntry\b/,
  /\b(?:const|let|var)\s*\{[^}]*\bisMainEntry\b[^}]*\}\s*=/,
];

/** 裸调用 `isMainEntry(`：`x.isMainEntry(` 是命名空间成员，不算（它需要的是 import * as x）。 */
const IS_MAIN_ENTRY_CALL_RE = /(^|[^.\w$])isMainEntry\s*\(/g;

/**
 * 判据 ⑥：**用了 `isMainEntry(` 但既没 import 也没同文件定义**。
 *
 * 这类错误 `node --check` 抓不到（语法合法、标识符未定义），只在运行到那一行时
 * 抛 `ReferenceError` —— 而入口判定恰好是脚本的第一行逻辑，等于整个脚本静默崩掉。
 *
 * 判据口径：`codeOnly` 后找**裸调用**；若文件里有 `import … isMainEntry … from`
 * （**多行 import 也算**，`scripts/lib/guard-selftest.selftest.mjs` 就是这种形态，
 * 用单行 grep 会误报）或同文件定义，则通过。行内 `ALLOW: <≥12 字理由>` 可豁免。
 *
 * @param {string} root 仓库根
 * @returns {{file: string, line: number, text: string}[]}
 */
export function collectUnimportedIsMainEntry(root) {
  const found = [];
  const { all: files } = scanFileList(root);
  for (const abs of files) {
    const rel = relative(root, abs).split("\\").join("/");
    const { source, code } = readSourceCached(abs);
    const calls = [...code.matchAll(IS_MAIN_ENTRY_CALL_RE)];
    if (calls.length === 0) continue;
    const imported = [...code.matchAll(IS_MAIN_ENTRY_IMPORT_RE)].some((m) =>
      /\bisMainEntry\b/.test(m[1]),
    );
    if (imported) continue;
    if (IS_MAIN_ENTRY_DEF_RES.some((re) => re.test(code))) continue;
    const rawLines = source.split("\n");
    const seen = new Set();
    for (const m of calls) {
      const line = lineAt(code, m.index + m[1].length);
      if (seen.has(line)) continue;
      seen.add(line);
      if (hasAllowWithReason(rawLines, line)) continue;
      found.push({
        file: rel,
        line,
        text: rawLines[line - 1]?.trim().slice(0, 160) ?? "",
      });
    }
  }
  return found;
}

/**
 * 判据 ④：裸比较必须走 `isMainEntry`。
 *
 * @returns {{errors: string[], stats: object}}
 */
function checkBareEntryComparisons(root, today = utcDay()) {
  const errors = [];
  const hits = collectBareEntryComparisons(root);
  const perFile = new Map();
  for (const hit of hits) perFile.set(hit.file, (perFile.get(hit.file) ?? 0) + 1);

  const baseline = readRatchetBaseline({
    root,
    rel: BARE_BASELINE_FILE,
    kind: "map",
    label: "裸入口比较基线",
    maxEntries: 400,
  });
  if (baseline.error) {
    errors.push(baseline.error);
    return { errors, stats: { hits: hits.length, files: perFile.size, registered: 0 } };
  }

  const entries = baseline.map ?? {};
  const live = new Set(perFile.keys());

  // 判据 ④ 的**记录式棘轮**（R14/task-56）：归零不是一次性事件，是状态。
  // 没有这几行，「--update + 三件套」就能把一条裸比较合法地登记回去，而基线
  // 从 0 变回 1 时**没有任何东西会红**。
  //
  // 地板（`BARE_BASELINE_MAX_ENTRIES = 0`）**只对真仓库施加**：自检的夹具树
  // 必须能在 `entries` 里有条目的情况下测 max/下调/过期这些机制（夹具不是交付物）。
  // 「真仓库那份基线必须为空」由 selftest 的 ④-q 直接断言真实文件兜底 —— 那里
  // 才是「归零是状态」这句话的证据。
  errors.push(
    ...bareRatchetErrors(entries, baseline.raw, {
      maxEntries: isSelfRepo(root) ? BARE_BASELINE_MAX_ENTRIES : Number.POSITIVE_INFINITY,
    }),
  );

  for (const [file, count] of perFile) {
    const entry = entries[file];
    const sample = hits.find((h) => h.file === file);
    const detail = `有 ${count} 处（首处 ${file}:${sample.line}：${sample.text}）`;
    if (!entry) {
      errors.push(
        renderOverLimit({
          key: file,
          detail,
          rel: BARE_BASELINE_FILE,
          fix:
            `改法：换成 \`if (process.argv[1] && isMainEntry(import.meta.url))\`（from "./lib/script-entry.mjs"）。` +
            `\n      确属必须保留（例如文档里的反例）就写行内 \`ALLOW: <≥${MIN_ALLOW_REASON} 字理由>\`。`,
        }),
      );
      continue;
    }
    const cmp = compareEntry({
      at: file,
      noun: "登记",
      entry,
      rel: BARE_BASELINE_FILE,
      label: "裸入口比较基线",
      requiredFields: ["owner", "review_by", "why"],
      minLength: { why: MIN_ALLOW_REASON },
      today,
      live: true,
      value: count,
      ceiling: Number(entry.max),
    });
    if (cmp.incomplete) errors.push(cmp.incomplete);
    if (cmp.badDate) errors.push(cmp.badDate);
    for (const f of cmp.findings) if (f !== cmp.incomplete && f !== cmp.badDate) errors.push(f);
    if (!Number.isInteger(entry.max) || entry.max < 1) {
      errors.push(`${file} 的 max 非法：${JSON.stringify(entry.max)}（必须是 ≥1 的整数）。`);
    } else if (count > entry.max) {
      errors.push(
        renderOverLimit({
          key: file,
          detail: `${detail}，超过登记上限 max=${entry.max}`,
          rel: BARE_BASELINE_FILE,
          fix: "修法：把多出来的裸比较换成 isMainEntry；确实要保留就同步上调 max 并在 why 里写清理由。",
        }),
      );
    } else if (count < entry.max) {
      errors.push(
        `${file} 的裸比较已降到 ${count} 处，但基线仍写 max=${entry.max} —— 棘轮只减不增：` +
          `请把 max 改成 ${count}（或删掉条目），否则基线会变成永久豁免。`,
      );
    }
    if (cmp.expired) errors.push(renderExpired({ at: file, entry, today }));
  }

  // 反向清扫：基线里登记了、但文件已经不违规（或文件没了）⇒ 该删条目 / 基线腐烂。
  for (const file of Object.keys(entries)) {
    if (live.has(file)) continue;
    if (!existsSync(join(root, file))) {
      errors.push(
        renderRot({ rel: BARE_BASELINE_FILE, key: file, detail: "但那个文件已经不存在了" }),
      );
    } else {
      errors.push(
        renderStale({
          rel: BARE_BASELINE_FILE,
          key: file,
          detail: "但该文件已经没有任何裸入口比较了",
          fix: "修法：删掉这一条（棘轮只减不增）。",
        }),
      );
    }
  }

  return {
    errors,
    stats: { hits: hits.length, files: perFile.size, registered: Object.keys(entries).length },
  };
}

/**
 * 判据 ⑤/⑥ 共用的「期望为 0」棘轮：`<文件>` → 允许的命中处数 `max`。
 *
 * 与 ④ 的 `entries` 同一套语义（未登记 ⇒ 红并点名 `文件:行`；实测 < max ⇒ 红，
 * 要求下调；文件没了/不再命中 ⇒ 红，该删条目；缺 owner/review_by/why、
 * why < 12 字、review_by 非法或过期 ⇒ 红）。差别只在**基线文件与表名**。
 *
 * @returns {{errors: string[], stats: {hits: number, files: number, registered: number}}}
 */
function checkKnownPerFile({ root, entriesKey, label, noun, hits, today, fix, tag = "" }) {
  const errors = [];
  const perFile = new Map();
  for (const hit of hits) perFile.set(hit.file, (perFile.get(hit.file) ?? 0) + 1);
  const baseline = readRatchetBaseline({
    root,
    rel: BLIND_BASELINE_FILE,
    kind: "map",
    entriesKey,
    label,
    maxEntries: 200,
  });
  if (baseline.error) {
    return {
      errors: [baseline.error],
      stats: { hits: hits.length, files: perFile.size, registered: 0 },
    };
  }
  const entries = baseline.map ?? {};
  const live = new Set(perFile.keys());

  for (const [file, count] of perFile) {
    const sample = hits.find((h) => h.file === file);
    const kindNote = sample.kind ? `，形态 ${sample.kind}（${BLIND_FORMS[sample.kind] ?? sample.kind}）` : "";
    const detail = `${tag}有 ${count} 处（首处 ${file}:${sample.line}${kindNote}：${sample.text}）`;
    const entry = entries[file];
    if (!entry) {
      errors.push(renderOverLimit({ key: file, detail, rel: BLIND_BASELINE_FILE, fix }));
      continue;
    }
    const cmp = compareEntry({
      at: file,
      noun,
      entry,
      rel: BLIND_BASELINE_FILE,
      label,
      requiredFields: ["owner", "review_by", "why"],
      minLength: { why: MIN_ALLOW_REASON },
      today,
      live: true,
      value: count,
      ceiling: Number(entry.max),
    });
    if (cmp.incomplete) errors.push(cmp.incomplete);
    if (cmp.badDate) errors.push(cmp.badDate);
    for (const f of cmp.findings) if (f !== cmp.incomplete && f !== cmp.badDate) errors.push(f);
    if (!Number.isInteger(entry.max) || entry.max < 1) {
      errors.push(`${file} 的 max 非法：${JSON.stringify(entry.max)}（必须是 ≥1 的整数）。`);
    } else if (count > entry.max) {
      errors.push(
        renderOverLimit({
          key: file,
          detail: `${detail}，超过登记上限 max=${entry.max}`,
          rel: BLIND_BASELINE_FILE,
          fix,
        }),
      );
    } else if (count < entry.max) {
      errors.push(
        `${file} 的命中已降到 ${count} 处，但基线仍写 max=${entry.max} —— 棘轮只减不增：` +
          `请把 max 改成 ${count}（或删掉条目），否则这条登记会变成永久豁免。`,
      );
    }
    if (cmp.expired) errors.push(renderExpired({ at: file, entry, today }));
  }

  // 反向清扫：登记了但已经不再命中（或文件没了）⇒ 该删条目 / 基线腐烂。
  for (const file of Object.keys(entries)) {
    if (live.has(file)) continue;
    if (!existsSync(join(root, file))) {
      errors.push(
        renderRot({ rel: BLIND_BASELINE_FILE, key: file, detail: "但那个文件已经不存在了" }),
      );
    } else {
      errors.push(
        renderStale({
          rel: BLIND_BASELINE_FILE,
          key: file,
          detail: "但该文件已经没有这类命中了",
          fix: "修法：删掉这一条（棘轮只减不增）。",
        }),
      );
    }
  }

  return {
    errors,
    stats: { hits: hits.length, files: perFile.size, registered: Object.keys(entries).length },
  };
}

/**
 * 判据 ⑤：盲区抽样（拆行比较 / `Object.is` / `localeCompare`）必须仍为 0，
 * 或与 `script-main-guard-blindspots.json` 的 `blindSpots` 表登记一致。
 */
export function checkBlindSpots(root, today = utcDay()) {
  const hits = collectBlindSpotHits(root);
  return checkKnownPerFile({
    root,
    entriesKey: "blindSpots",
    label: "盲区抽样 known 基线",
    noun: "登记",
    hits,
    today,
    tag: "盲区抽样 ",
    fix:
      "改法：入口判定统一走 `if (process.argv[1] && isMainEntry(import.meta.url))`。" +
      `\n      确属文档里的反例就写行内 \`ALLOW: <≥${MIN_ALLOW_REASON} 字理由>\`；` +
      `确需保留就**人工**登记进 ${BLIND_BASELINE_FILE} 的 blindSpots（owner + review_by + why）。`,
  });
}

/**
 * 判据 ⑥：用了 `isMainEntry(` 但既没 import 也没同文件定义 ⇒ 红
 * （`node --check` 抓不到，运行到那一行就是 `ReferenceError`）。
 */
export function checkUnimportedIsMainEntry(root, today = utcDay()) {
  const hits = collectUnimportedIsMainEntry(root);
  return checkKnownPerFile({
    root,
    entriesKey: "unimported",
    label: "isMainEntry 未 import 的 known 基线",
    noun: "登记",
    hits,
    today,
    tag: "isMainEntry 未 import ",
    fix:
      `改法：\`import { isMainEntry } from "<相对路径>/lib/script-entry.mjs";\`（按文件位置调整）。` +
      `\n      确属反例就写行内 \`ALLOW: <≥${MIN_ALLOW_REASON} 字理由>\`；` +
      `确需保留就**人工**登记进 ${BLIND_BASELINE_FILE} 的 unimported（owner + review_by + why）。`,
  });
}

/**
 * 盲区表的**到期检查**（R12/task-49）。
 *
 * ## 为什么这条判据必须存在
 *
 * ⑤/⑥ 的 known 表是**空表**：两张表里一条登记都没有。空表 + 「条目级 review_by
 * 过期即红」= 一个永远不会红的不变量 —— 表里没有条目，就没有任何 review_by 可以
 * 过期。于是「盲区判据面本身要不要复核」这件事，在表为空时**完全没人守**：
 * 判据 ⑤ 只抽样 3 种等价形态，第 4 种形态（比如 `[a, b].includes(argv[1])`、
 * `argv[1].endsWith(基名)`、`new URL(argv[1], "file:").pathname === HERE`）出现时
 * 它不是「过期」，是**从来没人写过判据**。这两件事在文件里长得一样（都绿）。
 *
 * 所以到期检查的对象不是**条目**，是**表本身**：文件顶层写
 * `"review_by": "YYYY-MM-DD"` + `"owner"` + `"reviewWhy"`，过了那天就红，
 * 逼人重新审视「⑤ 的形态清单还够不够」。它与条目级 `review_by` 是两条独立的
 * 不变量（条目级管「这条例外还成立吗」，表级管「这张判据面还看得见吗」）。
 *
 * ## 为什么不是「升成 CI 独立 job」
 *
 * 独立 job 的**唯一**真实收益是「独立红/绿归因 + 独立超时」，代价是一个 job 的
 * 启动开销（checkout + setup-node ≈ 20s）和一条新的接线面。而本判据的实测耗时是
 * **0.3 秒**、零依赖、纯静态，且已经作为 `Script main-guard guard (R46)` step 在
 * `check-migrations` job 里跑。独立 job 能多得到的只有「红的时候一眼看出是它」——
 * 而 step 名字已经是 `Script main-guard guard (R46)`，红的时候 GitHub UI 直接
 * 指出是哪个 step 挂的。收益 ≈ 0，成本 = 一条新的 CI 接线（而
 * `check:guards-wired` 判据①② 对「同一脚本被两个 workflow 调用」不做去重，
 * 多接一次只是让接线面变宽）。**所以本轮不升 job，只加硬判据** —— 这也是任务书
 * 里「如果收益不明确，就不要做」的那条。
 *
 * @param {string} root 仓库根
 * @param {number} [today] 今天的 UTC 日序号
 * @returns {{errors: string[], stats: {reviewBy: string|null, owner: string|null, daysLeft: number|null}}}
 */
export function checkBlindTableExpiry(root, today = utcDay()) {
  const errors = [];
  const stats = { reviewBy: null, owner: null, daysLeft: null };
  const abs = join(root, BLIND_BASELINE_FILE);
  if (!existsSync(abs)) {
    // 文件缺失已由 ⑤-c 判结构红（同一条毛病不报两遍）。
    return { errors, stats };
  }
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(abs, "utf8"));
  } catch {
    // 不可解析同样由 ⑤-c 判结构红。
    return { errors, stats };
  }
  const owner = typeof parsed?.owner === "string" ? parsed.owner.trim() : "";
  const reviewBy = typeof parsed?.review_by === "string" ? parsed.review_by.trim() : "";
  const reviewWhy = typeof parsed?.reviewWhy === "string" ? parsed.reviewWhy.trim() : "";
  stats.owner = owner || null;
  stats.reviewBy = reviewBy || null;

  // 缺字段 ⇒ 红：一张没有期限的表 = 无限期豁免，与「条目缺 owner」同一条纪律。
  const missing = [];
  if (owner === "") missing.push("owner");
  if (reviewBy === "") missing.push("review_by");
  if (reviewWhy.length < MIN_ALLOW_REASON) missing.push(`reviewWhy（≥${MIN_ALLOW_REASON} 字）`);
  if (missing.length > 0) {
    errors.push(
      `${BLIND_BASELINE_FILE} 顶层缺少 ${missing.join("、")} —— 盲区表必须有主、有期限、` +
        `并写清「这次复核要重新审视什么」。缺了它就是一张**永不过期**的表：` +
        `表为空时条目级 review_by 永远没有对象可判，判据面本身从此没人再看一眼。`,
    );
  }

  const day = parseDayStrict(reviewBy);
  if (reviewBy !== "" && day === null) {
    errors.push(
      `${BLIND_BASELINE_FILE} 顶层的 review_by 不是合法 YYYY-MM-DD（收到 ${JSON.stringify(reviewBy)}）` +
        ` —— 没有可判定的复核期限，就等于无限期豁免。`,
    );
  } else if (day !== null) {
    stats.daysLeft = day - today;
    if (day < today) {
      errors.push(
        `${BLIND_BASELINE_FILE} 的**整表复核期限已过**（review_by = ${reviewBy}，今天 ${isoDayOf(today)}，` +
          `owner = ${owner || "（未写）"}）—— 过期不代表判据错了，代表当初答应复核的人没有复核。\n` +
        `      这张表管的是**判据面本身**（⑤ 只抽样 split-compare / object-is / locale-compare 三种等价形态）：` +
        `复核时要回答的是「还有没有第 4 种形态我们看不见」，而不是「表里的条目还成不成立」。\n` +
        `      修法：重新审视 ⑤ 的形态清单（必要时扩 collectBlindSpotHits），然后把 review_by 续期到下一个复核点；` +
        `不要只改日期不动判据 —— 那是把「过期」改成「还没过期」。`,
      );
    }
  }
  return { errors, stats };
}

/** 严格日历校验（同 ratchet-baseline 的 parseDay；本地留一份避免导出面变化）。 */
function parseDayStrict(value) {
  if (typeof value !== "string") return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const ms = Date.UTC(y, mo - 1, d);
  const back = new Date(ms);
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d) {
    return null;
  }
  return Math.floor(ms / 86_400_000);
}

/** 日序号 → `YYYY-MM-DD`（报错文案里点名「今天」用）。 */
function isoDayOf(day) {
  return new Date(day * 86_400_000).toISOString().slice(0, 10);
}

/**
 * `--update` 的**唯一**改写计划：按当前实测重算基线。
 *
 * ## 为什么需要它
 *
 * 判据 ④ 的棘轮要求「迁移一处 ⇒ 同步下调/删掉该条 max」。手工改 42 条登记 +
 * `$comment` 里的数字是**纯粹的机械劳动**，而机械劳动的错误方向是固定的：
 * 漏改一条 ⇒ 守卫红，于是下一个人为了让它绿，**顺手把 max 调大**。那一步是
 * 整条棘轮唯一真正的破口 —— 它不是 bug，是「为了绿而放宽判据」。
 *
 * 所以 `--update` 的目标不是「让人少改几个字」，而是**把下调/删除变成一键、
 * 把上调变成必须显式签字**：
 *
 *   ① **只降不升（默认）**：某文件实测 count < 旧 max ⇒ 写新 max（下调）；
 *      实测 count == 旧 max ⇒ 原样保留；文件已无命中 ⇒ **删条目**。
 *   ② **新增条目**（新出现的裸比较）⇒ 必须带 `--update-owner=<owner>`
 *      `--update-review-by=<YYYY-MM-DD>` `--update-why=<≥12 字理由>`，否则**拒绝写**。
 *      理由：新条目是「又欠了一笔债」，它必须从落盘那一刻起就有主有期限 ——
 *      否则 `--update` 会变成「一键把所有红都登记成绿」的关灯键。
 *   ③ **上调 max**（实测 count > 旧 max）⇒ **默认拒绝**，exit 非 0、一个字节都不写；
 *      必须 `--allow-raise=<理由>`（理由 ≥12 字）才写，且**理由原样进文件的 `why`**
 *      （`why` 里会追加 `[R4/task-20 --allow-raise] <理由>`），下次复核的人能看到
 *      「当初是谁、为什么把它调大的」。
 *   ④ **review_by / owner / why 跨 update 存活**：生成器只改 `max`，不洗字段。
 *      条目被删只因为「实测 0 处」。
 *   ⑤ **结构红 ⇒ 拒绝写**：扫描面塌方（`scripts/` 下 .mjs < 50）、基线文件不可解析、
 *      实测命中里出现**未登记文件且没给新增三件套** —— 任一命中 ⇒ exit 非 0 且
 *      **不落盘**。理由照抄 `check-atlas-counts.mjs` 的先例：`--update` 的价值是
 *      **机械同步**，不是**判断**；解析瞎了还照写 = 用错的数字覆盖对的数字，
 *      守卫从此永远绿，无论事实如何。
 *
 * 注意 ①③ 合起来的性质：**`--update` 不可能让「实测命中总数」变大而不留痕**。
 * 它要么删/降（自动），要么新增/上调（显式签字 + 理由进文件）。
 *
 * @param {object} options
 * @param {string} options.root 仓库根
 * @param {boolean} [options.allowRaise] 是否允许上调（缺省 false）
 * @param {string} [options.raiseReason] `--allow-raise` 的理由（allowRaise 时必填）
 * @param {object} [options.newEntry] 新增条目要用的字段（owner/review_by/why）
 * @param {number} [options.today] 今天的 UTC 日序号（新增条目期限校验用）
 * @returns {{ok: true, text: string, changes: string[], removed: string[],
 *            lowered: string[], raised: string[], added: string[]}
 *          | {ok: false, out: string[]}}
 */
export function planBaselineUpdate({
  root,
  allowRaise = false,
  raiseReason = "",
  newEntry = {},
  today = utcDay(),
} = {}) {
  const { all: files, perRoot } = scanFileList(root);
  // ⑤-a 扫描面塌方：只判 `scripts/` 那一根（apps/examples 在不同仓里可以合法为空，
  // 而 `scripts/` 空掉一定意味着「在错的目录里跑」）。
  const scriptRoot = perRoot.find((r) => r.label === "scripts");
  if (!scriptRoot || scriptRoot.files < 50) {
    return {
      ok: false,
      out: [
        `✖ 扫描面塌方：scripts/ 下只找到 ${scriptRoot?.files ?? 0} 个 .mjs（下界 50）` +
          " —— 拒绝写基线（把塌方的扫描结果写成「0 处违规」= 判据永久关灯）。",
        "  处置：确认在仓库根执行（--root 指向的是 AutoCodeFlow 根，不是子目录）。",
      ],
    };
  }
  const abs = join(root, BARE_BASELINE_FILE);
  let prev;
  try {
    prev = JSON.parse(readFileSync(abs, "utf8"));
  } catch (error) {
    return {
      ok: false,
      out: [
        `✖ 读不到/解析不了 ${BARE_BASELINE_FILE}（${String(error.message).split("\n")[0]}）—— 拒绝写。`,
        "  理由：生成器只能「在现有登记上做减法」。从零重建一张表 = 把 owner/review_by/why 洗掉。",
      ],
    };
  }
  const prevEntries = prev && typeof prev.entries === "object" && prev.entries !== null ? prev.entries : {};

  const hits = collectBareEntryComparisons(root);
  const perFile = new Map();
  for (const hit of hits) perFile.set(hit.file, (perFile.get(hit.file) ?? 0) + 1);

  const problems = [];
  const nextEntries = {};
  const added = [];
  const lowered = [];
  const raised = [];
  const removed = [];

  for (const [file, count] of perFile) {
    const old = prevEntries[file];
    if (!old) {
      // ② 新增条目：必须显式给三件套（否则 --update 变成关灯键）。
      const owner = typeof newEntry.owner === "string" ? newEntry.owner.trim() : "";
      const reviewBy = typeof newEntry.review_by === "string" ? newEntry.review_by.trim() : "";
      const why = typeof newEntry.why === "string" ? newEntry.why.trim() : "";
      const missing = [];
      if (owner === "") missing.push("--update-owner");
      if (reviewBy === "") missing.push("--update-review-by");
      if (why.length < MIN_ALLOW_REASON) missing.push(`--update-why（≥${MIN_ALLOW_REASON} 字）`);
      if (missing.length > 0) {
        problems.push(
          `${file} 有 ${count} 处裸入口比较，但基线里**没有这条登记**，且本次没有给出新增条目所需字段` +
            `（缺 ${missing.join("、")}）—— 拒绝写。`,
        );
        continue;
      }
      if (parseDayLoose(reviewBy) === null) {
        problems.push(`${file} 的新增条目 review_by 不是合法 YYYY-MM-DD：${JSON.stringify(reviewBy)}`);
        continue;
      }
      nextEntries[file] = { max: count, owner, review_by: reviewBy, why };
      added.push(`${file}（新增 max=${count}）`);
      continue;
    }

    const oldMax = Number(old.max);
    if (count < oldMax) {
      nextEntries[file] = { ...old, max: count };
      lowered.push(`${file}（max ${oldMax} → ${count}）`);
    } else if (count > oldMax) {
      // ③ 上调：默认拒绝；显式签字才写，且理由进文件。
      if (!allowRaise) {
        problems.push(
          `${file} 的裸比较从 max=${oldMax} 涨到 ${count} 处 —— **拒绝上调**` +
            `（${BARE_BASELINE_FILE} 只减不增：为了让守卫变绿而调大 max，正是这条棘轮唯一真正的破口）。`,
        );
        continue;
      }
      if (String(raiseReason).trim().length < MIN_ALLOW_REASON) {
        problems.push(
          `${file} 需要上调到 ${count} 处，但 --allow-raise 的理由太短（<${MIN_ALLOW_REASON} 字）` +
            " —— 短理由等于没有理由，拒绝写。",
        );
        continue;
      }
      const stamp = `[R4/task-20 --allow-raise] ${String(raiseReason).trim()}`;
      const why = typeof old.why === "string" && old.why.includes(stamp) ? old.why : `${old.why} ${stamp}`;
      nextEntries[file] = { ...old, max: count, why };
      raised.push(`${file}（max ${oldMax} → ${count}，已签字）`);
    } else {
      nextEntries[file] = { ...old };
    }
  }

  // ① 反向清扫：实测 0 处 ⇒ 删条目（棘轮只减不增）。
  for (const file of Object.keys(prevEntries)) {
    if (perFile.has(file)) continue;
    removed.push(file);
  }

  // ④ 保留条目的字段也要先过一遍：`--update` 只该改 max，但**不该**把一条
  // 缺 owner / why 太短 / review_by 非法 的条目原样"续命"。这类条目本身就是
  // 棘轮红，生成器要么修好它、要么拒绝写 —— 不能写完再靠落盘后自检发现，
  // 那已经是「先污染再报警」。
  for (const [file, entry] of Object.entries(nextEntries)) {
    const cmp = compareEntry({
      at: file,
      noun: "登记",
      entry,
      rel: BARE_BASELINE_FILE,
      label: "裸入口比较基线",
      requiredFields: ["owner", "review_by", "why"],
      minLength: { why: MIN_ALLOW_REASON },
      today,
    });
    if (cmp.incomplete) problems.push(`${cmp.incomplete}（--update 拒绝保留这样的条目）`);
    if (cmp.badDate) problems.push(cmp.badDate);
    for (const f of cmp.findings) {
      if (f !== cmp.incomplete && f !== cmp.badDate) problems.push(f);
    }
    if (cmp.expired) problems.push(renderExpired({ at: file, entry, today }));
  }

  // ⑤/⑥ 是「期望为 0」的判据：它们红的时候，`--update` 不能照写 ④ 的表 ——
  // 否则「结构红 ⇒ 拒绝写」只覆盖了 ④ 自己，而判据面已经有洞时 `--update` 仍会
  // 把 ④ 的表刷成绿的，给人「已经同步好了」的错觉。方向只会更红，不会放宽。
  for (const err of [
    ...checkBlindSpots(root, today).errors,
    ...checkUnimportedIsMainEntry(root, today).errors,
    // 盲区表**整表**过期同样拦住 `--update`：`--update` 只拥有 ④ 的 entries，
    // 它没有能力（也不该有能力）替盲区表续期 —— 那是人工签字的事。
    ...checkBlindTableExpiry(root, today).errors,
  ]) {
    problems.push(`（判据 ⑤/⑥ 未过）${err}`);
  }

  // 判据 ④ 的记录式棘轮（R14/task-56）：`--update` **也**不许把闸门开大。
  // 没有这一条，归零只是「今天恰好是 0」—— 一次带三件套的 `--update` 就能把
  // 一条裸比较合法登记回去，而基线从 0 变回 1 时没有任何东西会红。
  // 地板同主判据：只对真仓库施加（夹具树要测「带主新增」这条合法路径）。
  const nextCount = Object.keys(nextEntries).length;
  if (isSelfRepo(root) && nextCount > BARE_BASELINE_MAX_ENTRIES) {
    problems.push(
      `（记录式棘轮）本次 --update 会把 ${BARE_BASELINE_FILE} 写成 ${nextCount} 条，` +
        `超过归零后的上界 ${BARE_BASELINE_MAX_ENTRIES} —— 拒绝写。\n` +
        `    裸入口比较必须走 isMainEntry；真需要登记成 known，请人工同批上调 ` +
        `BARE_BASELINE_MAX_ENTRIES 与 $ratchet.maxEntries（那是一次显式的放宽动作）。`,
    );
  }
  // 记录式棘轮本体（`$ratchet.maxEntries` 必须与条目数严格相等）由生成器**自己**
  // 重写（见下方 payload），所以这里不需要再判 —— 判的是「它能不能长」这道地板。
  // 落盘后 runUpdate 会用 `checkBareEntryComparisons` 复读，棘轮口径在那里被再验一次。

  if (problems.length > 0) {
    return {
      ok: false,
      out: [
        `✖ ${BARE_BASELINE_FILE} 有 ${problems.length} 项不能自动写回（**一个字节都没写**）：`,
        ...problems.map((p) => "  · " + p),
        "",
        "  新增条目：node scripts/check-script-main-guard.mjs --update \\",
        "    --update-owner=<owner> --update-review-by=<YYYY-MM-DD> --update-why=<≥12 字理由>",
        `  确实要上调 max：加 --allow-raise=<≥${MIN_ALLOW_REASON} 字理由>（理由会写进该条 why）。`,
      ],
    };
  }

  // `$comment` 的数字同步：**只改这一句里的计数**，其余文字一个字节都不动。
  // 否则「表已经瘦了，注释还写着 42」—— 下一个人读文件时信的是注释。
  const prevComment = Array.isArray(prev.$comment) ? prev.$comment : [];
  let nextComment = prevComment.map((line) =>
    typeof line === "string" ? syncCommentCounts(line, { nextEntries, perRoot, files: files.length }) : line,
  );
  // 扫描面自证行：**每次 `--update` 都重算并替换**（而不是手写一次就腐烂）。
  // 它存在的唯一目的，是让「apps/examples 零命中」与「apps/examples 根本没扫」
  // 在文件里长得不一样 —— 逐根给文件数与命中数，两者不可互相冒充。
  const blindHits = collectBlindSpotHits(root);
  const unimportedHits = collectUnimportedIsMainEntry(root);
  const surfaceLine = renderScanSurface(perRoot, perFile, { blindHits, unimportedHits });
  const surfaceIdx = nextComment.findIndex(
    (line) => typeof line === "string" && line.includes(SCAN_SURFACE_TAG),
  );
  if (surfaceIdx >= 0) nextComment[surfaceIdx] = surfaceLine;
  else nextComment.push(surfaceLine);
  if (nextComment.length === 1) {
    nextComment.unshift(
      `R4/task-20：判据 ④ 的 known 基线。${BASELINE_GENERATED_MARK}，棘轮只减不增。`,
    );
  }

  // ⚠️ 保留 `entries` 之外的顶层键：盲区表在**另一个文件**里，但若将来有人往
  // 本文件加第二张表（knownGaps 之类），`--update` 不能把它洗掉 —— 那是本仓
  // 反复踩过的「生成器把第二张表写没」。这里显式保留，只覆盖自己拥有的三个键
  // （`$ratchet` 是 R14/task-56 的记录式棘轮：上限必须与条目数严格相等）。
  const payload = {
    ...prev,
    $comment: nextComment,
    $ratchet: { maxEntries: Object.keys(nextEntries).length },
    entries: sortKeys(nextEntries),
  };
  return {
    ok: true,
    text: `${JSON.stringify(payload, null, 2)}\n`,
    changes: [...added, ...lowered, ...raised, ...removed.map((f) => `${f}（已无命中，删条目）`)],
    added,
    lowered,
    raised,
    removed,
  };
}

/** 宽松的 `YYYY-MM-DD` 判定（生成器用；严格日历校验仍在 ratchet-baseline 的 parseDay）。 */
function parseDayLoose(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value.trim())) return null;
  const ms = Date.parse(`${value.trim()}T00:00:00Z`);
  return Number.isNaN(ms) ? null : ms;
}

/** 键排序：让 `--update` 的产物与手写顺序无关（diff 只反映真实变化）。 */
function sortKeys(map) {
  return Object.fromEntries(Object.keys(map).sort().map((k) => [k, map[k]]));
}

/**
 * 扫描面自证行：逐根给出「几个文件 / 几处命中」。
 *
 * 为什么必须**逐根**列：只写总数时，「apps/examples 扫了但零命中」与「根本没扫」
 * 在文件里是同一句话 —— 而这两件事的后果完全相反（前者是清白，后者是盲区）。
 * 所以每根都写出文件数：文件数 > 0 而命中 0 ⇒ 已扫、零命中；某根整个缺席 ⇒
 * 那一行不会出现，读者立刻能看出扫描面少了谁。
 */
function renderScanSurface(perRoot, perFile, { blindHits = [], unimportedHits = [] } = {}) {
  const hitByRoot = new Map(perRoot.map((r) => [r.label, 0]));
  for (const [file, count] of perFile) {
    const owner = perRoot.find((r) => file === r.label || file.startsWith(`${r.label}/`));
    if (owner) hitByRoot.set(owner.label, (hitByRoot.get(owner.label) ?? 0) + count);
  }
  const parts = perRoot.map(
    (r) => `${r.label}（${r.files} 个文件 / ${hitByRoot.get(r.label) ?? 0} 处命中）`,
  );
  return (
    `${SCAN_SURFACE_TAG}）：` +
    `${parts.join("、")}。` +
    `apps/*/scripts 与 examples/** 已扫：文件数 > 0 且命中 0 即「已扫、零命中」；命中项一律登记在下方 entries（不改别人的文件）。` +
    `盲区抽样（拆行 / Object.is / localeCompare）与 isMainEntry 未 import 在同一扫描面上真扫：` +
    `前者 ${blindHits.length} 处、后者 ${unimportedHits.length} 处（登记表 ${BLIND_BASELINE_FILE}）。`
  );
}

/**
 * `$comment` 里的**数字**同步（只动数字，不动文字）。
 *
 * 注释里有两类数字会随基线变瘦而失真：
 *   · 「剩下 N 个登记在此」—— 换成当前条目数；
 *   · 「apps/examples 已扫、零命中 / N 处」—— 换成该根的实测命中数。
 * 用**定点替换**（匹配整句再换数字）而不是重写整段：重写会让「人写的解释」被
 * 生成器洗掉，而解释才是下一个人判断该不该删条目的依据。
 */
function syncCommentCounts(line, { nextEntries, perRoot, files }) {
  let out = line;
  const count = Object.keys(nextEntries).length;
  out = out.replace(/剩下\s*\d+\s*个/g, `剩下 ${count} 个`);
  out = out.replace(/登记在此的\s*\d+\s*条/g, `登记在此的 ${count} 条`);
  out = out.replace(/扫描面\s*\d+\s*个文件/g, `扫描面 ${files} 个文件`);
  for (const root of perRoot) {
    const re = new RegExp(`(${root.label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*[：:]\\s*)\\d+(\\s*个文件)`);
    out = out.replace(re, `$1${root.files}$2`);
  }
  return out;
}

export function check(root = REPO_ROOT, today = utcDay()) {
  const errors = [];
  const scriptDir = join(root, "scripts");
  if (!existsSync(scriptDir)) return ["读不到 scripts/ —— 扫描面缺失"];
  const files = walk(scriptDir);
  if (files.length < 50) {
    return [`扫描面塌方：只找到 ${files.length} 个 .mjs（下界 50）——判据不可信`];
  }

  let exempt = [];
  const exemptPath = join(root, EXEMPT_FILE);
  if (existsSync(exemptPath)) {
    try {
      exempt = JSON.parse(readFileSync(exemptPath, "utf8")).files ?? [];
    } catch {
      errors.push(`${EXEMPT_FILE} 不是合法 JSON —— 豁免清单不可读`);
    }
  }
  const exemptSet = new Set(exempt.map((e) => e.path));

  let needGuard = 0;
  let guarded = 0;
  for (const abs of files) {
    const rel = relative(root, abs).split("\\").join("/");
    if (rel === GUARD_SELF) continue;
    const text = readFileSync(abs, "utf8");
    const hasGuard = GUARD_PATTERNS.some((re) => re.test(text));
    const hasExport = /^export\s/m.test(text);
    const topAction =
      /^process\.exit\(/m.test(text) ||
      /^(?:main|run|selftest)\(\)/m.test(text) ||
      /^await\s/m.test(text);
    if (hasGuard) {
      guarded += 1;
      continue;
    }
    if (!hasExport && topAction) {
      // 可豁免类别：无 export ⇒ 不可被 import 复用；但必须登记
      if (!exemptSet.has(rel)) {
        errors.push(
          `${rel}：无 export 的可执行脚本，但**未登记豁免** —— 在 ${EXEMPT_FILE} 里写明原因（"不可被 import 复用"）`,
        );
      }
      continue;
    }
    if (hasExport && topAction) {
      needGuard += 1;
      errors.push(
        `${rel}：**有 export 且顶层有动作，却没有 main-guard** —— \`import\` 它会连带执行（R45 实测踩过）；` +
          ` 加 \`if (process.argv[1] && isMainEntry(import.meta.url))\` 包住顶层动作` +
          `（isMainEntry 来自 \`scripts/lib/script-entry.mjs\`；不要写裸的路径比较，判据 ④ 会打红）`,
      );
    }
  }

  const bare = checkBareEntryComparisons(root, today);
  errors.push(...bare.errors);
  const blind = checkBlindSpots(root, today);
  errors.push(...blind.errors);
  const unimported = checkUnimportedIsMainEntry(root, today);
  errors.push(...unimported.errors);
  // 盲区表**本身**的到期检查（R12/task-49）：条目级 review_by 在空表上没有对象可判，
  // 所以「这张判据面还看不看得见」必须由表级 review_by 单独守。
  const blindExpiry = checkBlindTableExpiry(root, today);
  errors.push(...blindExpiry.errors);
  errors.meta = {
    guarded,
    needGuard,
    total: files.length,
    bareHits: bare.stats.hits,
    bareFiles: bare.stats.files,
    bareRegistered: bare.stats.registered,
    blindHits: blind.stats.hits,
    blindRegistered: blind.stats.registered,
    unimportedHits: unimported.stats.hits,
    unimportedRegistered: unimported.stats.registered,
    blindReviewBy: blindExpiry.stats.reviewBy,
    blindDaysLeft: blindExpiry.stats.daysLeft,
  };
  return errors;
}

// ── 自检：正例 + 反例 ────────────────────────────────────────────────────
const SELF = fileURLToPath(import.meta.url);

function runSelftest() {
  const cases = [];
  const push = (name, fn) => cases.push({ name, fn });
  /**
   * 夹具用的基线文档：**必须带 `$ratchet`**（R14/task-56 的记录式棘轮）。
   *
   * `maxEntries` 由调用方给（缺省 = 条目数），因为夹具树**允许**有条目 ——
   * 归零地板只对真仓库施加（`isSelfRepo`）。不写 `$ratchet` 的夹具会让
   * 「缺 $ratchet ⇒ 红」这条判据把每个用例都染红，那等于把机制测试换掉了。
   */
  const baselineDoc = (entries = {}, extra = {}) =>
    JSON.stringify({ $ratchet: { maxEntries: Object.keys(entries).length }, entries, ...extra });
  const baseTree = () => {
    const t = {};
    // 60 个合规文件满足下界
    for (let i = 0; i < 60; i += 1) {
      t[`scripts/ok-${i}.mjs`] = 'export function f() { return 1; }\n';
    }
    t["scripts/script-main-guard-exempt.json"] = JSON.stringify({ files: [] });
    t["scripts/script-main-guard-baseline.json"] = baselineDoc();
    // 判据 ⑤/⑥ 的 known 基线：**文件必须存在**（缺了是结构红，不是「0 处」）。
    // 顶层的 owner / review_by / reviewWhy 是 R12/task-49 的**整表**期限：缺了也是红
    // （见 ⑧-a），所以夹具里必须带上，否则正例控制组自己就先红了。
    t["scripts/script-main-guard-blindspots.json"] = JSON.stringify({
      owner: "owner-platform",
      review_by: "2999-12-31",
      reviewWhy: "夹具用整表期限：复核 ⑤ 的形态清单是否仍然够用",
      blindSpots: {},
      unimported: {},
    });
    return t;
  };

  push("正例控制组：全部是纯库 ⇒ exit 0", () => {
    const repo = makeFixtureRepo(baseTree());
    try {
      expectExit(runGuard(SELF, { args: ["--root", repo.dir] }), { code: 0, withinMs: 20000, label: "正例" });
    } finally {
      repo.cleanup();
    }
  });

  push("反例①：有 export + 顶层 process.exit 且无 guard ⇒ exit 1 点名", () => {
    const t = baseTree();
    t["scripts/bad-import-side-effect.mjs"] = "export function f() { return 1; }\nprocess.exit(0);\n";
    const repo = makeFixtureRepo(t);
    try {
      expectExit(runGuard(SELF, { args: ["--root", repo.dir] }), {
        code: 1, contains: ["bad-import-side-effect.mjs", "main-guard"], withinMs: 20000, label: "缺 guard",
      });
    } finally {
      repo.cleanup();
    }
  });

  push("反例②：无 export 的可执行脚本未登记豁免 ⇒ exit 1 点名豁免清单", () => {
    const t = baseTree();
    t["scripts/cli-only.mjs"] = "function main() { return 0; }\nmain();\n";
    const repo = makeFixtureRepo(t);
    try {
      expectExit(runGuard(SELF, { args: ["--root", repo.dir] }), {
        code: 1, contains: ["cli-only.mjs", "未登记豁免"], withinMs: 20000, label: "未登记豁免",
      });
    } finally {
      repo.cleanup();
    }
  });

  // ── 判据 ④：裸入口比较 ──────────────────────────────────────────────────
  // 夹具里的「裸比较」用**单行**形态写，且刻意用与真仓库一致的别名
  // （`const HERE = fileURLToPath(import.meta.url)` 后再比），因为实测未迁移
  // 站点里 16/42 是这种别名形态 —— 只测字面量形态会漏掉一半的判据面。
  push("④-a 裸比较（别名 HERE 与 argv[1] 严格相等）⇒ exit 1 并点名文件:行", () => {
    const t = baseTree();
    t["scripts/bare-entry.mjs"] = [
      'import { fileURLToPath } from "node:url";',
      'import { resolve } from "node:path";',
      "const HERE = fileURLToPath(import.meta.url);",
      "function main() { return 0; }",
      "if (process.argv[1] && resolve(process.argv[1]) === HERE) main();",
      "",
    ].join("\n");
    const repo = makeFixtureRepo(t);
    try {
      expectExit(runGuard(SELF, { args: ["--root", repo.dir] }), {
        code: 1,
        contains: ["bare-entry.mjs", "script-main-guard-baseline.json", "isMainEntry"],
        absent: ["main-guard 守卫通过"],
        withinMs: 20000,
        label: "裸比较",
      });
    } finally {
      repo.cleanup();
    }
  });

  push("④-b 走 isMainEntry ⇒ 该文件不再被判据 ④ 点名（exit 0）", () => {
    const t = baseTree();
    t["scripts/lib/script-entry.mjs"] = readFileSync(join(dirname(HERE), "lib", "script-entry.mjs"), "utf8");
    t["scripts/good-entry.mjs"] = [
      'import { isMainEntry } from "./lib/script-entry.mjs";',
      "function main() { return 0; }",
      "if (process.argv[1] && isMainEntry(import.meta.url)) main();",
      "",
    ].join("\n");
    const repo = makeFixtureRepo(t);
    try {
      expectExit(runGuard(SELF, { args: ["--root", repo.dir] }), {
        code: 0,
        absent: ["good-entry.mjs"],
        withinMs: 20000,
        label: "isMainEntry 绿",
      });
    } finally {
      repo.cleanup();
    }
  });

  push("④-c 裸比较 + 行内 `ALLOW: <≥12 字理由>` ⇒ 豁免（exit 0）", () => {
    const t = baseTree();
    t["scripts/allowed-entry.mjs"] = [
      'import { fileURLToPath } from "node:url";',
      "const HERE = fileURLToPath(import.meta.url);",
      "// ALLOW: 文档里的反例，刻意展示裸比较为何在 tmpdir 下恒假",
      "if (process.argv[1] && HERE === process.argv[1]) main();",
      "function main() { return 0; }",
      "",
    ].join("\n");
    const repo = makeFixtureRepo(t);
    try {
      expectExit(runGuard(SELF, { args: ["--root", repo.dir] }), {
        code: 0,
        absent: ["allowed-entry.mjs"],
        withinMs: 20000,
        label: "ALLOW 带理由",
      });
    } finally {
      repo.cleanup();
    }
  });

  push("④-d `ALLOW:` 无理由 / 理由过短 ⇒ 仍然红（关灯键不算豁免）", () => {
    const t = baseTree();
    t["scripts/allowed-empty.mjs"] = [
      'import { fileURLToPath } from "node:url";',
      "const HERE = fileURLToPath(import.meta.url);",
      "// ALLOW:",
      "if (process.argv[1] && HERE === process.argv[1]) main();",
      "function main() { return 0; }",
      "",
    ].join("\n");
    t["scripts/allowed-short.mjs"] = [
      'import { fileURLToPath } from "node:url";',
      "const HERE = fileURLToPath(import.meta.url);",
      "// ALLOW: 短",
      "if (process.argv[1] && HERE === process.argv[1]) main();",
      "function main() { return 0; }",
      "",
    ].join("\n");
    const repo = makeFixtureRepo(t);
    try {
      expectExit(runGuard(SELF, { args: ["--root", repo.dir] }), {
        code: 1,
        contains: ["allowed-empty.mjs", "allowed-short.mjs"],
        withinMs: 20000,
        label: "ALLOW 无理由仍红",
      });
    } finally {
      repo.cleanup();
    }
  });

  push("④-e 基线登记（max=1 + owner + review_by）⇒ 绿；max 写 0 ⇒ 红（棘轮收紧）", () => {
    const t = baseTree();
    const bareFile = [
      'import { fileURLToPath } from "node:url";',
      "const HERE = fileURLToPath(import.meta.url);",
      "if (process.argv[1] && HERE === process.argv[1]) main();",
      "function main() { return 0; }",
      "",
    ].join("\n");
    t["scripts/legacy-entry.mjs"] = bareFile;
    t["scripts/script-main-guard-baseline.json"] = baselineDoc({
      "scripts/legacy-entry.mjs": {
        max: 1,
        owner: "platform",
        review_by: "2999-12-31",
        why: "本轮未迁移的运维脚本，登记后只减不增",
      },
    });
    const repo = makeFixtureRepo(t);
    try {
      expectExit(runGuard(SELF, { args: ["--root", repo.dir] }), {
        code: 0,
        absent: ["legacy-entry.mjs"],
        withinMs: 20000,
        label: "基线登记绿",
      });
    } finally {
      repo.cleanup();
    }
    // 反向：max 收紧到 0 ⇒ 必须红（证明 max 不是装饰）
    const t2 = baseTree();
    t2["scripts/legacy-entry.mjs"] = bareFile;
    t2["scripts/script-main-guard-baseline.json"] = baselineDoc({
      "scripts/legacy-entry.mjs": {
        max: 0,
        owner: "platform",
        review_by: "2999-12-31",
        why: "本轮未迁移的运维脚本，登记后只减不增",
      },
    });
    const repo2 = makeFixtureRepo(t2);
    try {
      expectExit(runGuard(SELF, { args: ["--root", repo2.dir] }), {
        code: 1,
        contains: ["legacy-entry.mjs", "max"],
        withinMs: 20000,
        label: "max 收紧即红",
      });
    } finally {
      repo2.cleanup();
    }
  });

  push("④-f 基线缺 owner/review_by、review_by 过期 ⇒ 红（有主有期限）", () => {
    const t = baseTree();
    t["scripts/legacy-entry.mjs"] = [
      'import { fileURLToPath } from "node:url";',
      "const HERE = fileURLToPath(import.meta.url);",
      "if (process.argv[1] && HERE === process.argv[1]) main();",
      "function main() { return 0; }",
      "",
    ].join("\n");
    t["scripts/script-main-guard-baseline.json"] = baselineDoc({
      "scripts/legacy-entry.mjs": { max: 1, owner: "platform", review_by: "2020-01-01", why: "过期演示" },
    });
    const repo = makeFixtureRepo(t);
    try {
      expectExit(runGuard(SELF, { args: ["--root", repo.dir] }), {
        code: 1,
        contains: ["复核期限已过", "legacy-entry.mjs"],
        withinMs: 20000,
        label: "review_by 过期",
      });
    } finally {
      repo.cleanup();
    }
    const t2 = baseTree();
    t2["scripts/legacy-entry.mjs"] = [
      'import { fileURLToPath } from "node:url";',
      "const HERE = fileURLToPath(import.meta.url);",
      "if (process.argv[1] && HERE === process.argv[1]) main();",
      "function main() { return 0; }",
      "",
    ].join("\n");
    t2["scripts/script-main-guard-baseline.json"] = baselineDoc({
      "scripts/legacy-entry.mjs": { max: 1 },
    });
    const repo2 = makeFixtureRepo(t2);
    try {
      expectExit(runGuard(SELF, { args: ["--root", repo2.dir] }), {
        code: 1,
        contains: ["legacy-entry.mjs", "不完整"],
        withinMs: 20000,
        label: "缺 owner/review_by",
      });
    } finally {
      repo2.cleanup();
    }
  });

  push("④-g 基线文件缺失 ⇒ 结构红（「0 处违规」与「没有判据」必须能分开）", () => {
    const t = baseTree();
    delete t["scripts/script-main-guard-baseline.json"];
    const repo = makeFixtureRepo(t);
    try {
      expectExit(runGuard(SELF, { args: ["--root", repo.dir] }), {
        code: 1,
        contains: ["script-main-guard-baseline.json"],
        withinMs: 20000,
        label: "基线缺失",
      });
    } finally {
      repo.cleanup();
    }
  });

  // ── 反证：把 `isMainEntry` 改回裸比较 ⇒ 本用例红 ─────────────────────────
  // 上面 ④-a~④-g 都是**文本级**判据（扫源码）。文本判据证明不了「跑起来的
  // 入口判定真的对」—— 把 isMainEntry 的实现改回裸 `===`，它们一条都不会红。
  // 所以这里做**行为级**反证：造一条真符号链接，让 argv[1]（经 link 的字面路径）
  // 与 import.meta.url（loader 已 realpath）**必然不同字面量**，断言 isMainEntry
  // 仍判为入口。改回裸比较 ⇒ 本条立刻红（这正是 task-19 的验收反证）。
  push("④-h 反证锚点：isMainEntry 对「符号链接字面路径」必须判真（改回裸比较即红）", () => {
    const repo = makeFixtureRepo({ "scripts/behave.mjs": "export const x = 1;\n" });
    try {
      const link = join(repo.dir, "linked-scripts");
      try {
        symlinkSync(join(repo.dir, "scripts"), link, "dir");
      } catch (error) {
        if (error?.code !== "EEXIST") throw error;
      }
      const literal = join(link, "behave.mjs");
      const realUrl = pathToFileURL(realpathOrSelf(join(repo.dir, "scripts", "behave.mjs"))).href;
      if (literal === realpathOrSelf(literal)) {
        throw new Error("【夹具失效】符号链接没生效，这条断言测不出东西");
      }
      // 控制组：裸比较在这种输入下**必须**判假 —— 否则夹具本身是恒真的。
      const bareVerdict = realpathOrSelf(literal) === literal;
      if (bareVerdict) throw new Error("【夹具失效】裸比较竟然判真，断言不成立");
      if (!isMainEntry(realUrl, ["node", literal])) {
        throw new Error(
          `【入口判定失效】isMainEntry 认不出同一文件的两种写法：\n  字面=${literal}\n  URL =${realUrl}`,
        );
      }
      if (isMainEntry(realUrl, ["node", join(repo.dir, "scripts", "other.mjs")])) {
        throw new Error("【判据被改宽】isMainEntry 把不同文件判成了入口");
      }
    } finally {
      repo.cleanup();
    }
  });

  // ── `--update` 生成器（R4/task-20）───────────────────────────────────────
  // 生成器是判据 ④ **唯一会写文件**的路径，所以它必须自带安全阀。这里的用例
  // 逐条钉住「棘轮不被绕过」：下调可以、上调必须签字、新增必须带三件套、
  // 扫描面塌方时一个字节都不写。
  const bareFileSrc = (alias = "HERE") =>
    [
      'import { fileURLToPath } from "node:url";',
      `const ${alias} = fileURLToPath(import.meta.url);`,
      `if (process.argv[1] && ${alias} === process.argv[1]) main();`,
      "function main() { return 0; }",
      "",
    ].join("\n");
  const readBaseline = (repo) =>
    JSON.parse(readFileSync(join(repo.dir, "scripts", "script-main-guard-baseline.json"), "utf8"));

  push("④-i 【--update】已迁移的文件 ⇒ 条目被删、max 被下调，再跑主守卫绿（棘轮只减）", () => {
    const t = baseTree();
    // 两个文件都登记了 max=1，但只有 legacy-keep 真的还有裸比较。
    t["scripts/legacy-keep.mjs"] = bareFileSrc();
    t["scripts/legacy-gone.mjs"] = "export function f() { return 1; }\n";
    t["scripts/script-main-guard-baseline.json"] = baselineDoc({
      "scripts/legacy-keep.mjs": { max: 1, owner: "platform", review_by: "2999-12-31", why: "未迁移的运维脚本，登记后只减不增" },
      "scripts/legacy-gone.mjs": { max: 1, owner: "platform", review_by: "2999-12-31", why: "该文件已经迁移完毕但基线条目没有删掉" },
    }, { $comment: ["剩下 2 个登记在此。"] });
    const repo = makeFixtureRepo(t);
    try {
      expectExit(runGuard(SELF, { args: ["--root", repo.dir, "--update"] }), {
        code: 0,
        contains: ["legacy-gone.mjs（已无命中，删条目）"],
        withinMs: 20000,
        label: "--update 下调",
      });
      const after = readBaseline(repo);
      if (after.entries["scripts/legacy-gone.mjs"]) {
        throw new Error("【棘轮失效】已无命中的条目没有被删掉 —— 基线会变成永久豁免");
      }
      if (after.entries["scripts/legacy-keep.mjs"]?.max !== 1) {
        throw new Error(`【--update 写错】legacy-keep 的 max 应为 1，实际 ${JSON.stringify(after.entries["scripts/legacy-keep.mjs"]?.max)}`);
      }
      if (after.entries["scripts/legacy-keep.mjs"]?.owner !== "platform") {
        throw new Error("【字段被洗掉】--update 动了 owner（生成器只该改 max）");
      }
      // 自洽：写完立刻再跑主守卫必须绿（否则 --update 会把人带进「越更新越红」的循环）。
      expectExit(runGuard(SELF, { args: ["--root", repo.dir] }), {
        code: 0,
        absent: ["legacy-keep.mjs"],
        withinMs: 20000,
        label: "--update 后自洽",
      });
    } finally {
      repo.cleanup();
    }
  });

  push("④-j 【--update·反证】裸比较变多 ⇒ 默认拒绝上调：exit 1 且基线字节不变", () => {
    const t = baseTree();
    // 旧基线只认 1 处，文件里实际有 2 处 ⇒ 上调被拒。
    t["scripts/legacy-grew.mjs"] = [
      'import { fileURLToPath } from "node:url";',
      "const HERE = fileURLToPath(import.meta.url);",
      "if (process.argv[1] && HERE === process.argv[1]) main();",
      "if (process.argv[1] && HERE !== process.argv[1]) process.exitCode = 3;",
      "function main() { return 0; }",
      "",
    ].join("\n");
    const before = baselineDoc({
      "scripts/legacy-grew.mjs": { max: 1, owner: "platform", review_by: "2999-12-31", why: "登记时只有一处裸比较" },
    });
    t["scripts/script-main-guard-baseline.json"] = before;
    const repo = makeFixtureRepo(t);
    try {
      expectExit(runGuard(SELF, { args: ["--root", repo.dir, "--update"] }), {
        code: 1,
        contains: ["拒绝上调", "legacy-grew.mjs"],
        withinMs: 20000,
        label: "--update 拒绝上调",
      });
      const after = readFileSync(join(repo.dir, "scripts", "script-main-guard-baseline.json"), "utf8");
      if (after !== before) {
        throw new Error("【安全阀失效】拒绝上调时基线文件被改写了 —— 必须一个字节都不写");
      }
      // 反证的另一半：显式签字 + 理由 ⇒ 允许上调，且理由进文件。
      expectExit(
        runGuard(SELF, {
          args: ["--root", repo.dir, "--update", "--allow-raise=新增的一处是反例夹具，本轮确认保留"],
        }),
        { code: 0, contains: ["上调"], withinMs: 20000, label: "--update 签字上调" },
      );
      const raised = readBaseline(repo);
      const entry = raised.entries["scripts/legacy-grew.mjs"];
      if (entry?.max !== 2) throw new Error(`【签字上调失败】max 应为 2，实际 ${JSON.stringify(entry?.max)}`);
      if (!String(entry?.why ?? "").includes("新增的一处是反例夹具")) {
        throw new Error("【理由没进文件】--allow-raise 的理由必须写进该条 why（下次复核的人要能看到）");
      }
    } finally {
      repo.cleanup();
    }
  });

  push("④-k 【--update·反证】新增裸比较但没给 owner/review_by/why ⇒ 拒绝写（不许一键登记成绿）", () => {
    const t = baseTree();
    t["scripts/new-bare.mjs"] = bareFileSrc();
    const before = baselineDoc();
    t["scripts/script-main-guard-baseline.json"] = before;
    const repo = makeFixtureRepo(t);
    try {
      expectExit(runGuard(SELF, { args: ["--root", repo.dir, "--update"] }), {
        code: 1,
        contains: ["new-bare.mjs", "拒绝写", "--update-review-by"],
        withinMs: 20000,
        label: "--update 拒绝无主新增",
      });
      const after = readFileSync(join(repo.dir, "scripts", "script-main-guard-baseline.json"), "utf8");
      if (after !== before) throw new Error("【安全阀失效】拒绝写时基线被改写了");
      // 给了三件套 ⇒ 允许新增，且字段原样落盘。
      expectExit(
        runGuard(SELF, {
          args: [
            "--root", repo.dir, "--update",
            "--update-owner=owner-platform",
            "--update-review-by=2999-12-31",
            "--update-why=新脚本属于运维族，本轮先登记后迁移",
          ],
        }),
        { code: 0, contains: ["新增 max=1"], withinMs: 20000, label: "--update 带主新增" },
      );
      const added = readBaseline(repo);
      const entry = added.entries["scripts/new-bare.mjs"];
      if (entry?.owner !== "owner-platform" || entry?.review_by !== "2999-12-31" || entry?.max !== 1) {
        throw new Error(`【新增条目写错】${JSON.stringify(entry)}`);
      }
    } finally {
      repo.cleanup();
    }
  });

  push("④-l 【--update·反证】扫描面塌方（scripts/ 下 .mjs < 50）⇒ 拒绝写，字节不变", () => {
    const t = {};
    t["scripts/only-one.mjs"] = bareFileSrc();
    const before = baselineDoc();
    t["scripts/script-main-guard-baseline.json"] = before;
    const repo = makeFixtureRepo(t);
    try {
      expectExit(runGuard(SELF, { args: ["--root", repo.dir, "--update"] }), {
        code: 1,
        contains: ["扫描面塌方", "拒绝写"],
        withinMs: 20000,
        label: "--update 拒绝塌方",
      });
      const after = readFileSync(join(repo.dir, "scripts", "script-main-guard-baseline.json"), "utf8");
      if (after !== before) throw new Error("【安全阀失效】扫描面塌方时基线被改写了");
    } finally {
      repo.cleanup();
    }
  });

  // ── 扫描面扩展（R4/task-20）：apps/*/scripts 与 examples/** ─────────────
  // 扩面最容易变成「改了正则但没真的扫到」。两条用例：①命中必须被点名并可按
  // 基线登记；②**零命中也要留下扫描证据**（否则「已扫、零命中」与「没扫」
  // 在文件里长得一样 —— 那正是这次扩面要消灭的盲区）。
  push("④-m 扫描面覆盖 apps/*/scripts 与 examples/**：命中被点名，登记后绿", () => {
    const t = baseTree();
    t["apps/admin-web/scripts/shot.mjs"] = bareFileSrc();
    t["examples/scripts/check-example.mjs"] = bareFileSrc();
    t["apps/admin-api/scripts/clean.mjs"] = "export function f() { return 1; }\n";
    const repo = makeFixtureRepo(t);
    try {
      expectExit(runGuard(SELF, { args: ["--root", repo.dir] }), {
        code: 1,
        contains: ["apps/admin-web/scripts/shot.mjs", "examples/scripts/check-example.mjs"],
        absent: ["apps/admin-api/scripts/clean.mjs"],
        withinMs: 20000,
        label: "apps/examples 命中",
      });
      // 按基线登记后必须绿（证明这两处走的是同一套棘轮，不是「扫到就必红」）。
      const baseline = JSON.parse(
        readFileSync(join(repo.dir, "scripts", "script-main-guard-baseline.json"), "utf8"),
      );
      baseline.entries["apps/admin-web/scripts/shot.mjs"] = {
        max: 1, owner: "owner-platform", review_by: "2999-12-31", why: "apps 属其它 owner 的树，只读扫描后登记",
      };
      baseline.entries["examples/scripts/check-example.mjs"] = {
        max: 1, owner: "owner-platform", review_by: "2999-12-31", why: "examples 属其它 owner 的树，只读扫描后登记",
      };
      // 记录式棘轮（R14/task-56）：手改 entries 必须同批改 $ratchet.maxEntries，
      // 否则这条用例会撞上「条目数与 $ratchet 不相等」而不是它要测的东西。
      baseline.$ratchet = { maxEntries: Object.keys(baseline.entries).length };
      writeFileSync(
        join(repo.dir, "scripts", "script-main-guard-baseline.json"),
        JSON.stringify(baseline),
        "utf8",
      );
      expectExit(runGuard(SELF, { args: ["--root", repo.dir] }), {
        code: 0,
        absent: ["shot.mjs", "check-example.mjs"],
        withinMs: 20000,
        label: "apps/examples 登记后绿",
      });
    } finally {
      repo.cleanup();
    }
  });

  push("④-n 扫描面自证：apps/examples 零命中时 `--update` 仍要留下「已扫 N 文件 / 0 处」的证据", () => {
    const t = baseTree();
    t["apps/admin-web/scripts/clean.mjs"] = "export function f() { return 1; }\n";
    t["examples/scripts/clean.mjs"] = "export function f() { return 1; }\n";
    t["scripts/script-main-guard-baseline.json"] = baselineDoc({}, {
      $comment: ["旧注释：剩下 7 个登记在此。"],
    });
    const repo = makeFixtureRepo(t);
    try {
      expectExit(runGuard(SELF, { args: ["--root", repo.dir, "--update"] }), {
        code: 0,
        withinMs: 20000,
        label: "扫描面自证",
      });
      const doc = readBaseline(repo);
      const surface = (doc.$comment ?? []).find((l) => String(l).includes(SCAN_SURFACE_TAG));
      if (!surface) {
        throw new Error("【扫描面不可证】$comment 里没有扫描面自证行 —— 「零命中」与「没扫」无法区分");
      }
      if (!surface.includes("apps/admin-web/scripts（1 个文件 / 0 处命中）")) {
        throw new Error(`【扫描面没覆盖 apps】自证行里看不到 apps/admin-web/scripts 的文件数：\n${surface}`);
      }
      if (!surface.includes("examples（1 个文件 / 0 处命中）")) {
        throw new Error(`【扫描面没覆盖 examples】自证行里看不到 examples 的文件数：\n${surface}`);
      }
      // 旧注释里的过期计数也要被同步（否则读文件的人信的是注释）。
      const stale = (doc.$comment ?? []).find((l) => String(l).includes("剩下 7 个"));
      if (stale && stale.includes("7")) {
        throw new Error("【$comment 没同步】--update 应把「剩下 7 个」改成实测条目数");
      }
    } finally {
      repo.cleanup();
    }
  });

  // ── 判据 ⑦：`--update` 幂等（R5/task-26）──────────────────────────────
  // ⑦-a 是「两次字节相等」的正例；⑦-b 是**反证**：把生成器副本改造成每次多写
  // 一个 `generatedAt`，同一断言必须红 —— 否则「两次都不写」也能让断言恒真。
  push("④-o 【--update·幂等】同一棵合规树连跑两次 ⇒ 第二次一个字节都不改", () => {
    const t = baseTree();
    t["scripts/legacy-idem.mjs"] = bareFileSrc();
    t["scripts/script-main-guard-baseline.json"] = baselineDoc({
      "scripts/legacy-idem.mjs": {
        max: 1,
        owner: "platform",
        review_by: "2999-12-31",
        why: "幂等用例的登记条目，实测与 max 一致（合规树）",
      },
    }, { $comment: ["旧注释：剩下 9 个登记在此。"] });
    const repo = makeFixtureRepo(t);
    const baselineAbs = join(repo.dir, "scripts", "script-main-guard-baseline.json");
    try {
      const before = readFileSync(baselineAbs, "utf8");
      // 第一次：条目不动，但 `$comment` 的旧计数与扫描面自证行要写进去 ⇒ 必须真改字节。
      expectExit(runGuard(SELF, { args: ["--root", repo.dir, "--update"] }), {
        code: 0,
        contains: ["已按实测重算"],
        withinMs: 20000,
        label: "--update 第一次",
      });
      const first = readFileSync(baselineAbs, "utf8");
      if (first === before) {
        throw new Error("【夹具失效】第一次 --update 没写盘 —— 幂等断言会退化成恒真");
      }
      // 第二次：exit 0 + 一个字节都不改 + 明说「无需写回」。
      expectExit(runGuard(SELF, { args: ["--root", repo.dir, "--update"] }), {
        code: 0,
        contains: ["无需写回"],
        withinMs: 20000,
        label: "--update 第二次",
      });
      const second = readFileSync(baselineAbs, "utf8");
      if (second !== first) {
        throw new Error(
          "【生成器不幂等】第二次 --update 改写了基线 —— 每次同步都会产生无意义 diff，复核的人会学会不看基线 diff",
        );
      }
    } finally {
      repo.cleanup();
    }
  });

  push("④-p 【反证】生成器每次多写一个时间戳 ⇒ 幂等判据必须红（变异副本）", () => {
    const t = baseTree();
    t["scripts/legacy-idem.mjs"] = bareFileSrc();
    t["scripts/script-main-guard-baseline.json"] = baselineDoc({
      "scripts/legacy-idem.mjs": {
        max: 1,
        owner: "platform",
        review_by: "2999-12-31",
        why: "变异副本的幂等反证夹具，登记后只减不增",
      },
    });
    const src = readFileSync(SELF, "utf8");
    const anchor =
      "    entries: sortKeys(nextEntries),\n  };";
    if (!src.includes(anchor)) {
      throw new Error("【夹具失效】找不到 payload 锚点，时间戳注入失败（生成器改了就同步改这里）");
    }
    const mutant = src.replace(
      anchor,
      "    entries: sortKeys(nextEntries),\n    generatedAt: new Date().toISOString(),\n  };",
    );
    if (mutant === src) throw new Error("【夹具失效】时间戳没有注入成功");
    t["scripts/check-script-main-guard-mutant.mjs"] = mutant;
    const libDir = join(dirname(HERE), "lib");
    for (const f of ["guard-selftest.mjs", "script-entry.mjs", "ratchet-baseline.mjs", "agent-coverage.mjs"]) {
      t[`scripts/lib/${f}`] = readFileSync(join(libDir, f), "utf8");
    }
    const repo = makeFixtureRepo(t);
    const baselineAbs = join(repo.dir, "scripts", "script-main-guard-baseline.json");
    try {
      const before = readFileSync(baselineAbs, "utf8");
      expectExit(
        runGuard(join(repo.dir, "scripts", "check-script-main-guard-mutant.mjs"), {
          args: ["--root", repo.dir, "--update"],
        }),
        {
          code: 1,
          contains: ["生成器不幂等", "回滚"],
          withinMs: 20000,
          label: "变异生成器必须红",
        },
      );
      const after = readFileSync(baselineAbs, "utf8");
      if (after !== before) {
        throw new Error("【回滚失效】非幂等写入没有被回滚 —— 一次失败的 --update 改坏了基线");
      }
    } finally {
      repo.cleanup();
    }
  });

  // ── 判据 ⑤：盲区抽样（R5/task-26）──────────────────────────────────────
  push("⑤-a 【盲区抽样】拆行比较 / Object.is / localeCompare ⇒ 红并点名文件:行", () => {
    const t = baseTree();
    t["scripts/blind-split.mjs"] = [
      'import { fileURLToPath } from "node:url";',
      "const SELF_PATH = fileURLToPath(import.meta.url);",
      "const ENTRY_PATH = process.argv[1];",
      "function main() { return 0; }",
      "if (SELF_PATH === ENTRY_PATH) main();",
      "",
    ].join("\n");
    t["scripts/blind-object-is.mjs"] = [
      'import { fileURLToPath } from "node:url";',
      "const HERE = fileURLToPath(import.meta.url);",
      "function main() { return 0; }",
      "if (Object.is(process.argv[1], HERE)) main();",
      "",
    ].join("\n");
    t["scripts/blind-locale.mjs"] = [
      'import { fileURLToPath } from "node:url";',
      "const HERE = fileURLToPath(import.meta.url);",
      "function main() { return 0; }",
      "if (HERE.localeCompare(process.argv[1]) === 0) main();",
      "",
    ].join("\n");
    // 扫描面扩到 apps/*/scripts：盲区抽样必须与 ④ 用**同一张扫描面**，
    // 否则「apps 下的盲区」是一块没人量过的地（与 R4 扩面同一个理由）。
    t["apps/admin-web/scripts/blind-apps.mjs"] = [
      'import { fileURLToPath } from "node:url";',
      "const HERE = fileURLToPath(import.meta.url);",
      "function main() { return 0; }",
      "if (Object.is(HERE, process.argv[1])) main();",
      "",
    ].join("\n");
    const repo = makeFixtureRepo(t);
    try {
      expectExit(runGuard(SELF, { args: ["--root", repo.dir] }), {
        code: 1,
        contains: [
          "blind-split.mjs:5",
          "blind-object-is.mjs:4",
          "blind-locale.mjs:4",
          "apps/admin-web/scripts/blind-apps.mjs:4",
          "盲区抽样",
        ],
        withinMs: 20000,
        label: "盲区三形态",
      });
    } finally {
      repo.cleanup();
    }
  });

  push("⑤-b 【盲区抽样·known】登记（owner/review_by/why）后绿；已无命中仍赖着 ⇒ 红", () => {
    const t = baseTree();
    t["scripts/blind-object-is.mjs"] = [
      'import { fileURLToPath } from "node:url";',
      "const HERE = fileURLToPath(import.meta.url);",
      "function main() { return 0; }",
      "if (Object.is(HERE, process.argv[1])) main();",
      "",
    ].join("\n");
    t["scripts/script-main-guard-blindspots.json"] = JSON.stringify({
      owner: "owner-platform",
      review_by: "2999-12-31",
      reviewWhy: "夹具用整表期限：复核 ⑤ 的形态清单是否仍然够用",
      blindSpots: {
        "scripts/blind-object-is.mjs": {
          max: 1,
          owner: "owner-platform",
          review_by: "2999-12-31",
          why: "已确认是文档里的反例，登记后只减不增",
        },
      },
      unimported: {},
    });
    const repo = makeFixtureRepo(t);
    try {
      expectExit(runGuard(SELF, { args: ["--root", repo.dir] }), {
        code: 0,
        absent: ["blind-object-is.mjs"],
        withinMs: 20000,
        label: "盲区 known 绿",
      });
    } finally {
      repo.cleanup();
    }
    // 反向：登记了但文件里已经没有该形态 ⇒ 红（该删条目了）。
    const t2 = baseTree();
    t2["scripts/clean.mjs"] = "export function f() { return 1; }\n";
    t2["scripts/script-main-guard-blindspots.json"] = JSON.stringify({
      blindSpots: {
        "scripts/clean.mjs": {
          max: 1,
          owner: "owner-platform",
          review_by: "2999-12-31",
          why: "该条目已经不需要了，应该删掉而不是留着",
        },
      },
      unimported: {},
    });
    const repo2 = makeFixtureRepo(t2);
    try {
      expectExit(runGuard(SELF, { args: ["--root", repo2.dir] }), {
        code: 1,
        contains: ["clean.mjs", "该删条目了"],
        withinMs: 20000,
        label: "盲区 known 腐烂",
      });
    } finally {
      repo2.cleanup();
    }
  });

  push("⑤-c 盲区 known 基线缺失 ⇒ 结构红（「0 处命中」与「没有判据」必须能分开）", () => {
    const t = baseTree();
    delete t["scripts/script-main-guard-blindspots.json"];
    const repo = makeFixtureRepo(t);
    try {
      expectExit(runGuard(SELF, { args: ["--root", repo.dir] }), {
        code: 1,
        contains: ["script-main-guard-blindspots.json"],
        withinMs: 20000,
        label: "盲区基线缺失",
      });
    } finally {
      repo.cleanup();
    }
  });

  // ── 判据 ⑥：用了 isMainEntry 但没 import（R5/task-26）────────────────────
  push("⑥-a 【未 import】裸调用 isMainEntry( 但无 import/定义 ⇒ 红点名；补 import 后绿", () => {
    const t = baseTree();
    const fileAbs = "scripts/no-import.mjs";
    t[fileAbs] = [
      "function main() { return 0; }",
      "if (process.argv[1] && isMainEntry(import.meta.url)) main();",
      "",
    ].join("\n");
    const repo = makeFixtureRepo(t);
    try {
      expectExit(runGuard(SELF, { args: ["--root", repo.dir] }), {
        code: 1,
        contains: ["no-import.mjs:2", "isMainEntry"],
        withinMs: 20000,
        label: "未 import 红",
      });
      // 补上 import（多行 import 形态）后必须绿 —— 证明判据不是「见到 isMainEntry 就红」。
      writeFileSync(
        join(repo.dir, fileAbs),
        [
          "import {",
          "  isMainEntry,",
          '} from "./lib/script-entry.mjs";',
          "function main() { return 0; }",
          "if (process.argv[1] && isMainEntry(import.meta.url)) main();",
          "",
        ].join("\n"),
        "utf8",
      );
      expectExit(runGuard(SELF, { args: ["--root", repo.dir] }), {
        code: 0,
        absent: ["no-import.mjs"],
        withinMs: 20000,
        label: "多行 import 绿",
      });
    } finally {
      repo.cleanup();
    }
  });

  push("⑥-b 【未 import·ALLOW】带理由 ⇒ 绿；光秃秃 `ALLOW:` ⇒ 仍红（关灯键不算豁免）", () => {
    const t = baseTree();
    t["scripts/allowed-unimported.mjs"] = [
      "function main() { return 0; }",
      "// ALLOW: 文档示例，演示漏 import 会在运行期抛 ReferenceError",
      "if (process.argv[1] && isMainEntry(import.meta.url)) main();",
      "",
    ].join("\n");
    t["scripts/allowed-unimported-empty.mjs"] = [
      "function main() { return 0; }",
      "// ALLOW:",
      "if (process.argv[1] && isMainEntry(import.meta.url)) main();",
      "",
    ].join("\n");
    const repo = makeFixtureRepo(t);
    try {
      expectExit(runGuard(SELF, { args: ["--root", repo.dir] }), {
        code: 1,
        contains: ["allowed-unimported-empty.mjs"],
        absent: ["allowed-unimported.mjs"],
        withinMs: 20000,
        label: "未 import ALLOW",
      });
    } finally {
      repo.cleanup();
    }
  });

  push("⑥-c 【未 import·known】登记后绿；缺 why（<12 字）⇒ 红（人工签字才算数）", () => {
    const t = baseTree();
    t["scripts/no-import.mjs"] = [
      "function main() { return 0; }",
      "if (process.argv[1] && isMainEntry(import.meta.url)) main();",
      "",
    ].join("\n");
    t["scripts/script-main-guard-blindspots.json"] = JSON.stringify({
      owner: "owner-platform",
      review_by: "2999-12-31",
      reviewWhy: "夹具用整表期限：复核 ⑤ 的形态清单是否仍然够用",
      blindSpots: {},
      unimported: {
        "scripts/no-import.mjs": {
          max: 1,
          owner: "owner-platform",
          review_by: "2999-12-31",
          why: "历史脚本，本轮先登记后补 import（有主有期限）",
        },
      },
    });
    const repo = makeFixtureRepo(t);
    try {
      expectExit(runGuard(SELF, { args: ["--root", repo.dir] }), {
        code: 0,
        absent: ["no-import.mjs"],
        withinMs: 20000,
        label: "未 import known 绿",
      });
    } finally {
      repo.cleanup();
    }
    const t2 = baseTree();
    t2["scripts/no-import.mjs"] = t["scripts/no-import.mjs"];
    t2["scripts/script-main-guard-blindspots.json"] = JSON.stringify({
      blindSpots: {},
      unimported: {
        "scripts/no-import.mjs": { max: 1, owner: "owner-platform", review_by: "2999-12-31", why: "短" },
      },
    });
    const repo2 = makeFixtureRepo(t2);
    try {
      expectExit(runGuard(SELF, { args: ["--root", repo2.dir] }), {
        code: 1,
        contains: ["no-import.mjs", "why 太短"],
        withinMs: 20000,
        label: "未 import known 缺理由",
      });
    } finally {
      repo2.cleanup();
    }
  });

  // ── 判据 ⑧：盲区表**整表**期限（R12/task-49）────────────────────────────
  // 这一组用例守的是一条**空表也成立**的不变量：⑤/⑥ 两张表当前 0 条登记 ⇒ 条目级
  // review_by 没有对象可判 ⇒ 判据面本身（⑤ 只抽样 3 种形态）没人复核这件事，
  // 没有任何判据能变红。⑧ 把「表本身」也变成有期限的东西。
  push("⑧-a 【整表期限】盲区表带 owner/review_by/reviewWhy ⇒ 绿；缺任一 ⇒ 红（空表也要有主有期）", () => {
    const t = baseTree();
    // 故意只写两张空表、**不写**顶层 owner/review_by/reviewWhy：这就是本仓当前的
    // 真实形态（R5 建立时空表），⑧-a 要证明的正是「空表也逃不过期限」。
    t["scripts/script-main-guard-blindspots.json"] = JSON.stringify({
      blindSpots: {},
      unimported: {},
    });
    const repo = makeFixtureRepo(t);
    try {
      expectExit(runGuard(SELF, { args: ["--root", repo.dir] }), {
        code: 1,
        contains: ["script-main-guard-blindspots.json", "owner", "review_by", "reviewWhy"],
        withinMs: 20000,
        label: "整表期限缺失",
      });
    } finally {
      repo.cleanup();
    }
    // reviewWhy 太短（<12 字）同样红：短理由等于没有理由。
    const t2 = baseTree();
    t2["scripts/script-main-guard-blindspots.json"] = JSON.stringify({
      owner: "owner-platform",
      review_by: "2999-12-31",
      reviewWhy: "短",
      blindSpots: {},
      unimported: {},
    });
    const repo2 = makeFixtureRepo(t2);
    try {
      expectExit(runGuard(SELF, { args: ["--root", repo2.dir] }), {
        code: 1,
        contains: ["reviewWhy"],
        withinMs: 20000,
        label: "整表理由太短",
      });
    } finally {
      repo2.cleanup();
    }
  });

  push("⑧-b 【整表期限·过期】review_by 已过 ⇒ 红（点名「判据面本身」而不是条目）", () => {
    const t = baseTree();
    t["scripts/script-main-guard-blindspots.json"] = JSON.stringify({
      owner: "owner-platform",
      review_by: "2999-12-31",
      reviewWhy: "夹具用整表期限：复核 ⑤ 的形态清单是否仍然够用",
      owner: "owner-platform",
      review_by: "2020-01-01",
      reviewWhy: "这张表已经过期了：复核时该重新审视 ⑤ 的形态清单够不够用",
      blindSpots: {},
      unimported: {},
    });
    const repo = makeFixtureRepo(t);
    try {
      expectExit(runGuard(SELF, { args: ["--root", repo.dir] }), {
        code: 1,
        contains: ["整表复核期限已过", "2020-01-01", "第 4 种形态"],
        withinMs: 20000,
        label: "整表期限过期",
      });
    } finally {
      repo.cleanup();
    }
  });

  push("⑧-c 【整表期限·反证】把日期改成「昨天」⇒ 必须红；改成「明天」⇒ 必须绿（证明它真的按今天判）", () => {
    // 反证的意义：⑧-b 只证明「2020-01-01 会红」，那用一句 `review_by !== ""` 也能过。
    // 这里用**相对今天**的两个日期夹住它：昨天必红、明天必绿 ⇒ 判据真的读了
    // today 并与 review_by 比较，而不是恒红或恒绿。
    const dayMs = 86_400_000;
    const today = utcDay();
    const iso = (d) => new Date(d * dayMs).toISOString().slice(0, 10);
    const run = (reviewBy, label) => {
      const t = baseTree();
      t["scripts/script-main-guard-blindspots.json"] = JSON.stringify({
        owner: "owner-platform",
        review_by: reviewBy,
        reviewWhy: "相对今天构造的期限夹具：用来证明判据按今天的 UTC 日序号判定",
        blindSpots: {},
        unimported: {},
      });
      const repo = makeFixtureRepo(t);
      try {
        expectExit(runGuard(SELF, { args: ["--root", repo.dir] }), { code: 0, withinMs: 20000, label });
      } finally {
        repo.cleanup();
      }
    };
    // 昨天：必须红（这里故意用「期望绿」的 run 去撞，撞不动就说明判据没牙）。
    let redAsExpected = false;
    try {
      run(iso(today - 1), "昨天应当红");
    } catch {
      redAsExpected = true;
    }
    if (!redAsExpected) {
      throw new Error("【判据没牙】review_by = 昨天 仍然绿 —— 整表期限判据没有真的比较日期");
    }
    // 明天：必须绿（否则判据是恒红，等于把所有人都挡在门外）。
    run(iso(today + 1), "明天应当绿");
  });

  push("⑧-d 【整表期限·阻断 --update】表过期时 `--update` 必须拒绝写（不许顺手续期）", () => {
    const t = baseTree();
    t["scripts/legacy-exp.mjs"] = bareFileSrc();
    t["scripts/script-main-guard-baseline.json"] = baselineDoc();
    t["scripts/script-main-guard-blindspots.json"] = JSON.stringify({
      owner: "owner-platform",
      review_by: "2020-01-01",
      reviewWhy: "过期夹具：--update 不该有权替盲区表续期（那是人工签字的事）",
      blindSpots: {},
      unimported: {},
    });
    const repo = makeFixtureRepo(t);
    const baselineAbs = join(repo.dir, "scripts", "script-main-guard-baseline.json");
    try {
      const before = readFileSync(baselineAbs, "utf8");
      expectExit(
        runGuard(SELF, {
          args: [
            "--root", repo.dir, "--update",
            "--update-owner", "platform",
            "--update-review-by", "2999-12-31",
            "--update-why", "新增条目所需的三件套，用来撞 --update 的拒绝路径",
          ],
        }),
        {
          code: 1,
          contains: ["一个字节都没写", "整表复核期限已过"],
          withinMs: 20000,
          label: "--update 被整表过期拦住",
        },
      );
      if (readFileSync(baselineAbs, "utf8") !== before) {
        throw new Error("【拒绝写失效】整表过期时 --update 仍然改写了 ④ 的基线");
      }
    } finally {
      repo.cleanup();
    }
  });

  // ── 判据 ④ 的**记录式棘轮**（R14/task-56）：归零是状态，不是一次性事件 ──
  // ④-q 是「真仓库基线必须为空」的直接断言（只读，不改任何文件）；
  // ④-r/④-s 是反证：把「闸门开回去」的两种走法各撞一次，必须都红。
  // 没有这三条，「基线归零」在测试面里没有任何证据 —— 它只体现在一个 `{}` 上。
  push("④-q 真仓库基线必须为空：entries = {} 且 $ratchet.maxEntries = 0（归零是状态）", () => {
    const abs = join(REPO_ROOT, BARE_BASELINE_FILE);
    if (!existsSync(abs)) {
      throw new Error(`【归零不可证】读不到 ${BARE_BASELINE_FILE} —— 缺失时「0 条」与「没有判据」分不开`);
    }
    const doc = JSON.parse(readFileSync(abs, "utf8"));
    const count = Object.keys(doc.entries ?? {}).length;
    if (count !== 0) {
      throw new Error(
        `【归零回退】真仓库基线又有 ${count} 条登记：${Object.keys(doc.entries).join("、")}\n` +
          `  R14/task-56 已把裸入口比较全部迁移到 isMainEntry；新条目必须走 isMainEntry，` +
          `不允许再登记成 known。`,
      );
    }
    if (doc.$ratchet?.maxEntries !== 0) {
      throw new Error(
        `【棘轮没锁死】$ratchet.maxEntries = ${JSON.stringify(doc.$ratchet?.maxEntries)}，应为 0 —— ` +
          `缺了它，一次带三件套的 --update 就能把条目合法写回。`,
      );
    }
    // 控制组：**真的**跑一遍主判据，确认它读到的也是空表（而不是这条断言自说自话）。
    const res = checkBareEntryComparisons(REPO_ROOT, utcDay());
    if (res.errors.length > 0) {
      throw new Error(`【主判据与断言不一致】主判据在真仓库上仍有 ${res.errors.length} 项：\n  ${res.errors[0]}`);
    }
    if (res.stats.registered !== 0 || res.stats.hits !== 0) {
      throw new Error(`【统计口径不一致】registered=${res.stats.registered}、hits=${res.stats.hits}，都应为 0`);
    }
  });

  push("④-r 【反证】把真仓库基线改回「1 条 + $ratchet=1」⇒ 主判据必须红（闸门关不上）", () => {
    // 不碰真仓库文件：把基线原文复制进夹具树，再用 `--root` 指向它。
    // 但夹具树**不含守卫本体** ⇒ 地板不施加（`isSelfRepo` 为假）⇒ 这条用例
    // 必须显式模拟「真仓库」：把守卫本体也复制进去，让地板生效。
    const t = baseTree();
    t["scripts/check-script-main-guard.mjs"] = readFileSync(SELF, "utf8");
    t["scripts/legacy-back.mjs"] = bareFileSrc();
    t["scripts/script-main-guard-baseline.json"] = JSON.stringify({
      $ratchet: { maxEntries: 1 },
      entries: {
        "scripts/legacy-back.mjs": {
          max: 1, owner: "owner-platform", review_by: "2999-12-31",
          why: "反证：把一条裸比较重新登记回基线，闸门必须立刻关上",
        },
      },
    });
    for (const f of ["guard-selftest.mjs", "script-entry.mjs", "ratchet-baseline.mjs", "agent-coverage.mjs"]) {
      t[`scripts/lib/${f}`] = readFileSync(join(dirname(HERE), "lib", f), "utf8");
    }
    const repo = makeFixtureRepo(t);
    try {
      expectExit(runGuard(join(repo.dir, GUARD_SELF), { args: ["--root", repo.dir] }), {
        code: 1,
        contains: ["超过条目上界 0", "legacy-back.mjs"],
        withinMs: 20000,
        label: "回填 1 条必须红",
      });
    } finally {
      repo.cleanup();
    }
  });

  push("④-s 【反证】`--update` 想把条目写回 ⇒ 拒绝写且字节不变（归零不可被机械重算填回）", () => {
    const t = baseTree();
    t["scripts/check-script-main-guard.mjs"] = readFileSync(SELF, "utf8");
    t["scripts/legacy-fill.mjs"] = bareFileSrc();
    t["scripts/script-main-guard-baseline.json"] = baselineDoc();
    for (const f of ["guard-selftest.mjs", "script-entry.mjs", "ratchet-baseline.mjs", "agent-coverage.mjs"]) {
      t[`scripts/lib/${f}`] = readFileSync(join(dirname(HERE), "lib", f), "utf8");
    }
    const repo = makeFixtureRepo(t);
    const baselineAbs = join(repo.dir, "scripts", "script-main-guard-baseline.json");
    try {
      const before = readFileSync(baselineAbs, "utf8");
      expectExit(
        runGuard(join(repo.dir, GUARD_SELF), {
          args: [
            "--root", repo.dir, "--update",
            "--update-owner", "owner-platform",
            "--update-review-by", "2999-12-31",
            "--update-why", "反证：三件套齐全也不许把归零的基线重新填满",
          ],
        }),
        {
          code: 1,
          contains: ["一个字节都没写", "超过归零后的上界 0"],
          withinMs: 20000,
          label: "--update 回填被拒",
        },
      );
      if (readFileSync(baselineAbs, "utf8") !== before) {
        throw new Error("【拒绝写失效】--update 被拒时仍然改写了基线");
      }
    } finally {
      repo.cleanup();
    }
  });

  const failed = reportCases(cases, { title: "check-script-main-guard selftest" });
  process.exit(failed === 0 ? 0 : 1);
}

function argValue(argv, flag) {
  const eq = argv.find((a) => a.startsWith(`${flag}=`));
  if (eq) return eq.slice(flag.length + 1);
  const at = argv.indexOf(flag);
  return at >= 0 && at + 1 < argv.length ? argv[at + 1] : null;
}

/**
 * `--update` 的 CLI：跑规划 → 拒绝就原样退出 → 同意就落盘并**自证**。
 *
 * 落盘前那道「自洽检查」照抄 `check-atlas-counts.mjs` 的做法：用**同一批解析器**
 * 复读刚写出的文本，确认每一条的 max 都等于实测值、且没有留下「实测 0 处」的条目。
 * 它不替代判据，只防「偏移量/序列化算错 ⇒ 写出一份谁也看不懂的基线」。
 */
function runUpdate(argv) {
  const root = resolve(argValue(argv, "--root") ?? REPO_ROOT);
  const raiseReason = argValue(argv, "--allow-raise") ?? "";
  const allowRaise = argv.some((a) => a === "--allow-raise" || a.startsWith("--allow-raise="));
  const newEntry = {
    owner: argValue(argv, "--update-owner") ?? "",
    review_by: argValue(argv, "--update-review-by") ?? "",
    why: argValue(argv, "--update-why") ?? "",
  };
  const plan = planBaselineUpdate({
    root,
    allowRaise,
    raiseReason,
    newEntry,
  });
  if (!plan.ok) {
    for (const line of plan.out) console.error(line);
    return 1;
  }
  // 「条目没变」不等于「文件没变」：`$comment` 的计数与扫描面自证行也要同步。
  // 所以判据是**字节**，不是 `changes.length` —— 否则注释会永远停在旧数字上。
  const abs = join(root, BARE_BASELINE_FILE);
  const prevText = existsSync(abs) ? readFileSync(abs, "utf8") : "";
  if (plan.text === prevText) {
    console.log(`✔ ${BARE_BASELINE_FILE} 已与实测一致，无需写回（棘轮状态：只减不增，未动）。`);
    return 0;
  }
  writeFileSync(abs, plan.text, "utf8");
  // 判据 ⑦①（运行期自证）：落盘后**重算一次**，断言「同一棵树 ⇒ 同一串字节」。
  // 抓的是真的写进文件的漂移（时间戳 / 随机 id / 不稳定排序），不依赖 selftest
  // 是否被跑到 —— 生成器一旦不幂等，每次 `--update` 都是一次无意义 diff。
  const replan = planBaselineUpdate({ root, allowRaise, raiseReason, newEntry });
  if (!replan.ok || replan.text !== plan.text) {
    writeFileSync(abs, prevText, "utf8"); // 回滚：不让一次非幂等写入留下半张表
    console.error(
      "✘ 生成器不幂等：落盘后重算的字节与刚写出的不一致 —— 已回滚到写入前的基线（一个字节都没留下）。",
    );
    console.error(
      "  这通常意味着 `--update` 引入了随运行变化的字段（时间戳 / 随机 id / 不稳定排序）。",
    );
    if (!replan.ok) for (const line of replan.out) console.error(`  ${line}`);
    return 1;
  }
  // 落盘后自洽：用同一批函数复读，断言「写出去的表 = 实测」。
  const verifyErrors = checkBareEntryComparisons(root, utcDay());
  if (verifyErrors.errors.length > 0) {
    console.error("✘ 写回后自检不通过（写出去的表与实测不一致）—— 请人工复核本次改动：");
    for (const e of verifyErrors.errors) console.error(`   · ${e}`);
    return 1;
  }
  console.log(
    `✔ ${BARE_BASELINE_FILE} 已按实测重算（条目变更 ${plan.changes.length} 项；` +
      `$comment 计数与扫描面自证行已同步）：`,
  );
  for (const c of plan.changes) console.log(`   · ${c}`);
  if (plan.raised.length > 0) {
    console.log("");
    console.log(`⚠️ 其中 ${plan.raised.length} 项是**上调**（--allow-raise 签字）：理由已写进对应条目的 why。`);
    console.log("   复核时请优先看这些条目 —— 上调是这条棘轮唯一需要人负责的方向。");
  }
  return 0;
}

function main(argv) {
  const eq = argv.find((a) => a.startsWith("--root="));
  const at = argv.indexOf("--root");
  const rootArg = eq ? eq.slice("--root=".length) : at >= 0 && at + 1 < argv.length ? argv[at + 1] : null;
  const errors = check(resolve(rootArg ?? REPO_ROOT));
  const meta = errors.meta ?? {};
  if (errors.length === 0) {
    console.log(
      `✔ main-guard 守卫通过：扫描 ${meta.total} 个脚本，${meta.guarded} 个已有 guard；` +
        `「有 export 且顶层有动作」的脚本全部带 guard；无 export 的可执行脚本均已登记豁免；` +
        `裸入口比较 ${meta.bareHits} 处 / ${meta.bareFiles} 个文件，全部已迁移或在基线登记（${meta.bareRegistered} 条）；` +
        `盲区抽样（拆行 / Object.is / localeCompare）${meta.blindHits} 处（登记 ${meta.blindRegistered} 条）；` +
        `isMainEntry 未 import ${meta.unimportedHits} 处（登记 ${meta.unimportedRegistered} 条）；` +
        // 盲区表的**整表**期限也印出来：绿的时候就得看得见「还有几天要复核」，
        // 否则到期那天只会看到一条突然冒出来的红，没人知道它在说什么。
        `盲区表整表复核 ${meta.blindReviewBy ?? "（未写）"}（还剩 ${meta.blindDaysLeft ?? "?"} 天）。`,
    );
    return 0;
  }
  console.error(`✘ main-guard 守卫：${errors.length} 项`);
  for (const e of errors) console.error(`   · ${e}`);
  return 1;
}

if (process.argv[1] && isMainEntry(import.meta.url)) {
  const argv = process.argv.slice(2);
  if (argv.includes("--selftest")) process.exit(runSelftest());
  else if (argv.includes("--update")) process.exit(runUpdate(argv));
  else process.exit(main(argv));
}

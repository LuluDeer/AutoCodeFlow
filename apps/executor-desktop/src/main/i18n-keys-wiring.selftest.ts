/**
 * Round 10 / task-43 B：**桌面端 i18n 键位守卫的接线自检**。
 *
 * ## 为什么需要这个文件（而不是只写 `scripts/check-i18n-keys.mjs`）
 *
 * `scripts/check-i18n-keys.mjs` 是判据本体，跑 `node scripts/check-i18n-keys.mjs`
 * 会给出真实结论。但「有一个脚本」和「有一道闸」是两件事——本仓反复踩过的形态
 * （见 `scripts/check-desktop-selftests-wired.mjs` 头注）是：**守卫存在、判据也对，
 * 但没人跑它**。Round 9 的缺口正是这一类：口径写在 `retryable-chain.selftest.mjs`
 * 的一段手写断言里，只覆盖一个文件、且新加文件不会被扫到。
 *
 * 而且 `scripts/check-desktop-selftests-wired.mjs` 的判据只认
 * `dist-selftest/*.js` 与 `*.selftest.mjs` 两种形态——它**看不见**一条裸的
 * `node scripts/check-i18n-keys.mjs`。实测把该条从 `test:main` 里删掉，那道守卫
 * 仍然 exit 0。所以「守卫被摘掉」这件事必须有别的东西来发现，那个东西就是本文件。
 *
 * ## 判据（每条都会红，不是文档）
 *
 *   ① `package.json` 有 `check:i18n` 且指向 `scripts/check-i18n-keys.mjs`；
 *   ② `check:i18n:selftest` 存在且带 `--selftest`；
 *   ③ `test:main` **真的**执行了 `node scripts/check-i18n-keys.mjs`（裸脚本形态，
 *      不是被某个 selftest 间接 import）——这一条就是上面那个「守卫没人跑」的闸；
 *   ④ 脚本文件本身存在（`check:i18n` 指向空气 = 命令 ENOENT，不是「已接线」）；
 *   ⑤ 脚本**不是**空壳：必须含三条判据的关键实现锚点（漏 en / 漏 zh / 引用不存在 /
 *      占位符），且带 `--selftest` 分支——防止有人把判据删空、只留一个 `exit 0`；
 *   ⑥ 反向：`test:main` 里不得出现 `check-i18n-keys.mjs --selftest`（selftest 属于
 *      开发期验证，跑在每次 test:main 里会把 90+ selftest 的耗时再翻一倍；
 *      而「只跑 selftest 不跑真扫描」是最隐蔽的假绿——selftest 全绿但真仓没扫过）。
 *
 * 判据⑤的锚点是**行为契约**而非排版：只要判据被删/被换成恒真，锚点就消失。
 * 反过来，正常改文案/加键不会碰这些锚点，不会造成噪音。
 *
 * Run via: npm run test:main
 */
import * as assert from 'node:assert';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

/**
 * 本文件编译后落在 `dist-selftest/`，包根是它的上一级。
 *
 * 用 `__dirname` 而不是 `import.meta.url`：`tsconfig.selftest.json` 输出的是
 * CommonJS（`module: node16` + 包内无 `"type": "module"`），`import.meta`
 * 在那种输出里直接编译报错 TS1470。
 */
const PKG_ROOT = resolve(__dirname, '..');

export const GUARD_REL = 'scripts/check-i18n-keys.mjs';
/** `test:main` 里必须出现的那条裸命令（形态即契约）。 */
export const TEST_MAIN_NEEDLE = 'node scripts/check-i18n-keys.mjs';

/** 判据⑤的锚点：每条对应脚本里一段不可省的实现。 */
export const CRITERIA_ANCHORS: ReadonlyArray<readonly [string, string]> = [
  ['漏 en 判据', "kind: 'missing-en'"],
  ['漏 zh 判据', "kind: 'missing-zh'"],
  ['引用不存在的键判据', "kind: 'unknown-ref'"],
  ['占位符判据', "kind: 'placeholder-mismatch'"],
  ['重复键判据', "kind: 'duplicate-key'"],
  ['结构红出口', 'structure.push'],
  ['selftest 分支', "process.argv.includes('--selftest')"],
  ['反证注入点（判据① 可被摘掉）', '反证注入'],
];

function main(): void {
  const pkgPath = join(PKG_ROOT, 'package.json');
  assert.ok(existsSync(pkgPath), `读不到 ${pkgPath} —— 接线判据的事实源消失（不是「已接线」）`);
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as {
    scripts?: Record<string, string>;
  };
  const scripts = pkg.scripts ?? {};

  // ── ① check:i18n 指向守卫 ──────────────────────────────────────────────
  const checkI18n = scripts['check:i18n'];
  assert.equal(
    typeof checkI18n, 'string',
    'package.json 缺 `check:i18n` 脚本 —— 守卫没有任何标准入口，只能靠人记得手敲路径',
  );
  assert.ok(
    checkI18n.includes(GUARD_REL),
    `\`check:i18n\` 没有指向 ${GUARD_REL}（实际：${checkI18n}）`,
  );

  // ── ② selftest 入口带 --selftest ───────────────────────────────────────
  const checkSelf = scripts['check:i18n:selftest'];
  assert.equal(
    typeof checkSelf, 'string',
    'package.json 缺 `check:i18n:selftest` —— 判据本身没有可执行的反证入口',
  );
  assert.ok(
    checkSelf.includes(GUARD_REL) && checkSelf.includes('--selftest'),
    `\`check:i18n:selftest\` 必须跑 ${GUARD_REL} --selftest（实际：${checkSelf}）`,
  );

  // ── ③ test:main 真的执行守卫（本条是 Round 9 缺口的正面闸）─────────────
  const testMain = scripts['test:main'];
  assert.equal(typeof testMain, 'string', 'package.json 缺 `test:main` —— 接线判据的来源消失');
  assert.ok(
    testMain.includes(TEST_MAIN_NEEDLE),
    `\`test:main\` 没有执行 \`${TEST_MAIN_NEEDLE}\` —— 守卫存在但没人跑（Round 9 的缺口原样复发）`,
  );

  // ── ⑥ 反向：不许把 selftest 塞进 test:main（耗时翻倍 / 假绿形态）───────
  assert.ok(
    !testMain.includes('check-i18n-keys.mjs --selftest'),
    '`test:main` 里不该跑 `check-i18n-keys.mjs --selftest`：真扫描才是门禁，selftest 属开发期验证',
  );

  // ── ④ 脚本文件存在 ────────────────────────────────────────────────────
  const guardPath = join(PKG_ROOT, GUARD_REL);
  assert.ok(
    existsSync(guardPath),
    `\`check:i18n\` 指向的 ${GUARD_REL} 不存在 —— 命令会直接 ENOENT（不是「已接线」）`,
  );

  // ── ⑤ 脚本不是空壳：判据锚点必须都在 ──────────────────────────────────
  const guardSrc = readFileSync(guardPath, 'utf8');
  for (const [label, anchor] of CRITERIA_ANCHORS) {
    assert.ok(
      guardSrc.includes(anchor),
      `守卫里找不到「${label}」的实现锚点（${anchor}）—— 判据被删空/改成恒真了`,
    );
  }
  // 退出码契约：真扫描红必须 exit 1（否则闸不关门，报告在说话也没用）。
  assert.ok(
    /process\.exit\(1\)/.test(guardSrc),
    '守卫里没有任何 `process.exit(1)` —— 判据算对了但退出码恒 0，CI 全绿',
  );
  // 扫描面下界：不许退化成「扫到 0 个 = 全绿」。
  assert.ok(
    /MIN_TEXTS_FILES/.test(guardSrc) && /MIN_KEYS/.test(guardSrc),
    '守卫缺少扫描面下界（MIN_TEXTS_FILES / MIN_KEYS）—— 「扫到 0 个」会变成永真断言',
  );

  console.log(
    `i18n-keys wiring selftest ok: check:i18n / check:i18n:selftest 均已接线，`
    + `test:main 真的执行 ${TEST_MAIN_NEEDLE}，守卫含 ${CRITERIA_ANCHORS.length} 条判据锚点 + exit(1) + 扫描面下界`,
  );
}

main();

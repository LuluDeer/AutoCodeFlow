#!/usr/bin/env node
/**
 * 桌面安装包**体积守卫**（P1「安装包瘦身」T1 的体积基线 / T4 硬闸共用同一份实现）。
 *
 * ## 为什么量产物而不是量源目录
 *
 * 任务书 §5 第 1 条明确否掉了「源目录 du」这一口径：resources/ 只是打包输入，
 * 真正决定用户体验的是**用户下载到的那个文件**（dmg / exe / AppImage / deb）与安装
 * 后的 .app / 安装目录。两者没有稳定换算关系——实测同一批输入，electron-builder 的
 * dmg 与 hdiutil 探针压缩比是 0.92（§2.5），NSIS 用 LZMA 固实压缩，Windows 的压缩比
 * 与 macOS 完全不同（§6 R-6）。所以本脚本只认**产物文件自身的字节数**。
 *
 * ## 阈值口径（单位 MiB，不是十进制 MB）
 *
 * 任务书正文里的「131 MB / 140 MB」来自实测 du 与 ls -l 的 MiB 读数
 * （123.1 个「MB」= 129,092,909 B），本脚本因此统一按 MiB（1024²）判，输出里显式
 * 标 MiB，不制造第二套口径。
 *
 * macOS dmg 的默认闸**按发布产物实测基线取值**，不是拍脑袋：desktop-v1.12.3
 * （2026-12-07）发布资产 x64 dmg 236.2 MiB / arm64 232.2 MiB；desktop-v1.12.4
 * （2026-12-16）实测 231.3 / 227.2 MiB（T1 的 locale 裁剪 + `.map` 不出包），
 * 取 240 MiB = 236.2 + 3.8 MiB 余量。
 * 注：2026-12-15 曾把基线误定为 117.8 MiB——那是本机未带随包 playwright/uv 的
 * 本地 dmg，不是发布产物；发布态 `ACF_BUNDLE_PLAYWRIGHT=1` 必然含约 171.5 MiB
 * 的 chromium_headless_shell，120 MiB 闸对任何发布包恒红。现已按真实发布资产
 * 校准；等 playwright 按需下载（desktop-package-slimming.md §3 路径 B / T3b）
 * 落地后，必须把阈值同步收紧到 ~131 MiB 口径，不能停在 240 MiB。
 * 数值与来源写在 THRESHOLDS_MIB / THRESHOLD_SOURCE 上，改它等于改发布承诺
 * （同步 apps/executor-desktop/README.md 的「安装包体积闸」节）。
 *
 * 其它平台**故意不给阈值**：Windows .exe（NSIS/LZMA）、Linux .AppImage（squashfs）
 * 本机未实测，下限未知；先只记录、拿到几轮 CI 真实字节数再校准，避免拍一个假阈值
 * 把闸变成「永远红」或「永远绿」。§2.5 的原话就是「需要一条 CI 打印 .exe 字节数的
 * 步骤来定论」。
 *
 * ## 语义（防止这道闸变成假防线）
 *
 *   · **默认就判**：某类产物有阈值就越界即 exit 1。历史上本仓库吃过「记录 + 不阻塞」
 *     的亏（审计结论：会说话的闸不关门，比没有闸更危险），因此「只记录」必须**显式**
 *     --no-enforce，不能是默认。
 *   · **空产物目录 = 红**：没有产物时「0 个越界」读起来像绿，实际上什么都没验
 *     （与 release-desktop.yml 自己那条「未找到任何安装包产物 → exit 1」同口径）。
 *   · **阈值比较用整数字节**，展示才换算 MiB，不在浮点上判大小。
 *
 * 用法：
 *   node scripts/check-desktop-installer-size.mjs [--dir <dir>] [--max-mb <n>]
 *                                                 [--no-enforce] [--selftest]
 *   --dir         产物目录（默认 apps/executor-desktop/dist-electron）
 *   --max-mb      **覆盖**所有产物类型的阈值（MiB）
 *   --no-enforce  只打印不判红（基线采集用；缺目录 / 空目录仍红）
 *   --selftest    在临时 fixture 里跑真脚本；每条用例断言退出码 + 关键文本 + <1s
 *
 * 阈值优先级：`--max-mb <n>` > `$DESKTOP_INSTALLER_MAX_MIB` > THRESHOLDS_MIB[扩展名]。
 * 环境变量与参数走同一套校验（非负数字，坏值一律 exit 1），所以 CI 与本地能用
 * 同一个开关临时放宽/收紧——野生环境变量不会被静默忽略。
 *
 * 越界时 stderr 逐产物输出**当前字节 / 当前 MiB / 阈值 / 超出多少**，随后列出
 * 「最大的前 10 个条目或文件」用于定位：dmg/exe 是压缩壳，不挂载/解包看不到内部
 * 条目，因此有已解包子目录（mac* / win-unpacked / linux-unpacked 等）就列其中最大
 * 的文件，没有则退回列出产物本身（并说明为什么定位不到内部条目）。
 *
 * 退出码：0=在闸内或记录模式；1=越界、无产物、参数或目录错误。
 */

import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve, sep } from "node:path";
import { REPO_ROOT, expectExit, reportCases, runGuard } from "./lib/guard-selftest.mjs";

/** 安装产物扩展名（小写）。blockmap / latest*.yml 不算产物。 */
export const ARTIFACT_EXTENSIONS = [".dmg", ".exe", ".appimage", ".deb", ".zip"];

/**
 * 每类产物的体积闸（MiB）。null = 尚未实测出基线，只记录不判红。
 * 改这里等于改发布承诺，必须同步 apps/executor-desktop/README.md 的「安装包体积闸」。
 */
export const THRESHOLDS_MIB = {
  // 发布产物实测：desktop-v1.12.3 x64 dmg 236.2 MiB / arm64 232.2 MiB；
  // desktop-v1.12.4 231.3 / 227.2 MiB。取 240 MiB = 236.2 + 3.8 MiB 余量。
  // （旧 120 基线 117.8 是本机未带随包 playwright/uv 的本地 dmg，误标为发布实测。）
  ".dmg": 240,
  ".exe": null,
  ".appimage": null,
  ".deb": null,
  ".zip": null,
};

/** 默认闸值的来源（越界输出里会原样打印，便于回答「这个 240 哪来的」）。 */
export const THRESHOLD_SOURCE =
  "desktop-v1.12.3 发布实测 x64 dmg 236.2 MiB（v1.12.4 实测 231.3 MiB）+ 3.8 MiB 余量";

/** 覆盖阈值的环境变量名（与 --max-mb 等价，值同为 MiB）。 */
export const THRESHOLD_ENV = "DESKTOP_INSTALLER_MAX_MIB";

const MIB = 1024 * 1024;

/** 越界时列出的条目上限；走目录树，深/大都要有界，不能把失败路径拖成超时。 */
const TOP_ENTRIES = 10;
const WALK_DEPTH_LIMIT = 8;
const WALK_FILE_LIMIT = 50_000;

/** 人类可读体积；判阈值**不用**它，只用整数字节。 */
export function formatMib(bytes) {
  return (bytes / MIB).toFixed(1) + " MiB";
}

/** 列出产物（只看目录第一层；electron-builder 的产物都平铺在 output 根）。 */
export function listArtifacts(dir) {
  if (!existsSync(dir)) {
    return { missing: true, artifacts: [] };
  }
  const entries = readdirSync(dir, { withFileTypes: true });
  const artifacts = [];
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const ext = extname(entry.name).toLowerCase();
    if (!ARTIFACT_EXTENSIONS.includes(ext)) continue;
    if (entry.name.includes(".blockmap")) continue;
    const abs = join(dir, entry.name);
    artifacts.push({ path: abs, name: entry.name, ext, bytes: statSync(abs).size });
  }
  artifacts.sort((a, b) => a.name.localeCompare(b.name));
  return { missing: false, artifacts };
}

/** 产物目录下的子目录（electron-builder 的 mac / mac-arm64 / win-unpacked / linux-unpacked）。 */
export function findUnpackedDirs(dir) {
  if (!existsSync(dir)) return [];
  const found = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    found.push(join(dir, entry.name));
  }
  return found.sort();
}

/**
 * 体积最大的前 N 个条目/文件。**尽力而为**：本函数只在越界（失败）路径上被调用，
 * 所以任何 I/O 失败都只让该条目缺席，绝不允许把「体积超了」变成「守卫崩了」。
 * 符号链接直接跳过（不跟链，避免解包目录里的 .app 别名绕圈）。
 */
export function largestEntries(roots, limit = TOP_ENTRIES) {
  const entries = [];
  let visited = 0;
  const walk = (abs, depth) => {
    if (depth > WALK_DEPTH_LIMIT || visited >= WALK_FILE_LIMIT) return;
    let dirents;
    try {
      dirents = readdirSync(abs, { withFileTypes: true });
    } catch {
      return;
    }
    for (const dirent of dirents) {
      if (visited >= WALK_FILE_LIMIT) return;
      const child = join(abs, dirent.name);
      if (dirent.isSymbolicLink()) continue;
      if (dirent.isDirectory()) {
        walk(child, depth + 1);
        continue;
      }
      if (!dirent.isFile()) continue;
      visited += 1;
      try {
        entries.push({ path: child, bytes: statSync(child).size });
      } catch {
        // 目录与 stat 之间被删掉的竞态文件：跳过即可，少一条不影响判定。
      }
    }
  };
  for (const root of roots) {
    try {
      if (statSync(root).isFile()) {
        entries.push({ path: root, bytes: statSync(root).size });
      } else {
        walk(root, 0);
      }
    } catch {
      // 不存在的根（例如没有已解包目录时的占位）静默跳过。
    }
  }
  entries.sort((a, b) => b.bytes - a.bytes);
  return entries.slice(0, limit);
}

/** 展示用：产物目录内的相对路径，目录外的保持绝对路径。 */
function displayPath(dir, abs) {
  return abs.startsWith(dir + sep) ? abs.slice(dir.length + sep.length) : abs;
}

/**
 * 判定一批产物。返回 { ok, lines, verdicts, offenders, total }：
 *   · ok === false 表示有产物越界（仅当 enforce）；
 *   · lines 是要打印的文本（已排序、无时间戳 → 输出确定，可做同基线逐字对比）。
 */
export function evaluate(artifacts, options = {}) {
  const { maxMb, enforce = true } = options;
  const verdicts = [];
  const lines = [];
  for (const item of artifacts) {
    const baseThreshold = Object.prototype.hasOwnProperty.call(THRESHOLDS_MIB, item.ext)
      ? THRESHOLDS_MIB[item.ext]
      : null;
    const thresholdMib = typeof maxMb === "number" ? maxMb : baseThreshold;
    const limitBytes = thresholdMib === null ? null : Math.round(thresholdMib * MIB);
    const over = limitBytes !== null && item.bytes > limitBytes;
    verdicts.push({ name: item.name, ext: item.ext, bytes: item.bytes, thresholdMib, over, enforce });
    const thresholdText = thresholdMib === null ? "阈值待校准（只记录）" : "阈值 " + thresholdMib + " MiB";
    const bytesText = String(item.bytes).padStart(12);
    lines.push(
      "  " + bytesText + " B  " + formatMib(item.bytes).padStart(12) + "  " + item.name +
        "  [" + thresholdText + "]" + (over ? "  ← 超阈值" : ""),
    );
  }
  const total = artifacts.reduce((sum, a) => sum + a.bytes, 0);
  lines.push("  合计 " + total + " B（" + formatMib(total) + "），" + artifacts.length + " 个产物");
  const offenders = verdicts.filter((v) => v.over);
  const ok = enforce ? offenders.length === 0 : true;
  return { ok, lines, verdicts, offenders, total };
}

function argValue(argv, flag) {
  const index = argv.indexOf(flag);
  if (index < 0) return undefined;
  const next = argv[index + 1];
  return next === undefined || next.startsWith("--") ? undefined : next;
}

/**
 * 解析阈值覆盖：`--max-mb` > `$DESKTOP_INSTALLER_MAX_MIB` > undefined（走 THRESHOLDS_MIB）。
 * 两条入口同一个校验（非负有限数），坏值返回 error 而不是静默退回默认值——
 * 静默退回等于「CI 里写错变量名 ⇒ 闸用默认值仍然绿」，是最贵的一种假绿。
 */
export function resolveMaxMb(argv, env = process.env) {
  const argRaw = argValue(argv, "--max-mb");
  const envRaw = env[THRESHOLD_ENV];
  const useEnv = argRaw === undefined && envRaw !== undefined && String(envRaw).trim() !== "";
  const raw = argRaw !== undefined ? argRaw : useEnv ? String(envRaw).trim() : undefined;
  if (raw === undefined) return { maxMb: undefined, source: "内置默认（THRESHOLDS_MIB）" };
  const origin = argRaw !== undefined ? "--max-mb" : "$" + THRESHOLD_ENV;
  const maxMb = Number(raw);
  if (!Number.isFinite(maxMb) || maxMb < 0) {
    return { error: origin + " 需要非负数字（MiB），收到 " + JSON.stringify(raw) };
  }
  return { maxMb, source: origin + "=" + raw + " MiB（覆盖内置默认）" };
}

// ── selftest ───────────────────────────────────────────────────────────────

function fixtureDir(files) {
  const dir = mkdtempSync(join(tmpdir(), "installer-size-selftest-"));
  for (const [name, bytes] of Object.entries(files)) {
    // 内容用重复字符占位：本脚本只读 stat.size，不解析产物格式。
    // 名字里带 "/" 时自动建中间目录（用来造已解包目录，验「前 10 大条目」）。
    const abs = join(dir, name);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, "x".repeat(bytes));
  }
  return dir;
}

export function selftest() {
  const script = resolve(REPO_ROOT, "scripts", "check-desktop-installer-size.mjs");
  const cases = [];
  const dirs = [];
  const make = (files) => {
    const dir = fixtureDir(files);
    dirs.push(dir);
    return dir;
  };
  const run = (args) => runGuard(script, { args });
  let failed = 0;

  try {
    // ① 正例控制组：阈值内的产物必须绿。没有它，「守卫永远红」也能让下面全过。
    {
      const dir = make({ "AutoCodeFlow-Executor-1.0.0-arm64.dmg": 8 * MIB });
      cases.push({
        name: "① 8 MiB dmg / 默认 240 MiB 闸 → 绿（控制组）",
        fn: () =>
          expectExit(run(["--dir", dir]), {
            code: 0,
            contains: ["8388608 B", "8.0 MiB", "阈值 240 MiB", "✔"],
            absent: ["超阈值"],
            withinMs: 1000,
            label: "under-threshold",
          }),
      });
    }

    // ② 核心反例：超阈值必须真红（而不是打印一行警告后 exit 0）。
    {
      const dir = make({ "AutoCodeFlow-Executor-1.0.0-arm64.dmg": 2 * MIB });
      cases.push({
        name: "② 2 MiB dmg + --max-mb 1 → exit 1（超阈值真红）",
        fn: () =>
          expectExit(run(["--dir", dir, "--max-mb", "1"]), {
            code: 1,
            contains: [
              "超阈值",
              "✖",
              "2097152 B",
              "当前 2097152 B（2.0 MiB）",
              "阈值 1 MiB",
              "超出 1048576 B（1.0 MiB）",
              "阈值来源：--max-mb=1 MiB",
              "最大的前 1 个条目/文件",
            ],
            withinMs: 1000,
            label: "over-threshold",
          }),
      });
    }

    // ③ 空目录不是绿：没有产物 = 什么都没验（与 release-desktop.yml 同口径）。
    {
      const dir = make({});
      cases.push({
        name: "③ 空产物目录 → exit 1（不许「0 个越界」冒充绿）",
        fn: () =>
          expectExit(run(["--dir", dir]), {
            code: 1,
            contains: ["未找到任何安装产物"],
            withinMs: 1000,
            label: "empty-dir",
          }),
      });
    }

    // ④ 目录不存在：路径错误不能被当成「无产物无越界」。
    {
      const dir = join(tmpdir(), "installer-size-selftest-does-not-exist");
      cases.push({
        name: "④ --dir 不存在 → exit 1 且是明确错误，不是崩栈",
        fn: () =>
          expectExit(run(["--dir", dir]), {
            code: 1,
            contains: ["不存在"],
            absent: ["at Object.", "at Module.", "at async", "ENOENT", "TypeError", "Error:"],
            withinMs: 1000,
            label: "missing-dir",
          }),
      });
    }

    // ⑤ 记录模式必须显式：--no-enforce 才能越过阈值。
    {
      const dir = make({ "AutoCodeFlow-Executor-1.0.0-arm64.dmg": 3 * MIB });
      cases.push({
        name: "⑤ 超阈值 + --no-enforce → exit 0 且标注记录模式",
        fn: () =>
          expectExit(run(["--dir", dir, "--max-mb", "1", "--no-enforce"]), {
            code: 0,
            contains: ["记录模式", "3145728 B"],
            absent: ["✖"],
            withinMs: 1000,
            label: "record-mode",
          }),
      });
    }

    // ⑥ 非产物文件不计入（否则 sha256 清单 / latest.yml 会污染体积口径）。
    {
      const dir = make({
        "AutoCodeFlow-Executor-1.0.0-arm64.dmg": 1 * MIB,
        "SHA256SUMS-macos-latest.txt": 4096,
        "latest-mac.yml": 2048,
        "AutoCodeFlow-Executor-1.0.0-arm64.dmg.blockmap": 8192,
      });
      cases.push({
        name: "⑥ 只有 1 个真产物（SHA256SUMS / latest.yml / blockmap 不计）",
        fn: () =>
          expectExit(run(["--dir", dir]), {
            code: 0,
            contains: ["1 个产物"],
            absent: ["SHA256SUMS", "blockmap", "latest-mac.yml"],
            withinMs: 1000,
            label: "artifact-filter",
          }),
      });
    }

    // ⑦ 未校准的平台只记录不红（Windows exe 阈值待 CI 实测，不能拍脑袋定）。
    {
      const dir = make({ "AutoCodeFlow-Executor-Setup-1.0.0.exe": 2 * MIB });
      cases.push({
        name: "⑦ .exe 无阈值 → 只记录不红，且显式标注待校准",
        fn: () =>
          expectExit(run(["--dir", dir]), {
            code: 0,
            contains: ["阈值待校准", "2097152 B"],
            withinMs: 1000,
            label: "uncalibrated-threshold",
          }),
      });
    }

    // ⑧ 量的是产物字节：同目录多产物必须逐个列出并求和。
    {
      const dir = make({ "A-1.0.0-arm64.dmg": 1 * MIB, "B-1.0.0-x64.dmg": 2 * MIB });
      cases.push({
        name: "⑧ 多产物逐个列出 + 合计字节正确（产物字节口径）",
        fn: () =>
          expectExit(run(["--dir", dir]), {
            code: 0,
            contains: ["1048576 B", "2097152 B", "合计 3145728 B", "2 个产物"],
            withinMs: 1000,
            label: "sum-artifacts",
          }),
      });
    }

    // ⑨ 输出确定性：同一 fixture 两次输出逐字相同（无时间戳 / 无随机序）。
    {
      const dir = make({ "B-1.0.0.dmg": 1024, "A-1.0.0.dmg": 2048 });
      cases.push({
        name: "⑨ 两次运行输出逐字相同（可做基线对比）",
        fn: () => {
          const first = run(["--dir", dir]);
          const second = run(["--dir", dir]);
          expectExit(first, { code: 0, withinMs: 1000, label: "determinism-1" });
          expectExit(second, { code: 0, withinMs: 1000, label: "determinism-2" });
          if (first.stdout !== second.stdout) {
            throw new Error("两次运行 stdout 不一致（输出里混入了时间戳或随机序）");
          }
          if (first.stdout.indexOf("A-1.0.0.dmg") > first.stdout.indexOf("B-1.0.0.dmg")) {
            throw new Error("产物未按名字排序输出");
          }
        },
      });
    }

    // ⑩ --max-mb 非法：参数错误必须红，不能被 Math.round(NaN) 静默放行。
    {
      const dir = make({ "A-1.0.0.dmg": 1024 });
      cases.push({
        name: "⑩ --max-mb 非数字 → exit 1（坏参数不许静默降级）",
        fn: () =>
          expectExit(run(["--dir", dir, "--max-mb", "abc"]), {
            code: 1,
            contains: ["--max-mb"],
            withinMs: 1000,
            label: "bad-args",
          }),
      });
    }

    // ⑪ 默认闸就是常量里的 240 MiB：241 MiB 必红。这条钉住「默认值真的生效」，
    // 否则改常量、或 evaluate 里把 baseThreshold 写成 null，都没人发现。
    {
      const dir = make({ "AutoCodeFlow-Executor-1.0.0-arm64.dmg": 241 * MIB });
      cases.push({
        name: "⑪ 241 MiB dmg / 无参数 → exit 1，报出当前值/阈值/超出量",
        fn: () =>
          expectExit(run(["--dir", dir]), {
            code: 1,
            contains: [
              "252706816 B",
              "阈值 240 MiB",
              "超出 1048576 B（1.0 MiB）",
              "阈值来源：内置默认",
              THRESHOLD_SOURCE,
            ],
            withinMs: 1000,
            label: "default-240-enforced",
          }),
      });
    }

    // ⑫ 239 MiB < 240：默认闸下的正例。⑪⑫ 夹住常量，改阈值两条必有一条红。
    {
      const dir = make({ "AutoCodeFlow-Executor-1.0.0-arm64.dmg": 239 * MIB });
      cases.push({
        name: "⑫ 239 MiB dmg / 无参数 → 绿（夹住 240 这个常量）",
        fn: () =>
          expectExit(run(["--dir", dir]), {
            code: 0,
            contains: ["250609664 B", "阈值 240 MiB", "✔"],
            absent: ["超阈值"],
            withinMs: 1000,
            label: "default-240-headroom",
          }),
      });
    }

    // ⑬ 环境变量覆盖：CI 与本地同一个开关；且 --max-mb 优先级高于环境变量。
    {
      const dir = make({ "AutoCodeFlow-Executor-1.0.0-arm64.dmg": 2 * MIB });
      cases.push({
        name: "⑬ $DESKTOP_INSTALLER_MAX_MIB 覆盖闸值，且 --max-mb 优先级更高",
        fn: () => {
          expectExit(runGuard(script, { args: ["--dir", dir], env: { DESKTOP_INSTALLER_MAX_MIB: "1" } }), {
            code: 1,
            contains: ["阈值来源：$DESKTOP_INSTALLER_MAX_MIB=1 MiB", "超出 1048576 B"],
            withinMs: 1000,
            label: "env-override",
          });
          expectExit(
            runGuard(script, { args: ["--dir", dir, "--max-mb", "5"], env: { DESKTOP_INSTALLER_MAX_MIB: "1" } }),
            {
              code: 0,
              contains: ["阈值来源：--max-mb=5 MiB", "✔"],
              absent: ["超阈值"],
              withinMs: 1000,
              label: "arg-beats-env",
            },
          );
        },
      });
    }

    // ⑭ 环境变量写坏：必须红。静默退回默认值 = 「CI 写错变量名仍然绿」。
    {
      const dir = make({ "A-1.0.0.dmg": 1024 });
      cases.push({
        name: "⑭ $DESKTOP_INSTALLER_MAX_MIB 非数字 → exit 1（坏环境变量不静默降级）",
        fn: () =>
          expectExit(runGuard(script, { args: ["--dir", dir], env: { DESKTOP_INSTALLER_MAX_MIB: "abc" } }), {
            code: 1,
            contains: ["$DESKTOP_INSTALLER_MAX_MIB", "需要非负数字"],
            withinMs: 1000,
            label: "bad-env",
          }),
      });
    }

    // ⑮ 越界时「前 10 大条目」：有已解包目录就展开其中最大的文件，且只列 10 条。
    {
      const files = { "AutoCodeFlow-Executor-1.0.0-arm64.dmg": 4 * MIB };
      for (let i = 1; i <= 12; i += 1) {
        files["mac-arm64/Resources/p" + String(i).padStart(2, "0") + ".bin"] = (13 - i) * 1024;
      }
      const dir = make(files);
      cases.push({
        name: "⑮ 越界时列出前 10 大条目（展开已解包目录、截断在第 10 条）",
        fn: () =>
          expectExit(run(["--dir", dir, "--max-mb", "1"]), {
            code: 1,
            contains: [
              "最大的前 10 个条目/文件",
              "mac-arm64/Resources/p01.bin",
              "mac-arm64/Resources/p09.bin",
            ],
            absent: ["p10.bin", "p11.bin", "p12.bin"],
            withinMs: 1000,
            label: "top-entries",
          }),
      });
    }
    // 必须**在 try 内**跑用例：fixture 目录在 finally 里删，跑用例前删掉就全变
    // 「目录不存在」——第一版就是这么假红的（断言看起来在验体积，实际在验 ENOENT）。
    failed = reportCases(cases, { title: "check-desktop-installer-size selftest" });
  } finally {
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  }

  if (failed > 0) process.exit(1);
}

// ── CLI ────────────────────────────────────────────────────────────────────

const invoked = process.argv[1]?.replace(/\\/g, "/").split("/").pop();

if (invoked === "check-desktop-installer-size.mjs") {
  if (process.argv.includes("--selftest")) {
    selftest();
  } else {
    const enforce = !process.argv.includes("--no-enforce");
    const resolved = resolveMaxMb(process.argv, process.env);
    if (resolved.error) {
      console.error("✖ " + resolved.error);
      process.exit(1);
    }
    const maxMb = resolved.maxMb;
    const dirArg = argValue(process.argv, "--dir");
    const dir = dirArg ? resolve(dirArg) : resolve(REPO_ROOT, "apps", "executor-desktop", "dist-electron");

    const { missing, artifacts } = listArtifacts(dir);
    if (missing) {
      console.error("✖ 安装产物目录不存在：" + dir);
      console.error("  先出包（npm run dist / dist:mac / dist:win）再量体积；空目录不等于 0 字节。");
      process.exit(1);
    }
    if (artifacts.length === 0) {
      console.error("✖ 未找到任何安装产物（" + ARTIFACT_EXTENSIONS.join(" / ") + "）：" + dir);
      process.exit(1);
    }

    const result = evaluate(artifacts, { maxMb, enforce });
    console.log("安装产物体积（" + dir + "）：");
    for (const line of result.lines) console.log(line);
    if (!enforce) {
      console.log(
        "ℹ 记录模式（--no-enforce）：只打印体积，不判红。判定由同一脚本不带此开关的那一步承担" +
          "（release-desktop.yml 的 Enforce installer artifact size cap）。",
      );
      process.exit(0);
    }
    if (!result.ok) {
      for (const offender of result.offenders) {
        const limitBytes = Math.round(offender.thresholdMib * MIB);
        const overBy = offender.bytes - limitBytes;
        console.error(
          "✖ 安装包体积超阈：" + offender.name +
            "  当前 " + offender.bytes + " B（" + formatMib(offender.bytes) + "）" +
            "  阈值 " + offender.thresholdMib + " MiB" +
            "  超出 " + overBy + " B（" + formatMib(overBy) + "）",
        );
      }
      console.error("  共 " + result.offenders.length + " 个产物越界；阈值来源：" + resolved.source + "，基准 " + THRESHOLD_SOURCE);
      const unpacked = findUnpackedDirs(dir);
      const top = largestEntries([...artifacts.map((a) => a.path), ...unpacked]);
      console.error("  最大的前 " + top.length + " 个条目/文件（定位体积来源）：");
      for (const entry of top) {
        console.error(
          "    " + String(entry.bytes).padStart(12) + " B  " + formatMib(entry.bytes).padStart(12) + "  " + displayPath(dir, entry.path),
        );
      }
      if (unpacked.length === 0) {
        console.error(
          "  注：目录里没有已解包子目录，列到的是产物文件本身——" +
            "dmg 需 `hdiutil attach`、exe 需先解 NSIS 外壳",
        );
        console.error("      才能看到内部条目；拿到 .app / win-unpacked 后本步会自动展开。");
      }
      console.error("  缩体积的既有路径见 docs/plan/desktop-package-slimming.md §3；不要调高阈值了事。");
      process.exit(1);
    }
    const largest = Math.max(...artifacts.map((a) => a.bytes));
    console.log(
      "✔ 安装包体积在闸内：" + artifacts.length + " 个产物，最大 " + formatMib(largest) +
        "；阈值来源：" + resolved.source + "；未校准类型只记录",
    );
  }
}

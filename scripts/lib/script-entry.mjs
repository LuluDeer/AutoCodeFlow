#!/usr/bin/env node
/**
 * 脚本入口判定的**中性共用件**（零依赖，只碰 node 内置）。
 *
 * ## 为什么单独一个文件（而不是塞进 `guard-selftest.mjs`）
 *
 * 这三个函数原本长在 `scripts/lib/guard-selftest.mjs` 里。问题是**谁需要它们**：
 * 需要的是 `scripts/**` 下**所有 ESM 脚本**（含运维脚本、链运行器、生成器），
 * 而 `guard-selftest.mjs` 是「守卫自检 harness」—— 一个 `scripts/py.mjs` 或
 * `scripts/run-guards-chain.mjs` 为了判入口去 import 自检库，层级上说不通：
 *
 *   · 语义上：入口判定是**运行期基础设施**，不是「自检」；
 *   · 维护上：harness 的接口是给 selftest 用的，改它不该波及生产脚本；
 *   · 依赖上：harness 会拉 `node:child_process` 等一整套夹具工具，入口判定只需要
 *     `node:fs` / `node:path` / `node:url`。
 *
 * 所以实现搬到这里，`guard-selftest.mjs` **re-export** 同样三个函数（既有
 * `import { isMainEntry } from "./lib/guard-selftest.mjs"` 的守卫一行都不用改），
 * 新脚本一律从这里拿。
 *
 * ## 背景：Node 26 + macOS 的 realpath 差异（最贵的假绿形态）
 *
 * ESM loader 把 `import.meta.url` 解析成 **realpath**（macOS 的 `TMPDIR` 是
 * `/var/folders/…`，而 `/var` → `/private/var`），而 `process.argv[1]` 保留
 * 调用方传入的**字面路径**。于是
 *
 *     fileURLToPath(import.meta.url) === path.resolve(process.argv[1])
 *
 * 这类**入口判定**在「脚本位于 tmpdir / 被软链调用」时**恒为假** ⇒ `main()`
 * 静默不执行 ⇒ 子进程 **exit 0 且输出全空**（闸没关，也没人喊）。该差异在
 * Node 26 + macOS 上稳定复现；Linux 的 `/tmp` 不是符号链接，故 CI 从未暴露。
 *
 * 凡是要把两条不同来源的路径**当同一个文件比较**，都应先过这里。
 */

import { realpathSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * 路径归一：把**已存在的最长祖先**做 `realpath`，再把尚不存在的尾部拼回去。
 *
 * 尾部可能不存在（selftest 会拿 `--root <dir>/sub` 这种还没建的路径比较），
 * 所以不能直接 `realpathSync` 整条路径 —— 逐级回溯到存在的那一层再拼回去。
 *
 * @param {string} p 待归一的路径（相对路径按当前 cwd 解析）
 * @returns {string} 绝对路径；归一失败时退回 `resolve(p)`
 */
export function realpathOrSelf(p) {
  const original = resolve(String(p));
  let abs = original;
  const tail = [];
  for (;;) {
    try {
      return resolve(realpathSync(abs), ...tail);
    } catch {
      const parent = dirname(abs);
      if (parent === abs) return original;
      tail.unshift(basename(abs));
      abs = parent;
    }
  }
}

/** 两条路径是否指向同一个文件/目录（两侧都做 `realpathOrSelf` 归一）。 */
export function samePath(a, b) {
  return realpathOrSelf(a) === realpathOrSelf(b);
}

/**
 * 入口判定：本进程是否**直接运行**了这个模块（而不是 `import` 它）。
 *
 * 用法（保持 `process.argv[1]` 与 `import.meta.url` 同现，`check-script-main-guard`
 * 的 GUARD_PATTERNS 认这个形态）：
 *
 *     if (process.argv[1] && isMainEntry(import.meta.url)) main();
 *
 * **不要**退回 `fileURLToPath(import.meta.url) === resolve(process.argv[1])`：
 * 前者是 ESM loader 的 realpath，后者是调用方给的字面路径，在 macOS 的
 * `TMPDIR`（`/var` → `/private/var`）下永不相等 ⇒ 入口静默不执行 ⇒ 子进程
 * exit 0 且输出全空。`check-script-main-guard` 的新判据 ④ 现在会把这种裸比较
 * 直接判红（除基线登记 / 行内 `ALLOW:` 外）。
 *
 * @param {string} moduleUrl `import.meta.url`
 * @param {string[]} [argv] 缺省 `process.argv`
 */
export function isMainEntry(moduleUrl, argv = process.argv) {
  const entry = argv[1];
  if (!entry) return false;
  try {
    return samePath(fileURLToPath(moduleUrl), entry);
  } catch {
    return false;
  }
}

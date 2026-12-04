/**
 * 示例任务配置夹具的**命名契约**（单一事实源）。
 *
 * 历史形态是「一个示例目录只能有一份 `task.example.json`」——`check:task-examples`
 * 与 `check:examples-code` 都按这个字面量去找文件。`examples/desktop-automation/`
 * 一个目录里有 6 个可独立执行的任务脚本（浏览器 / 桌面 GUI / 文件系统 / 系统集成，
 * 各含 py，前两组还有 node 版），于是这 6 个脚本**一份 payload 都进不了校验面**：
 * 不是忘了写，而是命名契约表达不了「同目录多入口」。
 *
 * 现约定：同一目录可放多份
 *   - `task.example.json`                 —— 目录只有一个入口时的历史形态；
 *   - `task.<slug>.example.json`          —— 多入口时按入口命名（slug = 小写字母/数字/连字符）。
 * 两个检查器都从这里取文件列表，避免各自维护一份正则后漂移。
 *
 * 只做「列文件」，不读内容、不判 DTO——判据留在各自的检查器里。
 */
import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

/**
 * `task.example.json` 或 `task.<slug>.example.json`。
 * slug 限定为小写字母/数字/连字符：避免 `task.foo.bar.example.json` 这类歧义形态。
 */
export const TASK_EXAMPLE_RE = /^task(?:\.[a-z0-9][a-z0-9-]*)?\.example\.json$/;

/** 该文件名是否是受支持的示例配置夹具。 */
export function isTaskExampleFile(name) {
  return TASK_EXAMPLE_RE.test(String(name));
}

/**
 * 列出一个示例目录下的全部配置夹具（绝对路径，按文件名排序）。
 * 目录不存在时返回空数组（调用方自己决定「空」是不是结构红）。
 *
 * @param {string} dir 示例目录（`examples/<name>`）
 * @returns {string[]}
 */
export function listTaskExampleFiles(dir) {
  // `existsSync` 对普通文件也为真；先判目录，避免 examples/README.md 这类
  // 同级文件被当成示例目录传给 readdirSync（ENOTDIR）。
  if (!existsSync(dir) || !statSync(dir).isDirectory()) return [];
  return readdirSync(dir)
    .filter(isTaskExampleFile)
    .sort()
    .map((name) => join(dir, name));
}

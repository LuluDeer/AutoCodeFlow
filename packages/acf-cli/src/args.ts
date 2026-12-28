/**
 * 共享参数解析工具 —— 命令层「本地用法错误」的唯一数值入口。
 *
 * 背景（R-AUDIT-CLI 报告项）：`--page` / `--page-size` 在 9 个命令里把原始
 * 字符串直传服务端，`--page abc` / `--page-size 0` 要等一次往返才由服务端
 * 400（退出码 1）拒绝；而同类数值旗标（`--limit` / `--expires` /
 * `--max-concurrent` / `--percentage`）上一轮已收敛为**解析层拒绝**
 * （commander `InvalidArgumentError` → 退出码 2，`--json` 下结构化）。
 * 本文件把那条纪律抽成单一实现，消灭 tasks.ts / artifact.ts 两份逐字重复
 * 的 `intOption` 以及 apikeys/apps/mutex 各自的截断式内联解析。
 *
 * ## 为什么是 `InvalidArgumentError` 而不是 `UsageError`
 *
 * 选项解析发生在 commander 的 parse 阶段，早于 action；这里抛 commander 的
 * `InvalidArgumentError` 会被它包装为 `CommanderError`，再经 index.ts 的
 * `parseErrorExitCode` 统一映射为 **exit 2**；`--json` 调用则在 main-guard
 * 里走 `emitUsageError`，产出与本地 `UsageError` 相同的单行 JSON
 * （ok/scope/message/exitCode/errorCode=CLI_USAGE_ERROR）。若在解析器里直接
 * 抛 `UsageError`（普通 Error），会逃过 commander 的分类、落到 generic
 * 兜底（exit 1）——反而不是用法错误。命令 action 内部的派生校验仍用
 * `UsageError`（见 ui.ts），两条路径的对外退出码与 JSON schema 一致。
 *
 * ## 判据
 *
 * 只接受**纯十进制整数**：`/^\d+$/`（无正负号、无小数点、无科学计数法、
 * 无单位后缀、无前后垃圾；前后空白允许，`String.prototype.trim` 后判）。
 * 再用 `Number.isSafeInteger` 拒绝超过 2^53-1 的值（`Number.isInteger(1e21)`
 * 仍为 true，会静默发出一个服务端无法精确解析的数字）。负数与 0 由 `min`
 * 决定（`--page` / `--page-size` 传 min=1）。
 */
import { InvalidArgumentError } from 'commander';
import { UsageError } from './ui.js';

/**
 * 严格整数选项解析器（commander option-parser 工厂）。
 *
 * @param flag 旗标名（仅用于错误文案，如 `--page-size`）
 * @param min  允许的最小值（含）
 * @param max  允许的最大值（含）；省略 = 不设本地上限，交给服务端裁决
 * @returns commander 的选项解析函数；非法值抛 `InvalidArgumentError`（exit 2）
 *
 * 注意：commander 的**默认值不会经过解析器**。需要数字类型的默认值时，
 * 调用方必须把 `.option(..., parser, 1)` 的第三参写成数字字面量，否则默认
 * 路径会保留字符串（成功路径请求形状会随「是否显式给旗标」漂移）。
 */
export function intOption(
  flag: string,
  min: number,
  max?: number,
): (value: string) => number {
  return (value: string): number => {
    const raw = String(value).trim();
    const n = /^\d+$/.test(raw) ? Number(raw) : Number.NaN;
    if (!Number.isSafeInteger(n) || n < min || (max !== undefined && n > max)) {
      const range = max === undefined ? `>= ${min}` : `between ${min} and ${max}`;
      throw new InvalidArgumentError(
        `${flag} must be an integer ${range} (got "${value}")`,
      );
    }
    return n;
  };
}

/**
 * `--page` / `--page-size` 的解析器：**正整数，不设本地上限**。
 *
 * 为什么不封顶：分页上限因端点而异（列表 100 / 部署 50 / releases 200），
 * CLI 猜一个数只会在服务端更宽时误拒、更窄时仍要往返；「越界」是服务端
 * DTO 的权威判据，CLI 只负责把「根本不是正整数」的输入挡在请求之前。
 */
export function pageOption(flag: string): (value: string) => number {
  return intOption(flag, 1);
}

/**
 * URL 路径段参数编码与空白/穿越校验 —— 全 CLI 拼装服务端路由路径段的单一入口（BUG-PLAT-05）。
 *
 * 1) 去除首尾空白；空白值直接以 `UsageError`（退出码 2）拒绝，请求不发出；
 * 2) 拒绝裸 `.` / `..` 路径段（RFC 3986 非保留字符不会被 `encodeURIComponent` 转义，
 *    拼进 `/resource/../other` 仍会触发路由穿越）；
 * 3) 对其余合法字符做 `encodeURIComponent(trimmed)`，将 `/`、`?`、`#`、`%`、空白等
 *    锁定在单个路径段内，杜绝路径穿越与 query/fragment 注入。
 */
export function encodePathParam(raw: string, label = 'Path parameter'): string {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) {
    throw new UsageError(`${label} cannot be blank`);
  }
  if (trimmed === '.' || trimmed === '..') {
    throw new UsageError(`${label} cannot be "." or ".."`);
  }
  return encodeURIComponent(trimmed);
}

/**
 * 审计判定项的三张共享常量表（键集 / 中文名 / 本次启用的子集）——
 * 从 `scripts/console-audit.mjs` 外提，供主脚本与 `console-audit-report.mjs` 共用。
 *
 * 为什么单独成文件：判定项的**键集与中文名**是两个文件的共同事实源（采集侧按
 * `ALL_CHECKS` 建骨架，报告侧按 `CHECK_LABEL` 出表头与行），写在任一侧都会让
 * 另一侧 import 一个「顺带跑 CLI 解析」的模块。三张表放这里，双方都只读常量。
 *
 * `CHECKS` 依赖 `--only` 参数，因此由主脚本解析后**传入**构造，本文件不再读 argv
 * （避免同一参数在两处被解析出不同结果）。
 */

/** 判定项全集（structure 只计数、不在此列——它不计失败）。 */
export const ALL_CHECKS = ['hScroll', 'overlaps', 'tiny', 'clipped', 'errors', 'h1', 'contrast'];

/** 判定项 → 中文名（报告表头与「最差项」文案共用）。 */
export const CHECK_LABEL = {
  hScroll: '横向溢出',
  overlaps: '交互元素重叠',
  tiny: '过小字号(<11px)',
  clipped: '裁切文本',
  errors: '运行错误',
  h1: 'h1 规范',
  contrast: '对比度(辅助)',
};

/**
 * 本次启用的判定项子集。
 *
 * @param {string} onlyRaw `--only` 的原始值（逗号分隔；空 = 全集）
 * @param {(msg: string) => void} warn 未知项回调（主脚本传 console.error，保持原有提示文案）
 * @returns {string[]}
 */
export function resolveChecks(onlyRaw, warn) {
  const raw = onlyRaw || '';
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .filter((c) => {
      if (ALL_CHECKS.includes(c)) return true;
      warn(`[console-audit] 忽略未知判定项 --only: ${c}`);
      return false;
    });
}

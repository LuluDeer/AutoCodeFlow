/**
 * UX-OPT-5: 执行日志单遍行索引器（ERROR / WARN / 搜索命中行号索引）。
 *
 * 设计要点：
 * - 单遍按 `\n` 切扫日志原文，零额外大数组分配，一次遍历同步产出
 *   `totalLines`、`errorLines`、`warnLines` 与 `searchMatchLines`；
 * - 级别推断 100% 复用 `utils/logLevel.ts` 的 `levelOfLine`（与后端
 *   `log-level.util.ts` 及前端行高亮 `.log-line-error` / `.log-line-warn`
 *   口径完全一致，WARNING 归一化为 WARN）；
 * - 搜索匹配按大小写不敏感子串判定，与 `utils/log-search.ts` 的
 *   `splitLineByKeyword`（`gi`）保持同一命中口径。
 */
import { levelOfLine } from './logLevel';

/** 执行日志定位跳转目标（seq 递增确保重复跳转同一行也能重新触发滚动与闪烁） */
export interface LogJumpTarget {
  /** 0-based 目标行号 */
  lineIndex: number;
  /** 每次用户触发跳转时严格递增的序号 */
  seq: number;
}

/** 单遍扫描产出的行号索引（行号均为 0-based 升序数组） */
export interface LogLineIndex {
  /** 总行数（空文本为 0；非空时恒等于 `logs.split('\n').length`） */
  totalLines: number;
  /** ERROR 级别行号列表 */
  errorLines: number[];
  /** WARN / WARNING 级别行号列表 */
  warnLines: number[];
  /** 命中搜索关键词的行号列表（keyword 为空或全空白时为空数组） */
  searchMatchLines: number[];
}

/** 跳转目标行的令牌闪烁高亮持续时长（ms） */
export const LOG_FOCUS_FLASH_MS = 900;

/**
 * 单遍扫描日志原文，计算总行数、错误行、告警行与关键词命中行。
 */
export function buildLogLineIndex(logs: string, keyword = ''): LogLineIndex {
  if (!logs) {
    return {
      totalLines: 0,
      errorLines: [],
      warnLines: [],
      searchMatchLines: [],
    };
  }

  const errorLines: number[] = [];
  const warnLines: number[] = [];
  const searchMatchLines: number[] = [];
  const needle = keyword.trim().toLowerCase();
  const hasNeedle = needle.length > 0;

  let lineIndex = 0;
  let start = 0;
  const len = logs.length;

  for (;;) {
    const nl = logs.indexOf('\n', start);
    const end = nl === -1 ? len : nl;
    const line = logs.slice(start, end);

    const level = levelOfLine(line);
    if (level === 'ERROR') {
      errorLines.push(lineIndex);
    } else if (level === 'WARN') {
      warnLines.push(lineIndex);
    }

    if (hasNeedle && line.toLowerCase().includes(needle)) {
      searchMatchLines.push(lineIndex);
    }

    lineIndex += 1;
    if (nl === -1) break;
    start = nl + 1;
  }

  return {
    totalLines: lineIndex,
    errorLines,
    warnLines,
    searchMatchLines,
  };
}

/**
 * 循环步进游标（供 ERROR / WARN / 搜索命中跳行共用）。
 *
 * - `total <= 0` → `-1`（无目标）；
 * - `currentIndex` 尚未就位（`< 0` 或越界）：前进落首项 `0`，后退落末项 `total - 1`；
 * - 其余情况按 `direction` 模 `total` 循环。
 */
export function stepCyclicIndex(
  total: number,
  currentIndex: number,
  direction: 1 | -1,
): number {
  if (total <= 0) return -1;
  if (currentIndex < 0 || currentIndex >= total) {
    return direction === 1 ? 0 : total - 1;
  }
  return (currentIndex + direction + total) % total;
}

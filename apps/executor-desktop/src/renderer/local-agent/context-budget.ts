/**
 * 文件上下文预算（纯函数，零 React / 零 IPC / 零模块状态）。
 *
 * 为什么独立成文件：view-model 持有会话态且已逼近体量上限，而这里的判据
 * （码点安全截断 / 二进制识别 / 预算分配 / 原始候选集增删）都是无副作用的，
 * 单测与探针可以直接驱动，不必构造订阅者或假桥。
 *
 * 三条不变量：
 *  ① 预算只作用于 applyBudget 的**返回值**，绝不写回候选集；移除文件后
 *     从原始候选集重跑，此前被 omitted 的文件按原优先级恢复注入（DL-17）。
 *  ② 所有「字符」口径统一按 Unicode 码点，emoji 代理对不被切断（DL-19）。
 *  ③ 二进制正文绝不进入 prompt；桥保留原文供预览，注入侧显式标 binary（DL-20）。
 */

export const CTX_FILE_MAX_CHARS = 8 * 1024;
export const CTX_TOTAL_MAX_CHARS = 32 * 1024;

/** 省略原因机读标签：UI chip 与注入文案共用，避免各处硬编码中文。 */
export type OmittedReason = 'binary' | 'budget' | 'failed';

export interface InjectedFile {
  path: string;
  content: string;
  /** 主进程 stat 的原始字节数（不是字符数）。 */
  size: number;
  /** 已注入正文的码点数，与文案「已注入 N 字符」同口径。 */
  chars: number;
  truncated: boolean;
  omitted?: boolean;
  omittedReason?: OmittedReason;
  /** 二进制文件：正文留在桥里供预览，但绝不进 prompt。 */
  binary?: boolean;
  failed?: boolean;
  error?: string;
}

/** 码点计数：UTF-16 码元会把 emoji 算成 2，导致预算文案数字与实测不符。 */
export function codePointLength(value: string): number {
  return Array.from(value).length;
}

/**
 * 码点安全前缀切片：绝不把代理对切一半。
 * maxChars 非有限值按「不截断」处理；负数按 0 处理。
 */
export function clipCodePoints(
  value: string,
  maxChars: number,
): { content: string; truncated: boolean; chars: number } {
  const points = Array.from(value);
  const limit = Number.isFinite(maxChars) ? Math.max(0, Math.floor(maxChars)) : points.length;
  if (points.length <= limit) return { content: value, truncated: false, chars: points.length };
  return { content: points.slice(0, limit).join(''), truncated: true, chars: limit };
}

/** 单文件 8KB 上限；超限保留码点前缀并显式标 truncated，不静默丢尾。 */
export function truncateInjectedContent(
  content: unknown,
  maxChars = CTX_FILE_MAX_CHARS,
): { content: string; truncated: boolean; chars: number } {
  return clipCodePoints(typeof content === 'string' ? content : '', maxChars);
}

/**
 * 二进制判定：NUL 直接判；U+FFFD 或除 \t\n\r 外的控制字符占比 ≥10% 也判。
 * 与预览侧 `looksBinaryText` 同口径，保证「预览说二进制」与「不注入」一致。
 */
export function looksBinaryInjectedContent(value: string): boolean {
  if (!value) return false;
  if (value.includes('\u0000')) return true;
  let total = 0;
  let suspicious = 0;
  for (const ch of value) {
    total += 1;
    const code = ch.codePointAt(0) ?? 0;
    if (
      code === 0xfffd ||
      code === 0x7f ||
      (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d)
    ) {
      suspicious += 1;
    }
  }
  return total > 0 && suspicious / total >= 0.1;
}

/**
 * 总量 32KB 上限：按候选加入顺序分配预算；二进制/失败文件显式标 omittedReason，
 * 超出的普通文件标 budget。输入是**原始候选集**，函数不修改任何入参对象。
 */
export function applyBudget(
  files: readonly InjectedFile[],
  totalMax = CTX_TOTAL_MAX_CHARS,
): InjectedFile[] {
  let used = 0;
  return files.map((file) => {
    if (file.failed) {
      return {
        ...file, content: '', chars: 0, truncated: false,
        omitted: true, omittedReason: 'failed' as const,
      };
    }
    if (file.binary || looksBinaryInjectedContent(file.content)) {
      // 正文可能被桥带入 renderer（预览需要），但绝不进 prompt。
      return {
        ...file, content: '', chars: 0, truncated: false, binary: true,
        omitted: true, omittedReason: 'binary' as const,
      };
    }
    const room = Math.max(0, totalMax - used);
    const clipped = clipCodePoints(file.content, room);
    used += clipped.chars;
    const omitted = clipped.chars === 0;
    return {
      ...file,
      content: clipped.content,
      chars: clipped.chars,
      truncated: Boolean(file.truncated) || clipped.truncated,
      omitted,
      omittedReason: omitted ? ('budget' as const) : undefined,
    };
  });
}

/**
 * 原始候选集增删：同路径替换但**保留原位置**（去重/保序不回归）；
 * 这里只存未过预算的原文，预算裁剪结果不写回，移除后才有预算可释放。
 */
export function upsertCandidate(
  candidates: readonly InjectedFile[],
  file: InjectedFile,
): InjectedFile[] {
  const index = candidates.findIndex((item) => item.path === file.path);
  if (index < 0) return [...candidates, file];
  const next = [...candidates];
  next[index] = file;
  return next;
}

export function removeCandidate(
  candidates: readonly InjectedFile[],
  path: string,
): InjectedFile[] {
  return candidates.filter((item) => item.path !== path);
}

/** 从原始候选集重跑完整预算，返回可直接发布的 files/totalChars。 */
export function rebalanceCandidates(
  candidates: readonly InjectedFile[],
): { files: InjectedFile[]; totalChars: number } {
  const files = applyBudget(candidates);
  return { files, totalChars: files.reduce((sum, file) => sum + file.chars, 0) };
}

/**
 * 界面字号偏好的唯一读写/应用契约。
 *
 * 设置页与启动入口共用本模块：localStorage 键 `acf-ui-font-size` 是唯一真相源，
 * 值域 12–18 整数（默认 14）。启动时由 main.tsx 在 React 挂载前同步调用
 * applyStoredUiFontSize()，避免重启后先按 14px 渲染再跳到已保存字号。
 */

export const UI_FONT_SIZE_STORAGE_KEY = 'acf-ui-font-size';
export const UI_FONT_SIZE_CSS_VAR = '--ui-font-size';
export const UI_FONT_SIZE_DEFAULT = 14;
export const UI_FONT_SIZE_MIN = 12;
export const UI_FONT_SIZE_MAX = 18;

/** 只依赖实际用到的两个方法，便于裸 Node selftest 注入内存替身。 */
export interface UiFontSizeStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** 只要求根元素提供 setProperty，便于裸 Node selftest 注入替身。 */
export interface UiFontSizeRoot {
  style: {
    setProperty(property: string, value: string): void;
  };
}

/** 数值归一：越界夹到 12–18，四舍五入；非有限值回落默认 14。 */
export function clampUiFontSize(px: number): number {
  if (!Number.isFinite(px)) return UI_FONT_SIZE_DEFAULT;
  return Math.min(UI_FONT_SIZE_MAX, Math.max(UI_FONT_SIZE_MIN, Math.round(px)));
}

/** localStorage 原始值归一：空值/非数值回落默认 14；数值越界夹取。 */
export function normalizeUiFontSize(raw: unknown): number {
  if (typeof raw === 'number') return clampUiFontSize(raw);
  if (typeof raw === 'string' && raw.trim() !== '') {
    const parsed = Number(raw);
    if (Number.isFinite(parsed)) return clampUiFontSize(parsed);
  }
  return UI_FONT_SIZE_DEFAULT;
}

function ambientStorage(): UiFontSizeStorage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

function ambientRoot(): UiFontSizeRoot | null {
  try {
    return typeof document !== 'undefined' ? document.documentElement : null;
  } catch {
    return null;
  }
}

/** storage 省略 = 当前 window.localStorage；显式 null = 视为不可用。 */
function resolveStorage(storage: UiFontSizeStorage | null | undefined): UiFontSizeStorage | null {
  return storage === undefined ? ambientStorage() : storage;
}

function resolveRoot(root: UiFontSizeRoot | null | undefined): UiFontSizeRoot | null {
  return root === undefined ? ambientRoot() : root;
}

/** 读取并归一已存字号；缺失/坏值/存储不可用一律回落 14。 */
export function readStoredUiFontSize(storage?: UiFontSizeStorage | null): number {
  const target = resolveStorage(storage);
  if (!target) return UI_FONT_SIZE_DEFAULT;
  try {
    return normalizeUiFontSize(target.getItem(UI_FONT_SIZE_STORAGE_KEY));
  } catch {
    return UI_FONT_SIZE_DEFAULT;
  }
}

/** 夹取并写回已存字号（写入失败不抛错）；返回实际生效的整数。 */
export function writeStoredUiFontSize(px: number, storage?: UiFontSizeStorage | null): number {
  const clamped = clampUiFontSize(px);
  const target = resolveStorage(storage);
  if (target) {
    try {
      target.setItem(UI_FONT_SIZE_STORAGE_KEY, String(clamped));
    } catch {
      /* 存储不可用/配额满：不影响本次会话内的字号 */
    }
  }
  return clamped;
}

/** 把字号写到 <html style="--ui-font-size: Npx"> 并同步 localStorage。 */
export function applyUiFontSizeDom(
  px: number,
  root?: UiFontSizeRoot | null,
  storage?: UiFontSizeStorage | null,
): number {
  const clamped = clampUiFontSize(px);
  const target = resolveRoot(root);
  if (target) {
    try {
      target.style.setProperty(UI_FONT_SIZE_CSS_VAR, `${clamped}px`);
    } catch {
      /* 根元素不可写：仍继续持久化，避免设置页状态丢失 */
    }
  }
  writeStoredUiFontSize(clamped, storage);
  return clamped;
}

/** 启动入口：读取已保存偏好并立即应用到根元素（首帧前同步调用）。 */
export function applyStoredUiFontSize(
  root?: UiFontSizeRoot | null,
  storage?: UiFontSizeStorage | null,
): number {
  return applyUiFontSizeDom(readStoredUiFontSize(storage), root, storage);
}

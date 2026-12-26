/**
 * 产物库（执行产物索引）展示视图持久化：表格 / 画廊卡片双视图。
 *
 * - 默认回退 `'table'`（保持既有列表页与测试基线）；
 * - 独立命名空间 key `autoflow-artifacts-display-mode`；
 * - 隐私模式 / SSR / localStorage 损坏时静默降级，不阻断视图切换。
 */
export type ArtifactsDisplayMode = 'table' | 'gallery';

export const ARTIFACTS_DISPLAY_MODE_STORAGE_KEY = 'autoflow-artifacts-display-mode';

function resolveDefaultStorage(): Storage | undefined {
  try {
    return typeof window !== 'undefined' ? window.localStorage : undefined;
  } catch {
    return undefined;
  }
}

export function readArtifactsDisplayMode(
  storage: Storage | null | undefined = resolveDefaultStorage(),
): ArtifactsDisplayMode {
  try {
    const raw = storage?.getItem(ARTIFACTS_DISPLAY_MODE_STORAGE_KEY);
    return raw === 'gallery' ? 'gallery' : 'table';
  } catch {
    return 'table';
  }
}

export function writeArtifactsDisplayMode(
  mode: ArtifactsDisplayMode,
  storage: Storage | null | undefined = resolveDefaultStorage(),
): void {
  try {
    storage?.setItem(ARTIFACTS_DISPLAY_MODE_STORAGE_KEY, mode);
  } catch {
    /* 静默：持久化失败不影响当前会话内的视图切换 */
  }
}

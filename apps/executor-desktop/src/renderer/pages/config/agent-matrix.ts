/**
 * Agent 权限生效矩阵解析 + 表单错误输入框属性辅助（纯函数，无 Electron 依赖）。
 *
 * 预设默认与实现约束与主进程 `main/agent/permission-profile.ts` 保持一致：
 * - 已实现预设：minimal / standard（其余未实现预设回落 minimal）；
 * - 细粒度覆盖留空或命中未实现档位时，回落该预设的对应轴默认值。
 */

export type AgentMatrixAxis = 'codeExecution' | 'hostAccess' | 'taskExecution';

/**
 * 本机 GUI 自动化的**平台口径**（C15 诚实边界）：判据与主进程
 * `main/agent/gui-capability.ts` 相同（win32 / linux 支持，darwin 与其它平台不支持），
 * 但这里**不 import 主进程模块**：本文件被 `agent-matrix.selftest.mjs` 用 node
 * 直接执行，跨目录的相对 import 在 node 的 ESM 解析下没有 `.ts` 扩展名可解析。
 * 因此这是一份极小的同判据副本，由 `agent-matrix.selftest.mjs` **逐平台对拍主进程
 * 真值**——改一边漏另一边会红，不靠"记得同步"。
 */
export type HostPlatformHint = 'win32' | 'linux' | 'darwin' | 'other';

const PRESET_DEFAULTS: Record<'minimal' | 'standard', Record<AgentMatrixAxis, string>> = {
  minimal: { codeExecution: 'off', hostAccess: 'none', taskExecution: 'deploy-only' },
  standard: { codeExecution: 'sandbox', hostAccess: 'none', taskExecution: 'deploy-only' },
};

const IMPLEMENTED_VALUES: Record<AgentMatrixAxis, readonly string[]> = {
  codeExecution: ['off', 'sandbox'],
  hostAccess: ['none', 'app-scoped'],
  taskExecution: ['deploy-only', 'isolated-runner'],
};

/** 平台串归一：接受 `process.platform`（darwin/win32/linux）与 UA 平台串（MacIntel/Win32/Linux x86_64）。 */
export function normalizeHostPlatform(hint: unknown): HostPlatformHint {
  const raw = typeof hint === 'string' ? hint.trim().toLowerCase() : '';
  if (raw === '') return 'other';
  // 先判 Apple：macOS 的 UA 里同时含 "Macintosh" 与（Intel 机型的）平台串 "MacIntel"，
  // 但也可能在某些 UA 里同时出现 "Linux"（Android）——按最具体的线索优先。
  if (/darwin|mac|iphone|ipad|ipod/.test(raw)) return 'darwin';
  if (/^win/.test(raw)) return 'win32';
  if (/linux/.test(raw)) return 'linux';
  return 'other';
}

/** 本版本是否在该平台提供 GUI 驱动（darwin 与未知平台 ⇒ false）。 */
export function guiSupportedOnHostPlatform(hint: unknown): boolean {
  const platform = normalizeHostPlatform(hint);
  return platform === 'win32' || platform === 'linux';
}

/** renderer 可用的只读平台线索（Electron 下 UA 平台串：MacIntel / Win32 / Linux x86_64）。 */
export function currentHostPlatformHint(): HostPlatformHint {
  if (typeof navigator === 'undefined') return 'other';
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
  const clues = [nav.platform, nav.userAgentData?.platform, nav.userAgent]
    .filter((value): value is string => typeof value === 'string' && value !== '');
  return normalizeHostPlatform(clues.join(' '));
}

/** 归一化预设名：与主进程 resolveLocalPermissions 同口径（未实现或非法一律回落 minimal）。 */
export function resolveEffectivePreset(presetRaw: unknown): 'minimal' | 'standard' {
  const normalized = typeof presetRaw === 'string' ? presetRaw.trim().toLowerCase() : '';
  return normalized === 'standard' ? 'standard' : 'minimal';
}

/** 解析单个细粒度轴的实际生效值，并标记是否继承自预设。 */
export function resolveAgentAxis(
  presetRaw: unknown,
  overrideRaw: unknown,
  axis: AgentMatrixAxis,
): { value: string; inherited: boolean } {
  const preset = resolveEffectivePreset(presetRaw);
  const fallback = PRESET_DEFAULTS[preset][axis];
  const raw = typeof overrideRaw === 'string' ? overrideRaw.trim().toLowerCase() : '';
  if (raw === '') return { value: fallback, inherited: true };
  if (IMPLEMENTED_VALUES[axis].includes(raw)) return { value: raw, inherited: false };
  return { value: fallback, inherited: false };
}

/** 根据字段错误映射返回输入框错误态类名与 ARIA 属性。 */
export function fieldErrorProps(
  errors: Record<string, string>,
  key: string,
  baseClass = 'input',
): {
  className: string;
  'aria-invalid'?: true;
  'aria-describedby'?: string;
} {
  if (!errors[key]) return { className: baseClass };
  return {
    className: `${baseClass} error`,
    'aria-invalid': true,
    'aria-describedby': `cfgx-err-${key}`,
  };
}

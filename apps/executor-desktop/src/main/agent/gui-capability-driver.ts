/**
 * GUI 驱动工厂 + **不支持的平台**的显式占位驱动（C15）。
 *
 * 平台判据本身在 `gui-capability.ts`（纯函数、零依赖，renderer 也能用）；
 * 这里只负责把判据翻成具体驱动实例，所以它 import 了 native 驱动模块，
 * **只能被主进程使用**（renderer 绝不可 import 本文件）。
 *
 * 为什么不是"不传驱动"：`runtime.ts` 的 `deps.guiDriver ?? new WindowsGuiDriver()`
 * 是既有兜底，若 macOS 上不传驱动，兜底会构造一个 Windows 驱动出来——虽然
 * `guiAvailable=false` 时它永远不会被 probe/调用，但"在不支持的平台上构造了一个
 * 用不了的驱动"正是本切片要消灭的不诚实形态。改为显式传入 `UnsupportedGuiDriver`：
 * 它的 `probe()` 恒 false、`run()` 直接回原因字符串，**一次系统调用都不发生**。
 */
import { guiDriverKind, guiUnavailableReason, type GuiLocale } from './gui-capability';
import type { GuiDriver, GuiDriverInput } from './gui';
import { WindowsGuiDriver } from './gui-windows';
import { X11GuiDriver } from './gui-x11';

/** 平台不支持时的占位驱动：不 probe、不执行、只如实回原因。 */
export class UnsupportedGuiDriver implements GuiDriver {
  /** 平台不支持的完整原因（zh/en），能力回报与 UI 说明共用同一句。 */
  readonly reason: string;

  constructor(platform: unknown, locale: GuiLocale = 'zh') {
    this.reason = guiUnavailableReason(platform, locale)
      ?? '本平台没有 GUI 驱动（判据异常：支持平台不应走到占位驱动）';
  }

  async probe(): Promise<boolean> {
    // 关键：不支持不是"探测失败"，是**本来就没有后端**——不 spawn、不读 DISPLAY。
    return false;
  }

  async run(_input: GuiDriverInput): Promise<{ ok: boolean; error?: string; detail?: string }> {
    return { ok: false, error: this.reason };
  }
}

/**
 * 唯一驱动入口：`win32` → Windows 后端，`linux` → X11 后端，其它平台 → 占位驱动。
 *
 * 调用方（`agent-host`）必须先看 `guiSupportedOnPlatform` 再 probe：占位驱动的
 * probe 恒 false，所以不支持的平台上**一行 native 代码都不会执行**。
 */
export function createGuiDriver(platform: unknown, locale: GuiLocale = 'zh'): GuiDriver {
  const kind = guiDriverKind(platform);
  if (kind === 'windows') return new WindowsGuiDriver();
  if (kind === 'x11') return new X11GuiDriver();
  return new UnsupportedGuiDriver(platform, locale);
}

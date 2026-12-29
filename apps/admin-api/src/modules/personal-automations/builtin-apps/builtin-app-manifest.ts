/**
 * Wave 60（R16 净室借鉴）：宿主可信内置 App 的声明式清单。
 *
 * 设计要点（只借结构、独立重写）：
 *  - `origin` 恒为 `builtin`：清单里的 App 随宿主版本发布，不能从市场装 / 卸；
 *  - `id` 不可变：绑定、审计、幂等回执都以它作为稳定主键语义，改名不等于换 App；
 *  - `version` 随宿主发布期递增，`capabilities` 是它对宿主公开的**唯一能力面**
 *    （逐项能力授权绑定在员工会话上，见 `builtin-app-binding.service.ts`）；
 *  - 版本升级后从清单消失的旧内置 App 转为 `released`（可卸载态）——不静默
 *    删除用户的绑定历史，由 `reconcileBuiltinAppInstall` 统一给出状态。
 *
 * 边界：本文件只放**纯数据与纯函数**（无 IO、无 Nest 依赖），便于单测与跨包复用。
 */

/** 内置 App 的来源标记：只允许宿主随版本发布，不接受外部市场覆盖。 */
export const BUILTIN_APP_ORIGIN = "builtin" as const;
export type BuiltinAppOrigin = typeof BUILTIN_APP_ORIGIN;

/** 宿主内置 App 清单的发布版本号（与包版本一起递增）。 */
export const BUILTIN_APP_MANIFEST_VERSION = "2026.12.0";

/** 单个能力面声明（逐项授权时以此为最小粒度的稳定 id）。 */
export interface BuiltinAppCapabilityDefinition {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  /** 能力必须显式绑定到某条员工会话后才能使用。 */
  readonly requiresSessionBinding: true;
}

/** 单个内置 App 的声明条目。 */
export interface BuiltinAppDefinition {
  readonly id: string;
  readonly name: string;
  readonly origin: BuiltinAppOrigin;
  readonly version: string;
  /** 内置 App 永远不可卸载（版本升级后从清单移除才转为 released）。 */
  readonly uninstallable: false;
  /** 对宿主公开的能力面（也是唯一可被逐项授权的能力集合）。 */
  readonly capabilities: readonly BuiltinAppCapabilityDefinition[];
}

/** 「员工会话定时」内置工具：能力面即上波 PersonalAutomationEmployeeSessionService 的写/读/删。 */
const EMPLOYEE_SESSION_SCHEDULER: BuiltinAppDefinition = Object.freeze({
  id: "employee-session-scheduler",
  name: "员工会话定时",
  origin: BUILTIN_APP_ORIGIN,
  version: "1.0.0",
  uninstallable: false,
  capabilities: Object.freeze([
    Object.freeze({
      id: "employee_session_schedule.create",
      title: "创建会话定时",
      description: "在绑定的员工会话内创建回流原会话的定时任务",
      requiresSessionBinding: true,
    }),
    Object.freeze({
      id: "employee_session_schedule.list",
      title: "查看会话定时",
      description: "列出绑定员工会话内的定时任务",
      requiresSessionBinding: true,
    }),
    Object.freeze({
      id: "employee_session_schedule.cancel",
      title: "取消会话定时",
      description: "取消绑定员工会话内的定时任务",
      requiresSessionBinding: true,
    }),
  ]),
});

/** 当前宿主发布期的内置 App 清单（顺序即展示顺序）。 */
export const BUILTIN_APP_MANIFEST: readonly BuiltinAppDefinition[] =
  Object.freeze([EMPLOYEE_SESSION_SCHEDULER]);

/** 按稳定 id 查内置 App；未知 id 返回 null（调用方据此给出显式 invalid 回执）。 */
export function getBuiltinAppDefinition(
  appId: string,
): BuiltinAppDefinition | null {
  if (typeof appId !== "string" || appId.length === 0) return null;
  return BUILTIN_APP_MANIFEST.find((app) => app.id === appId) ?? null;
}

/** 能力 id 是否属于该内置 App 的公开能力面。 */
export function isBuiltinAppCapability(
  appId: string,
  capabilityId: string,
): boolean {
  const app = getBuiltinAppDefinition(appId);
  if (!app) return false;
  return app.capabilities.some((capability) => capability.id === capabilityId);
}

/** 只读投影：给 HTTP manifest 端点用的纯值拷贝。 */
export function buildBuiltinAppManifestView(): {
  manifestVersion: string;
  apps: BuiltinAppDefinition[];
} {
  return {
    manifestVersion: BUILTIN_APP_MANIFEST_VERSION,
    apps: BUILTIN_APP_MANIFEST.map((app) => ({
      id: app.id,
      name: app.name,
      origin: app.origin,
      version: app.version,
      uninstallable: app.uninstallable,
      capabilities: app.capabilities.map((capability) => ({
        id: capability.id,
        title: capability.title,
        description: capability.description,
        requiresSessionBinding: capability.requiresSessionBinding,
      })),
    })),
  };
}

/** 安装态协调结果：仍在内置清单 = `builtin`（不可卸载）；已从清单移除 = `released`（可卸载）。 */
export interface BuiltinAppInstallState {
  appId: string;
  state: "builtin" | "released";
  uninstallable: boolean;
  version: string | null;
}

/**
 * 版本升级后的安装态协调（纯函数）：
 *  - 当前清单内的 App 一律 `builtin`（随宿主版本安装 / 升级，不可卸载）；
 *  - 已安装但不在当前清单的旧内置 App 转为 `released`（`uninstallable: true`），
 *    不再随版本存活但保留用户可见的卸载出口；
 *  - 已安装 id 去重；输出顺序 = 清单顺序 + 释放项按字典序。
 */
export function reconcileBuiltinAppInstall(
  installedIds: readonly string[],
  manifest: readonly BuiltinAppDefinition[] = BUILTIN_APP_MANIFEST,
): BuiltinAppInstallState[] {
  const manifestIds = new Set(manifest.map((app) => app.id));
  const states: BuiltinAppInstallState[] = manifest.map((app) => ({
    appId: app.id,
    state: "builtin",
    uninstallable: false,
    version: app.version,
  }));
  const released = Array.from(
    new Set(
      (Array.isArray(installedIds) ? installedIds : []).filter(
        (id): id is string =>
          typeof id === "string" && id.length > 0 && !manifestIds.has(id),
      ),
    ),
  ).sort();
  for (const appId of released) {
    states.push({
      appId,
      state: "released",
      uninstallable: true,
      version: null,
    });
  }
  return states;
}

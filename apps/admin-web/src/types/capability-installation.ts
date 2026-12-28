/**
 * R38 / P0-4：安装（订阅）的**视图模型**。
 *
 * ## 为什么不在 `api/*.ts` 里声明
 *
 * `scripts/check-web-type-drift.mjs` 冻结的正是 `apps/admin-web/src/api/*.ts` 顶格类型声明
 * （新增即红）。本文件的类型目前**没有**可直接消费的生成契约：`components['schemas']`
 * 里还没有 `Install…` 系列 schema（后端 openapi 产物由 lead 在阶段集成统一重生成）。
 * 因此这里如实标注为**手写视图模型**，等生成物落地后应改为合同派生
 * （`components['schemas']['CapabilityInstallationViewDto']`），届时本文件可删。
 *
 * 迁移动作留给集成阶段，不在本切片里假装派生——写一个不存在的 schema 名只会得到
 * 一个编译不过的"看起来合同派生"。
 */

/** 安装作用域（与后端迁移 CHECK / DTO 的 `@IsIn` 同源）。 */
export type CapabilityInstallScopeType = 'user' | 'project' | 'employee';

/** 一行安装（对齐后端 `CapabilityInstallationViewDto`）。 */
export interface CapabilityInstallation {
  id: string;
  capabilityId: string;
  /** 能力稳定标识（key）。 */
  capabilityKey: string;
  capabilityLabel: string;
  capabilityKind: string;
  capabilitySource: { type: string; ref?: string };
  /** 安装当时那一份声明的版本快照。 */
  version: string;
  contentHash: string | null;
  scopeType: CapabilityInstallScopeType;
  scopeId: string;
  installedBy: string;
  installedAt: string;
  enabled: boolean;
  uninstalledAt: string | null;
  /** 注册表当前版本（版本历史未落地前，"最新"即可安装的版本）。 */
  latestVersion: string;
  /** 是否有更新：服务端用 `canAutoUpdate` 判定，前端不重算。 */
  updateAvailable: boolean;
}

/** 安装列表分页信封（与既有列表同形：list/items 双键）。 */
export interface CapabilityInstallationPage {
  list: CapabilityInstallation[];
  items: CapabilityInstallation[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

/**
 * 市场卡片上的**三态**：未装 / 已装 / 有更新。
 *
 * 判定口径刻意只有一条：按 `capabilityKey` 在"我的个人安装"里查。项目/员工作用域的
 * 安装不属于"我这台机器上装了什么"，混进同一列会让用户以为全局都装好了。
 */
export type MarketInstallState = 'notInstalled' | 'installed' | 'updateAvailable';

# 如何新增一个前端页面（admin-web）

> 所属: docs/atlas/08-workflows · 最后核对: 2026-12-04 · 对应代码: apps/admin-web/src/（api/ pages/ router.tsx routes/route-registry.ts i18n/ locales/）

每一步都以仓库内真实文件为参照核对过（参照页：`RegistryPage.tsx` + `TaskTemplatesPage.tsx` 的落地面）。全文路径均相对仓库根目录。**注意**：2026-12 起路由与菜单由 `routes/route-registry.ts` 单一事实源派生，与本文件旧版写法（`withSuspense` + `MainLayout` 硬编码菜单）不同。

## 前置条件

- `cd apps/admin-web && npm install` 完成；`npm run dev`（Vite）可起。
- 已读：[../01-apps/admin-web/README.md](../01-apps/admin-web/README.md)、[../01-apps/admin-web/api-layer.md](../01-apps/admin-web/api-layer.md)、[../01-apps/admin-web/routing-and-auth.md](../01-apps/admin-web/routing-and-auth.md)
- 若新页面消费**新后端端点**：先走完 [add-new-api-module.md](add-new-api-module.md) 第 6 步，保证 `src/types/generated/api-types.ts` 已更新。

## 步骤

### 1. api 层加方法

在 `apps/admin-web/src/api/<domain>.ts` 建领域文件（真实范例：`api/registry.ts`）：

```ts
import { client } from './client';

export interface PypiPackage { /* ... */ }

export const registryApi = {
  listPypiPackages: async (): Promise<string[]> => {
    const resp = await client.get('/registry/pypi/packages') as { packages: string[] };
    return resp.packages ?? [];
  },
};
```

要点（与 `api/client.ts` 一致）：`client` 已在响应拦截器里**拆掉 `{code,message,data}` 信封**，类型直接写业务载荷；错误不要 try/catch 吞掉返回空值——UI-16 纪律是透出给页面 `StateError` 组件（`registry.ts` 里有现成注释先例）。

### 2. 类型生成（消费后端契约）

```bash
cd apps/admin-web
npm run gen:api-types
# = openapi-typescript ../admin-api/openapi.json -o src/types/generated/api-types.ts
```

`src/types/generated/api-types.ts` 是生成物，**勿手改**；与 `openapi.json` 的漂移由 CI `api-types-drift` job 拦截。

### 3. 页面组件

建 `src/pages/<X>Page.tsx`。可参照的真实形态：

- `src/pages/RegistryPage.tsx`（双 Tab + 空态 + StateError 错误态）
- `src/pages/TaskTemplatesPage.tsx`（卡片列表 + 新建 Modal）
- 读侧数据优先用 `src/api/queries.ts` 的 React Query hooks（FEAT-17 收口后的约定），写后失效用 `invalidateTaskData` 等既有 helper。

### 4. 注册路由（`src/router.tsx`，180 行）

页面元素一律经 `gatedPage(units, importer)` 创建——它把**词条单元**与**页面 chunk** 合成同一个 lazy importer（`loadPageWithUnits`），首帧不会闪 raw key：

```tsx
{ path: 'my-page', element: gatedPage(['myPage'], () => import('./pages/MyPage')) },
```

- 第一个参数是 `src/i18n/units.generated.ts` 里的单元名数组（新页面先在 `src/i18n/units.ts` / 生成脚本里登记自己的词条单元）；无词条就传 `[]`。
- ADMIN-only 页面**在路由上加 `RequireAdmin`**（真实先例：`/users`、`/audit`、`/capabilities`、`/activation-stats`、`/sops`、`/agent-sessions`、`/executor-packages`、`/executors/install`、`/notifications`、`/sops/from-video`）：

```tsx
{ path: 'my-admin-page', element: <RequireAdmin>{gatedPage(['myAdminPage'], () => import('./pages/MyAdminPage'))}</RequireAdmin> },
```

### 5. 登记路由描述（`src/routes/route-registry.ts`，侧栏 / 命令面板 / 守卫的唯一事实源）

只加 `router.tsx` 的页面是「可达但不可发现」。新页面必须在 `ROUTES` 里补一条 `RouteDescriptor`：

```ts
{
  path: '/my-page',
  labelKey: 'nav.myPage',
  descriptionKey: 'nav.myPage.desc',
  sidebar: true,        // 是否作为侧栏候选
  palette: true,        // 是否进 ⌘K 命令面板「管理页面」分组
  adminOnly: false,     // 仅管理员：同时影响侧栏过滤、面板过滤、路由守卫
  // shellVisible 省略 = 沿用 sidebar；[] = 面板可达但侧栏不显；数组 = 仅列出的角色可见
  group: 'g-adm-exec',  // 侧栏分组：g-adm-exec / g-adm-sop / g-adm-res / g-adm-sys
}
```

侧栏分组与顺序由 `ADMIN_SHELL_GROUPS` 定义（执行中心 6 / SOP 与模板 2 / 资源 4 / 系统 7），渲染在 `layouts/buildShellMenu.tsx`（118 行）。新分组需同时加 `nav.group.*` 文案。

### 6. i18n 文案（`src/locales/zh.ts` + `en.ts`）

两份**扁平 key** 同步加（单元划分见 `src/i18n/units.generated.ts`，`i18n-keys` 类守卫会拦漏键）（真实先例：`'nav.dashboard'`、`'nav.taskTemplates'`）。默认语言 zh，缺 key 回退 zh（`src/i18n/index.ts`），但两份都要补齐避免英文环境中文串。注意：仓库大量页面仍是页内硬编码中文（渐进迁移策略，见 `i18n/index.ts` 头注），新页面建议直接走 `t()`。

### 7. 测试

vitest + Testing Library，测试放 `src/__tests__/`（真实范例目录已有大量 `*.test.tsx`）：

```bash
cd apps/admin-web
npm test        # vitest run
npx tsc --noEmit
npm run lint
npm run build   # tsc -b && vite build
```

约定：mock `api/<domain>` 模块断言渲染与交互；mutation 失败要有 onError 断言（UI-15 纪律）；读请求失败要断言 StateError 渲染（UI-16 纪律，参见 [../07-testing/frontend-testing.md](../07-testing/frontend-testing.md)）。

## 验收清单

- [ ] `api/<domain>.ts` 方法不改 `api/client.ts`；错误透出不吞
- [ ] `npm run gen:api-types` 已跑，生成物同 commit 提交
- [ ] `router.tsx` 路由可达且用 `gatedPage(units, importer)`；ADMIN-only 页套了 `RequireAdmin`
- [ ] `routes/route-registry.ts` 的 `ROUTES` 补了描述（`adminOnly` / `shellVisible` / 分组与守卫口径一致）
- [ ] `locales/zh.ts` + `en.ts` 双份 key 齐全
- [ ] `npm test` / `tsc --noEmit` / `lint` / `build` 全绿，测试只增不减
- [ ] 错误态用 `StateError`、空态有兜底（UI-16 权威盘点口径）

## 常见坑

- **手改生成类型**：`src/types/generated/api-types.ts` 只能由 `gen:api-types` 产出，手改必被 CI drift 闸打回。
- **`client.get` 返回值当 AxiosResponse 用**：拦截器已拆信封，直接 `as` 成业务类型（`api/client.ts` 头部注释专门讲了这个 re-type）。
- **忘记双 locale**：英文环境出现 key 名或中文串；fallback 是 zh 不会报错，只能靠肉眼/测试发现。
- **ADMIN 门控加在页面内部而非路由**：路由级 `RequireAdmin` + `route-registry` 的 `adminOnly` 是既有模式，页面内自行判断易漏（403 时按钮跳 `homePathForRole()` = `/workbench`）。
- **只改 `router.tsx` 不登记 registry**：页面可达但侧栏与 ⌘K 都看不到；USER 也可能从面板跳进 403 页（NAV-UNIFY 之前就是这个病）。

## 相关文档

- [../01-apps/admin-web/routing-and-auth.md](../01-apps/admin-web/routing-and-auth.md)（32 路由表 / 门控 / IA-v2）· [../01-apps/admin-web/README.md](../01-apps/admin-web/README.md) · [../01-apps/admin-web/api-layer.md](../01-apps/admin-web/api-layer.md) · [../01-apps/admin-web/store-and-hooks.md](../01-apps/admin-web/store-and-hooks.md)
- [../07-testing/frontend-testing.md](../07-testing/frontend-testing.md)
- [add-new-api-module.md](add-new-api-module.md)（供给端）· [task-board/TEMPLATE.md](task-board/TEMPLATE.md)

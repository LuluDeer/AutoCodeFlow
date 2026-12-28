# 如何新增一个前端页面（admin-web）

> 所属: docs/atlas/08-workflows · 最后核对: 2026-12-28 · 对应代码: apps/admin-web/src/（api/ pages/ router.tsx routes/route-registry.ts i18n/ locales/groups/）、apps/admin-web/scripts/gen-i18n-units.mjs、scripts/ui-audit/

每一步都以仓库内真实文件为参照核对过（参照页：`RegistryPage.tsx` + `TaskTemplatesPage.tsx` 的落地面）。全文路径均相对仓库根目录。**注意**：路由与菜单由 `routes/route-registry.ts`（`ROUTES` 100 条 + `ADMIN_SHELL_GROUPS` 四个分组）单一事实源派生，与本文件旧版写法（`withSuspense` + `MainLayout` 硬编码菜单、描述符带 `group` 字段）不同——分组现在是 `ADMIN_SHELL_GROUPS` 的 `paths[]`。

## 前置条件

- `cd apps/admin-web && npm install` 完成；`npm run dev`（Vite）可起。
- 已读：[../01-apps/admin-web/README.md](../01-apps/admin-web/README.md)、[../01-apps/admin-web/api-layer.md](../01-apps/admin-web/api-layer.md)、[../01-apps/admin-web/routing-and-auth.md](../01-apps/admin-web/routing-and-auth.md)
- 若新页面消费**新后端端点**：先走完 [add-new-api-module.md](add-new-api-module.md) 第 6 步，保证 `src/types/generated/api-types.ts` 已更新。
- 探查现有页面/路由前按 AGENTS.md §1 用 CodeGraph（`codegraph explore` / `codegraph node`）。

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

### 4. 注册路由（`src/router.tsx`）

页面元素一律经 `gatedPage(units, importer)` 创建——它把**词条单元**与**页面 chunk** 合成同一个 lazy importer，首帧不会闪 raw key：

```tsx
{ path: 'my-page', element: gatedPage(['myPage'], () => import('./pages/MyPage')) },
```

- 第一个参数是 `src/i18n/units.generated.ts` 里的单元名数组（新页面先在 `src/locales/groups/<unit>.{zh,en}.ts` 建词条单元并跑 `make i18n-units` 登记）；无词条就传 `[]`。
- ADMIN-only 页面**在路由上加 `RequireAdmin`**（真实先例：`/users`、`/audit`、`/capabilities`、`/activation-stats`、`/sops`、`/agent-sessions`、`/executor-packages`、`/executors/install`、`/notifications`、`/sops/from-video`）：

```tsx
{ path: 'my-admin-page', element: <RequireAdmin>{gatedPage(['myAdminPage'], () => import('./pages/MyAdminPage'))}</RequireAdmin> },
```

### 5. 登记路由描述与导航域（`src/routes/route-registry.ts`）

只加 `router.tsx` 的页面是「可达但不可发现」。新页面必须在 `ROUTES` 里补一条 `RouteDescriptor`（当前共 100 条）：

```ts
{
  path: '/my-page',
  labelKey: 'nav.myPage',
  descriptionKey: 'nav.myPage.desc',
  sidebar: true,        // 是否作为侧栏候选
  palette: true,        // 是否进 ⌘K 命令面板「管理页面」分组
  adminOnly: false,     // 仅管理员：同时影响侧栏过滤、面板过滤、路由守卫
  // shellVisible 省略 = 沿用 sidebar；[] = 面板可达但侧栏不显；数组 = 仅列出的角色可见
}
```

侧栏分组不再写在 `RouteDescriptor` 上，而是由 `ADMIN_SHELL_GROUPS`（`routes/route-registry.ts`）按 `key + labelKey + paths[]` 维护四个导航域，当前登记路径数：**执行中心 `g-adm-exec`（31）/ SOP 与模板 `g-adm-sop`（8）/ 资源 `g-adm-res`（15）/ 系统 `g-adm-sys`（35）**；新页面要把自己的 `path` 加进目标分组的 `paths[]`，否则侧栏不可达。分组文案走 `nav.group.*`（在 `shell` 词条单元）。渲染在 `layouts/buildShellMenu.tsx`；新分组需同时加 `nav.group.*` 词条。

### 6. i18n 文案（`src/locales/groups/<unit>.{zh,en}.ts` + `make i18n-units`）

- 词条按单元拆分：**新建或修改 `apps/admin-web/src/locales/groups/<unit>.zh.ts` 与 `<unit>.en.ts` 成对文件**（扁平 key；当前 98 个单元），不再往旧单文件 `src/locales/zh.ts` 里追加（`locales/zh.ts` / `en.ts` 现在只是测试与构建期校验用的 barrel 合并文件）。
- 改完词条跑 `make i18n-units`（等价 `node apps/admin-web/scripts/gen-i18n-units.mjs`）重新生成 `src/i18n/units.generated.ts`；`make check-i18n-units` 只校验无漂移（不一致 exit 1），生成物勿手改。
- 两种 key 必须同步补齐（`i18n-keys` 类守卫拦漏键；真实先例：`'nav.dashboard'`、`'nav.taskTemplates'`）。默认语言 zh，缺 key 回退 zh（`src/i18n/index.ts`），但两份都要补齐避免英文环境中文串；用户可见标点只允许出现在词条值里（标点约定见 [../07-testing/testing-conventions.md](../07-testing/testing-conventions.md)）。
- `gatedPage` 引用的单元由 `RouteI18nGate` 在路由挂载前按需 await 装载，新单元无需改路由门。

### 7. 测试与视觉验收

vitest + Testing Library，测试放 `src/__tests__/` 或就近 `__tests__/`（真实范例目录已有大量 `*.test.tsx`）：

```bash
cd apps/admin-web
npm test        # vitest run
npm run typecheck
npm run lint
npm run build   # tsc -b && vite build
make check      # 仓库根：按改动收缩的增量验收门（推荐）
make ui-audit TARGET=web PAGES=<new-page> FAIL_ON=err   # 交付前必跑：25 维几何/遮挡/排版/对比度探针
make ui-audit-diff BASE=<旧 audit-report.json>          # 与上一轮基线比对，err 不得上升
```

约定：mock `api/<domain>` 模块断言渲染与交互；mutation 失败要有 onError 断言（UI-15 纪律）；读请求失败要断言 StateError 渲染（UI-16 纪律，参见 [../07-testing/frontend-testing.md](../07-testing/frontend-testing.md)）。**布局/样式验收必须先跑 `make ui-audit` 拿到 `audit-summary.md` 与叠层图再人工复核，禁止只看裸截图下结论**；新页面应加入 `scripts/ui-audit/fixtures.mjs` / `run-ui-audit.mjs` 的页面清单以进入 186 例基线（必要时运行 `make ui-audit-selftest` 校验探针自身）。

## 验收清单

- [ ] `api/<domain>.ts` 方法不改 `api/client.ts`；错误透出不吞
- [ ] `npm run gen:api-types` 已跑，生成物同 commit 提交
- [ ] `router.tsx` 路由可达且用 `gatedPage(units, importer)`；ADMIN-only 页套了 `RequireAdmin`
- [ ] `routes/route-registry.ts` 的 `ROUTES` 补了描述，且 `path` 已挂进 `ADMIN_SHELL_GROUPS` 对应分组（`adminOnly` / `shellVisible` 与守卫口径一致）
- [ ] `locales/groups/<unit>.{zh,en}.ts` 双份 key 齐全，并已跑 `make i18n-units`（`units.generated.ts` 同 commit）
- [ ] `make check` / `npm test` / `typecheck` / `lint` / `build` 全绿，测试只增不减
- [ ] 交付前已跑 `make ui-audit TARGET=web PAGES=<页> FAIL_ON=err`（或全量/基线 diff），无新增 err，并人工复核叠层图
- [ ] 错误态用 `StateError`、空态有兜底（UI-16 权威盘点口径）

## 常见坑

- **手改生成类型**：`src/types/generated/api-types.ts` 只能由 `gen:api-types` 产出，手改必被 CI drift 闸打回。
- **往旧单文件 `locales/zh.ts` 写词条**：词条源已拆到 `locales/groups/<unit>.{zh,en}.ts`，改错位置会被 `i18n-units` / `i18n-keys` 守卫拦或运行期缺 key；改完忘跑 `make i18n-units` 会让 `units.generated.ts` 漂移。
- **`client.get` 返回值当 AxiosResponse 用**：拦截器已拆信封，直接 `as` 成业务类型（`api/client.ts` 头部注释专门讲了这个 re-type）。
- **忘记双 locale**：英文环境出现 key 名或中文串；fallback 是 zh 不会报错，只能靠肉眼/测试发现。
- **ADMIN 门控加在页面内部而非路由**：路由级 `RequireAdmin` + `route-registry` 的 `adminOnly` 是既有模式，页面内自行判断易漏（403 时按钮跳 `homePathForRole()` = `/workbench`）。
- **只改 `router.tsx` 不登记 registry / 不入分组**：页面可达但侧栏与 ⌘K 都看不到；USER 也可能从面板跳进 403 页（NAV-UNIFY 之前就是这个病）。
- **跳过 ui-audit 只看裸截图**：像素级错位、遮挡、文字截断、角标偏移、暗色漏白与吸顶碰撞靠肉眼不可靠，交付前必须跑 25 维探针（`make ui-audit TARGET=web PAGES=...`）。

## 相关文档

- [../01-apps/admin-web/routing-and-auth.md](../01-apps/admin-web/routing-and-auth.md)（100 路由表 / 门控 / IA-v2）· [../01-apps/admin-web/README.md](../01-apps/admin-web/README.md) · [../01-apps/admin-web/api-layer.md](../01-apps/admin-web/api-layer.md) · [../01-apps/admin-web/store-and-hooks.md](../01-apps/admin-web/store-and-hooks.md)
- [../07-testing/frontend-testing.md](../07-testing/frontend-testing.md)（含 ui-audit 25 维探针详解）
- [add-new-api-module.md](add-new-api-module.md)（供给端）· [task-board/TEMPLATE.md](task-board/TEMPLATE.md)
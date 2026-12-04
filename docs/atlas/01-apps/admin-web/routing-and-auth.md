# 路由与鉴权守卫

> 所属: docs/atlas/01-apps/admin-web · 最后核对: 2026-12-04 · 对应代码: apps/admin-web/src/router.tsx、routes/route-registry.ts、layouts/buildShellMenu.tsx、main.tsx、components/PrivateRoute.tsx、components/RequireAdmin.tsx、store/auth.ts、api/client.ts、layouts/MainLayout.tsx

## 路由表（核实于 src/router.tsx）

`createBrowserRouter`，共 **32 条路由**，完整表见 [README](README.md#路由总表核实于-srcroutertsx)。

页面加载形态（F1b 之后）：

```tsx
const gatedPage = (units, pageImporter) => {
  const Page = lazy(() => loadPageWithUnits(pageImporter, units));
  return (
    <Suspense fallback={<PageFallback />}>
      <RouteI18nGate units={units}><Page /></RouteI18nGate>
    </Suspense>
  );
};
```

`loadPageWithUnits` 把「页面 chunk」与「i18n 词条单元 chunk」在**同一拍**发起，两者都到才提交首帧——所以首帧不会闪 i18n raw key，也没有「单元等完再下页面」的串行 RTT。词条单元划分见 `src/i18n/units.generated.ts`。

结构要点：

- `/login` 与 `/auth/sso/complete` 是仅有的两条公开顶层路由（SSO 页 token 经 `#fragment` 回传，不进日志/Referer）
- `/` 分支整体包 `<PrivateRoute><MainLayout /></PrivateRoute>`，三条顶层路由都挂 `errorElement: <RouteErrorBoundary />`
- `index` → `RoleHomeRedirect` → **`/workbench`**（两种角色同落工作台，不是 `/dashboard`）；`*` 通配 404，也挂在守卫内——未登录访问任意路径先落登录页
- 路由级 ADMIN 门控 **10 条**：`/executors/install`、`/users`、`/notifications`、`/audit`、`/capabilities`、`/activation-stats`、`/executor-packages`、`/sops`、`/sops/from-video`、`/agent-sessions`
- 没有 `/app-deployments` 这条顶层路由，但 `pages/AppDeploymentPage.tsx` **不是孤儿**：它作为 `/applications/:id` 详情页的「部署实例」页签渲染（`ApplicationDetailPage.tsx:48` import、`:1679` 挂 Tabs；2026-12-04 纠错，详见 [pages-governance.md](pages-governance.md))
- future flag `v7_relativeSplatPath: true`
- 路由内联注释标注演进编号（CORE-03 模板、R5/R6 RBAC、NETOPT-4 错误边界），可作为改动时的历史线索

入口链（main.tsx）：

```text
ErrorBoundary(ErrorFallback)
  → QueryClientProvider（staleTime 30s / retry 2 / refetchOnWindowFocus false）
    → ThemedProviders
      → RouterProvider
```

App.tsx 是空壳占位（`return null`），路由不经它。

## 守卫实现

### PrivateRoute（components/PrivateRoute.tsx，29 行）

- 判据是 **refreshToken**（不是 accessToken）
  - token 与 refreshToken 都经 zustand persist 落在 localStorage（`store/auth.ts` 的 partialize）；用 refreshToken 判会话是因为它生命周期长于短效 access token
  - 首个鉴权请求由 axios 拦截器自动刷新拿新 access token
- `_hasHydrated` 为 false（persist 回灌未完成）时**渲染 `PageFallback` 骨架屏**（`data-testid="private-route-hydration-fallback"`），不是返回 null——早期实现返回 null 会让首帧纯白
- 无 refreshToken → `<Navigate to="/login" replace />`

### RequireAdmin（components/RequireAdmin.tsx，100 行）

- 依据 `isAdminUser(user)`（`store/auth.ts`：`user?.role === 'admin'`）
- role 未知（profile 尚未拉取/拉取失败）→ 显示 antd Spin 加载态
  - MainLayout 的 profile 同步 effect 会补齐 role
  - **只有 role 确认非 admin 才渲染 Result 403 页**——避免管理员刷新时闪现 403
- 403 页：subTitle 走 i18n（`requireAdmin.subTitle`），「返回」按钮跳 `homePathForRole(user?.role)`，即 **`/workbench`**
- role 来源：登录响应只含 token，`GET /auth/profile`（authApi.me）由 MainLayout 回填 store

### 三层防线（路由 + 菜单 + 后端）

1. 路由级 `<RequireAdmin>`：URL 直达也 403（普通用户不会白屏/报错）
2. 菜单级：`src/routes/route-registry.ts` 每个路由声明 `adminOnly` 与 `shellVisible`（`true | Role[]`）；`buildShellMenu(t, isAdmin)` 只把当前角色可见的项渲染进侧栏，深链向导页写 `shellVisible: []`（可达但不进侧栏，靠 ⌘K 面板兜底）
   - 回归守卫：`shellVisible` 过滤必须在分组化（`ADMIN_SHELL_GROUPS`）之后仍生效——历史上出过「分组化把管理员菜单全藏」的 bug（e2e-17）
3. 后端接口本身 `@Roles(ADMIN)`：GET/PATCH `/notification/channels`、`/executors/install-cmd`、`/config/executor-shared-token`、执行器删除等——前端门控只是体验层，权限裁决在后端 RolesGuard

完整后端角色模型见 [security-model](../../04-flows/security-model.md)。

## 会话生命周期（与 client.ts 协同）

```text
登录 LoginPage → authApi.login
  ├ TOTP 用户：200 + { totpRequired: true } → 输入动态码 → authApi.verifyLogin
  └ setAuth(token, refreshToken, user?) → 跳 ?redirect= 或 /workbench（homePathForRole）
页面请求 → 请求拦截器注入 Bearer token（来源 useAuthStore）
401 → 单飞 tryRefreshToken（POST /auth/refresh，裸 axios，防循环）
  ├ 成功 → setToken(+新 refreshToken) → 重放原请求
  └ 失败/再次 401 → logout() + window.location.href='/login?redirect=<当前路径+query>'
登出 → logoutRemote()（POST /auth/logout，best-effort 4s）→ 本地 logout → nav('/login')
```

- LoginPage 对 `?redirect=` 只接受站内路径（`startsWith('/')` 且非 `//` 开头），防开放重定向
- SSE 流（/metrics/stream、/executions/stream、日志流）不走 Authorization 头，用 `?access_token=` 查询参数鉴权（jwt.strategy 白名单）——token 过期时流失败，靠 hooks 的退避重建
- 会话管理 UI 在 settings/SecuritySettings：listSessions / revokeSession / revokeOtherSessions（DR-04 撤销语义）+ TOTP 启停

## 404 与错误兜底层次

1. 路由级：`*` → NotFoundPage（未匹配任何路径）
2. 渲染级：根 ErrorBoundary → ErrorFallback（含复制错误信息）
3. 页面级：StateError 组件（useRequest/React Query 的 error 透传）
4. 接口级：axios 拦截器统一 antMessage toast + 安全方法重试 + 401 刷新

## 常见改动场景：新增一个页面（速查）

1. `src/pages/NewPage.tsx`（组件文件只导出组件；纯逻辑拆 `src/pages/<kebab-case>.ts`）
2. `router.tsx` 加路由条目：`gatedPage(['<unit>'], () => import('./pages/NewPage'))`，ADMIN-only 再包 `<RequireAdmin>`
3. `src/i18n/units.generated.ts` 补该页的词条单元（否则首帧会闪 raw key）
4. `src/routes/route-registry.ts` 加一条 `RouteDescriptor`：`labelKey` / `palette` / `adminOnly` / `shellVisible`；`ADMIN_SHELL_GROUPS` 决定它落在哪个域，不分组则按叶子渲染
5. `locales/groups/*` 加 `nav.*` 与页面词条（zh + en 同 key）
6. api 层方法 + queries.ts hook + 测试（vitest 单测 / e2e 冒烟加进 e2e/pages.spec.ts）

详细流程见 [新增前端页面流程](../../08-workflows/add-new-web-page.md)。

## 相关文档

[README](README.md) · [api-layer.md](api-layer.md) · [store-and-hooks.md](store-and-hooks.md) · [pages-system.md](pages-system.md)（Login/SecuritySettings）

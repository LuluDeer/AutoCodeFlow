# admin-web 前端测试（vitest + ui-audit）

> 所属: docs/atlas/07-testing · 最后核对: 2026-12-28 · 对应代码: apps/admin-web/vite.config.ts（test 块）、apps/admin-web/coverage-thresholds.json、apps/admin-web/src/__tests__/、scripts/ui-audit/、apps/admin-web/src/locales/groups/

## 怎么跑

```bash
cd apps/admin-web
npm test              # vitest run（一次性，全量）
npm run test:watch    # vitest watch
npm run typecheck     # tsc -b（CI 会跑）
npm run build         # tsc -b && vite build（CI admin-web-build job = lint + i18n 守卫 + build）
npm run i18n:units    # 重新生成 src/i18n/units.generated.ts
npm run check:i18n:units  # 只校验单元清单无漂移
```

根目录快捷方式：`npm run test:web`（本地全量）与 `make check`（改动增量门：受影响包 typecheck → 改动文件 eslint → 相邻单测）。

**CI 已接入 vitest 与覆盖率门（`ci.yml`）**：

- `admin-web-test`（`pull_request` 门）：`matrix.shard = [1,2,3,4]`，`npx vitest run --shard=N/4 --maxWorkers=4`，不带 coverage；
- `admin-web-coverage`（develop push / 手动门）：`admin-web-coverage-shard` 四分片产 JSON → `scripts/merge-admin-web-coverage.mjs --dir apps/admin-web/coverage-shards --expect 4` 合并后按 `apps/admin-web/coverage-thresholds.json` 判全局阈值 **statements 64 / branches 56 / functions 59 / lines 66**（%）；缺片/空片/`total=0` 结构红。

前端视觉与几何布局验收另走真 Chromium 探针（`make ui-audit`，见下节），不属于 vitest 层。

## vitest 配置（vite.config.ts 的 `test` 块，无独立 vitest.config）

| 配置项 | 值 | 含义 |
|---|---|---|
| `environment` | `jsdom` | 组件可挂载渲染 |
| `globals` | `true` | describe/it/expect 无需 import |
| `setupFiles` | `src/test-setup-scheduler-guard.ts`、`src/test-setup.ts` | scheduler 守卫最先加载；统一 `waitFor` 预算、unhandled rejection 分类上报等 |
| `include` | `src/**/*.{test,spec}.{ts,tsx}` | 只收 src 下 |
| `exclude` | `e2e/**`、`**/e2e/**`、`**/*.e2e.{ts,tsx,js,cjs}` | Playwright 目录明确排除在 vitest 外 |
| `pool` | `forks` | 每个测试文件独立子进程，隔离 jsdom teardown 竞态 |
| coverage 门槛 | `coverage-thresholds.json`：64 / 56 / 59 / 66 | statements / branches / functions / lines 全局阈值，CI 合并 4 片后判定 |

同目录另有 Playwright 专项配置（`playwright.config.ts` 页面走查、`playwright.agent.config.ts`、`playwright.deeplink.config.ts`、`apps/admin-web/scripts/playwright.ux-stub.config.ts`、`apps/admin-web/scripts/playwright.ux-real.config.ts` 等）与根 e2e 配置在 apps 下的旧副本（`playwright.e2e.config.cjs` / `playwright.e2e.config.js`，被根配置 `testIgnore: '**/apps/**'` 排除），职责勿混，详见 [e2e-testing.md](e2e-testing.md)。

## 测试文件分布（2026-12-28 实测）

`apps/admin-web/src/__tests__/` 共 **694 个** `*.test.ts/tsx` 文件；把各目录就近 `__tests__/`（如 `src/pages/orchestration/`、`src/utils/`、`src/pages/employee-detail/`）与同目录测试（`src/components/**`、`src/pages/**` 下与源码并排的 `*.test.tsx`）一并计入则全 `src/` 共 **810 个**（653 个 `*.test.tsx` + 157 个 `*.test.ts`）。

- 约定：常用断言与页面/组件测试集中 `src/__tests__/`；新能力允许就近 `__tests__/` 或与源码同目录放置（与 admin-api 相邻测试习惯一致），`make check` 会按同目录/`__tests__` 名字相邻自动挑选。
- 渲染层 fixture 集中在 `src/__tests__/`（如 `ThemeToggleFixture.tsx`），DOM 断言用 jsdom + Testing Library。
- i18n 单元守卫：`src/__tests__/i18n-route-units.test.ts`（键完整性 / 路由覆盖 / 装载器语义）、`src/__tests__/first-paint-no-unused-vendor.test.ts`（首屏字节与单元 chunk 双语守卫）。

`*.test.ts`（纯逻辑层，节选）：

- `auth.store.test.ts` — 认证 store（token 持有/刷新态）
- `client.test.ts` — API client 信封拆包
- `tasks.api.test.ts` — 任务 API 层
- `dag-layout.test.ts` — DAG 布局算法
- `execution-timeline.test.ts` — 执行时间线计算
- `priority.test.ts` — 优先级换算
- `retry-policy.test.ts` — 重试策略
- `task-dependencies.test.ts` — 任务依赖图
- `task-template-affinity-roundtrip.test.ts` — 模板亲和往返
- `trigger-preview.test.ts` — 触发预览

`*.test.tsx`（组件/页面，按域分组，括号内为代表性真实文件名）：

- a11y 无障碍（`a11y-focus` / `a11y-login-page` / `a11y-task-form`）
- 登录与会话（`login-totp` / `logout` / `requireAdmin` / `theme.store`）
- 任务域（`task-form-page` / `task-form-affinity` / `task-form-save-as-template` / `task-list-deep` / `task-dag-chain-trigger` / `task-detail-maintenance` / `task-template-prefill` / `task-templates-page` 等）
- 执行域（`executions-page` / `execution-detail-sse` / `execution-detail-log-level` / `execution-detail-trace` / `execution-detail-truncated-logs` / `execution-report-panel` / `use-executions-stream` / `use-metrics-stream`）
- 执行器域（`executor-list-page` / `executor-detail-highrisk` / `executor-detail-trend` / `executor-packages-error-state`）
- 应用与部署（`application-detail` / `application-list-error-state` / `application-list-rbac` / `application-releases-tab` / `app-deployment-approval` / `app-deployment-race` / `artifacts-list` / `registry-page`）
- 通知与系统（`notification-settings-page` / `notification-settings` / `notification-silences` / `security-settings` / `settings.ai` / `settings.history-rollback` / `user-management-page` / `audit-page` / `event-subscriptions-settings`）
- UI 专项（`dashboard-ui04` / `executor-ui07` / `task-form-ui06` / `state-feedback-ui08` / `mobile-ui09` / `ui09-pageheader-overflow` / `ui09-mobile-pages` / `ui16-state-error` / `ui16-batch4-error-state` / `ui16-batch5-error-state` / `command-palette` / `main-layout-sider` / `page-header` / `i18n-infra`）
- 工作台与治理新域（`components/workbench/` 同目录测试、`pages/approval-center/`、`pages/guardrails/`、`pages/a2a-callbacks/`、`pages/roundtables/`、`pages/incident-war-room/`、`pages/im-warroom/`、`pages/mcp-servers/`、`pages/employee-detail/` 等）

## i18n 单元与词条源

- 词条单一事实源：`apps/admin-web/src/locales/groups/<unit>.{zh,en}.ts`（当前 98 个单元成对），`apps/admin-web/src/locales/groups/bundle/<unit>.ts` 为双语同块动态入口（zh+en 一次加载）。
- `apps/admin-web/src/locales/zh.ts` / `en.ts` 只是测试与构建期校验用的 barrel 合并文件，生产首屏不再全量加载：`shell` 单元同步静态注册，其余单元由 `apps/admin-web/src/i18n/RouteI18nGate.tsx` 在路由挂载前按需 await 装载。
- 改词条后跑 `make i18n-units`（等价 `node apps/admin-web/scripts/gen-i18n-units.mjs`）重新生成 `apps/admin-web/src/i18n/units.generated.ts`；`make check-i18n-units` 只校验无漂移（不一致 exit 1），不要手改生成物。

## 前端视觉与几何布局审计（ui-audit，25 维探针）

纯看截图无法稳定检出像素级错位、遮挡、文字截断、角标偏移与首屏以下溢出，因此前端布局/样式/响应式/新页面验收统一走 `scripts/ui-audit/` 的确定性几何探针（真 Chromium + 离线 dist，不依赖活体后端）：

```bash
make ui-audit-selftest                                   # 正负样本自检（25/25 检测器全命中）
make ui-audit                                            # 双端全量 186 例基线（离线读 dist）
make ui-audit TARGET=web PAGES=workbench,shift-roster    # 定向页面快速复核
make ui-audit FAIL_ON=err                                # 门禁模式（存在 err 返回非零）
make ui-audit EXTENDED=1 INTERACTIONS=1                  # 扩面：+17 web 路由 + 桌面二级分区，打开 Modal/Drawer/Tab/Dropdown
make ui-audit LOCALE=en DATA=stress NARROW=1             # 英文长文案 / 极端数据 / 320px 窄屏压力
make ui-audit SCROLL_SWEEP=1                             # 滚动 50%/100% 检测吸顶碰撞
make ui-audit-diff BASE=<旧 audit-report.json>           # 与基线按 target/page/kind 做差集
```

| 组件 | 职责 |
|---|---|
| `scripts/ui-audit/probe.mjs` | 零外部运行时依赖的纯 DOM 探针 + 红/黄/青辅助线叠层渲染（可被 Playwright `page.evaluate` 直接序列化） |
| `scripts/ui-audit/probe.selftest.mjs` | 真 Chromium 自检：正样本 25 类缺陷全命中、干净负样本 0 err/0 warn、暗色 + scrollSweep 负样本 0/0/0、叠层挂载与清理 |
| `scripts/ui-audit/run-ui-audit.mjs` | 批量扫描器：默认 22 个 web 页 + 9 个桌面页 × 3 视口 × 2 主题 = 186 例基线；支持 `TARGET`/`PAGES`/`MODES`/`LOCALE`/`DATA`/`INTERACTIONS`/`EXTENDED`/`NARROW`/`SCROLL_SWEEP`/`OUT`/`FAIL_ON`；产出 `audit-report.json`、`audit-summary.md`、`review.html` 与 `shots/*.png` 叠层标注图 |
| `scripts/ui-audit/fixtures.mjs` | 离线接口与数据夹具、页面稳定化注入 |
| `scripts/ui-audit/compare-audits.mjs` | 两份报告按 target/page/kind 差集，err 上升即非零 |

25 个检测维度（与 `probe.selftest.mjs` 的 `requiredKinds` 一致）：

- 溢出/裁切类：`doc-overflow`、`region-overflow`、`viewport-spill`、`content-cut`、`clipped-text`、`text-bleed`、`unexpected-wrap`
- 碰撞/遮挡类：`line-collision`、`occluded-control`、`text-overlap`、`control-overlap`
- 对齐/尺度类：`near-misalign`、`gap-irregular`、`flex-squeeze`、`tiny-target`、`tiny-text`、`heading-scale-drift`
- 可读性/暗色/媒体类：`low-contrast`、`sticky-column-crowding`、`attached-badge-drift`、`dark-mode-light-leak`、`media-broken`、`media-distorted`
- 吸顶/交互类：`sticky-collision`、`drag-region-hit`

口径约定：`tiny-target` 按 WCAG 2.5.8 的 24×24 CSS px 判；AntD 组合控件按最外层可点控件量测（内层隐藏/极窄 input 不计）；密集可视化网格若满足间距例外，可在元素上标 `data-audit-target="compact"` 显式退出（必须写明依据）；`near-misalign` 豁免负 gutter 整宽条与左右间隙差 ≤1px 的对称内缩。验收时先跑探针读 `audit-summary.md` 与叠层图再人工复核，不跳过探针直接看裸截图下结论。

## 能测什么 / 不能测什么

**能测**：

- 纯函数与工具（DAG 布局、重试策略、优先级换算、触发预览、依赖图）——最稳的一层，改动算法必跑对应 test.ts。
- store 与 API 层（axios mock 后的信封拆包、错误分类、token 注入）。
- 组件渲染行为：jsdom 下挂载页面，断言表单校验、角色降级 UI、错误态、焦点管理（a11y）、审批竞态提示。
- SSE/流式 hook 的**逻辑层**（`use-executions-stream` / `use-metrics-stream` / `execution-detail-sse` 是 mock 流的 vitest 用例）——但真实代理层 SSE 语义仍由 `npm run test:nginx-sse` 真机门禁兜底。
- i18n 键完整性与路由单元装载行为（`i18n-route-units` 等守卫）。

**不能测（由别层兜底）**：

- 与真实后端的交互（vitest 里 axios 全 mock）——由根级全链 e2e 兜底（[e2e-testing.md](e2e-testing.md)）。
- 真实浏览器布局/溢出/遮挡/对比度/移动端视口——由 25 维 `make ui-audit` 真 Chromium 探针（覆盖 186 例基线、320px 窄屏、英文长文案、压力数据、吸顶碰撞与交互子状态）与 `e2e-ui09-mobile.spec.js`（375×812 走查）共同兜底；vitest 侧 `mobile-ui09` / `ui09-*` 只能测到 jsdom 级别。
- 轮询节流、真实时序行为——根 e2e 用例 5、9 兜底。
- 构建产物正确性（chunk 拆分、懒加载共享、首屏字节）——`npm run build`（manualChunks 配置在 vite.config.ts）与 `first-paint-no-unused-vendor` 兜底。

## 失败时先看什么

1. jsdom 渲染红先分清是**组件回归**还是**测试环境差异**（缺 `matchMedia`/`ResizeObserver` 等 polyfill）。
2. `client.test.ts` / `tasks.api.test.ts` 红往往意味着后端信封契约变了——去对照 [contract-fixtures](../02-packages/contract-fixtures.md) 与 `src/types/generated/api-types.ts` 是否重新生成（CI `api-types-drift` 会拦漂移）。
3. `app-deployment-approval` / `app-deployment-race` 红多半与 DEP-04 审批语义联动，对照 [approval-flow](../04-flows/approval-flow.md) 与 admin-api 侧 `app-deployment.approval.spec.ts` 的同期改动。
4. 类型错误走 `npm run typecheck`（tsc -b）单看，别在 vitest 里猜。
5. 只想快跑单个文件：`cd apps/admin-web && npx vitest run src/__tests__/<file>.test.tsx`（路径受 include `src/**` 约束，必须在 apps/admin-web 下执行）。
6. 布局/错位/遮挡类问题：先跑 `make ui-audit TARGET=web PAGES=<page> FAIL_ON=err` 看 `audit-summary.md` 与 `shots/*.png` 叠层图，再对照本页 25 维口径定位，不要凭裸截图猜。
7. 前端结构背景见 [admin-web README](../01-apps/admin-web/README.md)、[store-and-hooks](../01-apps/admin-web/store-and-hooks.md)、[api-layer](../01-apps/admin-web/api-layer.md)。
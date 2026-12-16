# 第四轮前端设计一致性与视觉质感提升报告

- 日期：2026-12-16
- 基线提交：`99cc518c3`（`develop`，提交后工作区初始干净）
- 状态：**全部改动未 commit、未 push**；最终工作区位于 `develop`
- 范围：admin-web 中台 PC / 平板 / 手机 / 宽屏断点，executor-desktop 最小窗 / 默认窗 / 大窗；优先 token、全局样式、公共组件与高频页面，再收敛页面私有版式。

## 1. 结论

本轮未发现阻断主路径的 P0 业务/布局事故。全局层修复了 antd v6 选择器失效导致的移动端控件高度与双层圆角问题；桌面端完成两轮从 token 归阶到结构密度的打磨；中台按高频业务域完成 A–D 四组页面收口，并在集成期补齐描述列表字号与 sticky 表单安全区。

最终真机矩阵覆盖中台 15 个登录后路由 × 5 档宽度（1920 / 1440 / 1280 / 768 / 390），共 75 个页面会话，另采集 390 登录页；**横向溢出 0、页面脚本错误 0**。最终关键交互冒烟 9 项通过；中台生产构建、i18n 守卫、关联单测与桌面生产构建 / renderer selftest 均通过。

本轮没有修改后端、API 契约、数据库 migration、依赖版本、测试断言、i18n 键或路由；未执行真实写操作，弹窗类验证均以取消 / Esc / 重新进入路由丢弃临时态结束。

## 2. P0 / 高优先级问题

| 区域 | 问题 | 修复 |
|---|---|---|
| 中台全局响应式 | antd v6.7 的 Select DOM 已变为外层 `.ant-select` + 内层 `.ant-select-content`，旧 `.ant-select-selector` 移动端规则失效；Select 仍约 32px，`Input.Search` 包装框因内外高度叠加膨胀到约 54px | `acf-responsive.css` 将 ≤768px 触控高度扩展到 Select / affix / InputNumber，消除包装框内部高度叠加；390 实测 Select 约 44px、搜索包装框约 46px |
| 中台全局圆角 | 外层包装吃 8px、内部控件吃 6px，形成双层圆角；全局 `borderRadius=8` 与卡片 token `CARD_RADIUS=10`、实际卡片 14px 不一致 | 全局控制圆角收敛到 6，补齐外层包装圆角；`CARD_RADIUS` 对齐为 14，卡片视觉维持 14px |
| 桌面最小窗 | 760×560 下工作台主提交钮位于首屏外（实测 bottom=564，视口高 560） | 压缩 hero、输入区与建议卡纵向占用；提交钮 bottom 收到 479，最小窗首屏可见，建议卡保留内滚 |
| 用户管理移动卡片 | 390 下长用户名内层 `strong` 按内容撑出卡片，右缘超过视口 | 补齐 `display:block; min-width:0; overflow:hidden; text-overflow:ellipsis` 省略号链；修复后首卡右缘回到卡片内 |

## 3. 中台全局与公共层改动

修改文件：

- `apps/admin-web/src/theme/tokens.ts`
- `apps/admin-web/src/theme/ThemeProviders.tsx`
- `apps/admin-web/src/styles/acf-components.css`
- `apps/admin-web/src/styles/acf-responsive.css`

主要内容：

1. 桌面 Select 最小高度对齐 32px，修复同工具条 Input / Button / Select 高矮不一。
2. 补齐 Select、InputNumber、affix 包装的圆角、聚焦环、校验态与移动端高度规则，兼容旧选择器类名。
3. 卡片圆角 token 与样式层统一为 14。
4. 集成期追加两项跨页面公共补丁：
   - `.ant-descriptions-item-label/-content` 显式使用 `--acf-font-sm`，修复 antd v6 子项仍显示 14px 的问题；最终任务详情实测 label/content 字号为 13px。
   - `.acf-form-footer-sticky` 增加 `env(safe-area-inset-bottom)`，为 iOS 底部安全区预留空间。

## 4. 中台业务页面改动

### 4.1 工作台 / 任务表单 / 任务详情 / 模板

- 模板「使用」弹窗中无意义的空 `Form.Item` 空控件行改为只读次级文本行，并新增弹窗私有 CSS。
- 任务详情 4 个调度 / 状态标签字号由 11px 提升到 12px。
- 覆盖路由：`/workbench`、`/tasks/new`、`/tasks/:id`、`/tasks/:id/edit`、`/task-templates`。

文件：

- `src/components/TemplateUseDialog.tsx`
- `src/components/template-use/template-use-dialog.css`
- `src/pages/TaskDetailPage.tsx`

### 4.2 任务列表 / 执行记录 / 产物库

- 稳定翻页开关、保存视图与翻页模式弹层重新归组，消除工具跨两行、右侧孤立换行。
- 产物筛选从裸 `Space wrap` 改为响应式工具行栅格，搜索框与各筛选控件宽度对齐。
- 任务 / 执行 / 产物共享页面 CSS：桌面表格单元格纵向 padding 收敛到 12px，移动卡片标题、meta、操作区间距统一。

文件：

- `src/pages/TaskListPage.tsx`
- `src/pages/ExecutionsPage.tsx`
- `src/pages/ArtifactsPage.tsx`
- `src/pages/task-list/list-slice.css`
- `src/pages/artifacts/artifacts.css`

### 4.3 执行器 / 应用 / 员工 / 收件箱

- 员工列表 500 错误态下隐藏工具条与空表壳，只保留 `StateError`，避免错误卡和空表格双重噪声。
- 应用移动端 KPI 第三张孤卡在窄屏跨满整行，桌面三列等宽不变。
- 收件箱只读参考行增加 `qp-row--readonly` 降级墨色与字重；待办行结构和动作不变。
- 执行器心跳列禁止折行，列宽 120→136、`scroll.x` 同步 956，完整时间仍在 Tooltip 中。

文件：

- `src/pages/EmployeeListPage.tsx`
- `src/pages/ExecutorListPage.tsx`
- `src/pages/ApplicationListPage.tsx`
- `src/pages/InboxPage.tsx`
- `src/pages/application-list/apps-stat-grid.css`
- `src/pages/inbox/inbox-row.css`

### 4.4 设置 / 审计 / 成本 / 用户 / 通知

- 成本筛选改为字段栅格 + 独立操作组：≥1280 一行四列，768 两列，≤639 单列；日期范围同组对齐，查询 / 重置 / 刷新不再被压缩。
- 设置 Token 与普通表单控件宽屏封顶 520px，纯文本域 640px；危险操作与警告 Alert 统一 12px 节奏。
- 用户管理移动卡片长用户名溢出修复，标签组不参与收缩。
- 审计、通知、设置、成本、用户页新增作用域受限的页面级 CSS，未改全局样式。

文件：

- `src/pages/EmployeeCostReportPage.tsx`
- `src/pages/cost-report/CostFilterBar.tsx`
- `src/pages/cost-report/cost-report-page.css`
- `src/pages/settings/index.tsx`
- `src/pages/settings/settings-page.css`
- `src/pages/audit/index.tsx`
- `src/pages/audit/audit-page.css`
- `src/pages/UserManagementPage.tsx`
- `src/pages/user-management/user-management.css`
- `src/pages/NotificationSettingsPage.tsx`
- `src/pages/notification-settings.css`

新增页面 CSS 均限定在页面根类或明确的私有修饰类下；本轮新增 CSS 未使用硬编码 hex/rgba 色值，主要消费 `--acf-*` / `--cx-*` 令牌。

## 5. Electron 桌面端改动

桌面端只改 renderer CSS，未改主进程、preload、IPC、依赖、i18n、测试断言或 TSX 结构。

第一轮：

- 移除品牌位高饱和渐变与彩色投影，改为克制的浅底 + 品牌色图标。
- 非标准字重 550 / 650 / 680 归位到 500 / 600 / 700。
- 9 / 10.5 / 11.5 / 17px 等脱离阶梯字号映射到既有字号 token。
- 散落圆角、可读元数据低对比文本色、配置组 18px 非节奏间距收敛到 token。

第二轮结构密度：

- 历史 / 应用数据行 54px 收到 46px，应用表头 38px 收到 34px；双行摘要仍可自然撑高。
- 中台操作台按钮 / 输入 / 主 CTA 与全局控件族对齐：中性钮 32px、主钮 34px 实底白字、输入 34px / 8px 圆角，disabled 态使用诚实灰底。
- 状态右栏卡片、配置组卡、向导步骤 / CTA、日志标题、顶部 Tab 间距归到 8px 节奏。
- 最小窗工作台首屏主提交钮可见。

文件：

- `apps/executor-desktop/src/renderer/styles/base.css`
- `apps/executor-desktop/src/renderer/styles/components.css`
- `apps/executor-desktop/src/renderer/styles/local-workbench.css`
- `apps/executor-desktop/src/renderer/styles/pages.css`
- `apps/executor-desktop/src/renderer/styles/acf-console.css`
- `apps/executor-desktop/src/renderer/styles/pages/apps-v5.css`
- `apps/executor-desktop/src/renderer/styles/pages/history-v5.css`

## 6. 最终验证

### 6.1 真实浏览器

- 最终矩阵：`test-results/round4-design/final-matrix/manifest.json`
  - 15 个登录后路由 × 5 档宽度，共 75 个会话；另采集登录页。
  - `overflow=false` 全部通过，`pageErrors=0`。
  - 截图：同目录 `<route>-<width>.png`。
- 关键交互冒烟：`test-results/round4-design/final-interact/smoke-report.json`
  - 390 任务搜索输入、状态 Select 开合 / Esc、保存视图内联命名态打开且未确认写入。
  - 390 收件箱「只读关注」分段切换。
  - 1440 设置二级 Tab 切换。
  - 任务详情描述字号 13px、无横向溢出。
  - 9 项检查通过，无页面脚本错误。

各业务域修复前后证据：

- 全局：`apps/admin-web/test-results/round4-design/system/`
- A：`apps/admin-web/test-results/round4-design/A-workbench-task/`
- B：`apps/admin-web/test-results/round4-design/B-list-exec-artifacts/`
- C：`apps/admin-web/test-results/round4-design/C-resources-inbox/`
- D：`apps/admin-web/test-results/round4-design/D-system-audit-cost/`

### 6.2 中台构建与测试

最终集成命令结果：

- `git diff --check`：通过。
- `npm run lint`：0 error；30 warning 均为既有 react-refresh / exhaustive-deps 口径。
- `npm run lint:i18n`：i18n 扫描与缺键守卫通过；静态键 5374，zh/en 各 6526。
- `npm run build`（`tsc -b && vite build`）：通过，5186 modules；仅有既有大 chunk 体积告警。
- 关联 Vitest：106 个测试文件 / 1086 个用例通过。

分域阶段还分别执行过 A 87、B 255、C 353、D 147 等定向测试；最终以改动文件依赖图聚合的 106 文件 / 1086 用例作为集成回归口径。

已知基线红项：全局阶段全量 Vitest 曾复现 `src/__tests__/first-paint-no-unused-vendor.test.ts` 断言首屏 modulepreload `<=24`、实际 25。该问题在基线提交已存在，本轮未修改测试断言，也未把它表述为第四轮新增失败；最终关联测试未包含该失败。

### 6.3 Electron 桌面

最终命令结果：

- `npm run build:renderer`：通过，168 modules。
- `npm run lint:renderer`：0 error；7 warning 为既有 `noInlineConfig` 配置提示。
- `npm run check:i18n`：9 个文案表、567 键 zh/en 成对，468 个静态引用存在。
- `npm run test:renderer`：全部 renderer/local-agent selftest 通过。

桌面真实 Electron 证据：

- 第一轮：`apps/executor-desktop/test-results/round4-design/`
- 第二轮：`apps/executor-desktop/test-results/round4-design/polish2/`

三档窗口（760×560、1280×800、1680×1000）× 六个主 Tab 无横向溢出、无 pageerror；方向键 / Ctrl+数字 / 菜单 Esc / 配置导航与输入等只读交互通过。

### 6.4 索引

- `codegraph sync`：up to date。
- `make sem-sync`：语义索引增量完成，共 12860 块。

## 7. 后端与数据阻塞

以下接口在本轮环境中持续 500 / 502 或限流，相关丰富数据态未完成真机复核：

- employees 列表、详情、decisions、quota、employee-cost-events。
- tasks executions、task stats、orchestration graphs / escalations pending、registry packages 等。
- 快速刷新时 projects、user-notifications unread-count 等接口出现 429。

因此：

- 员工头像 / 配额 / 操作、成本汇总卡 / 趋势图 / 范围表、执行记录真实分页与行操作，只验证了错误态、重试 / 复制按钮或 fixture 单测。
- 收件箱只读小节当前无数据，降色规则与待办行不误伤已通过 DOM 接线验证，但未做只读数据目视。
- 通知渠道当前全部禁用，启用后的凭据表单、测试发送与校验态未覆盖。
- 产物库当前无数据，下载 / 预览 / 移动卡片数据态未覆盖。

## 8. 明确未覆盖的人工与跨端项

- 未执行审批、任务触发 / 删除 / 导入 / 保存、应用部署、员工授权、通知保存、审计导出、桌面配置保存 / 启停执行器 / 删除历史 / 发送任务等真实写副作用。
- 桌面主进程、托盘、原生文件选择器、自动更新、真实执行器子进程、活跃会话未覆盖。
- 桌面深色主题、真实长列表 / 长路径 / 日志滚动未在数据态下截图复核。
- Firefox / WebKit、真实触屏手势、iOS safe-area 真机未覆盖；safe-area 仅完成 CSS 接线。
- 后端恢复后需补验员工、成本、执行记录、通知启用态、产物数据态与审批只读分组。

## 9. 待设计 / 产品拍板的 P2

1. 宽屏内容最大宽度与多列布局：当前多个列表页仍各自维护约 1560px 上限，1920 下右侧留白偏明显。
2. 表格最终密度：本轮业务页采用单元格纵向 12px；全局仍存在 10/11/12/16px 多套 padding，建议统一表头 12px、单元格 13–14px、纵向 10–12px。
3. 圆角档位：控制 6、次级面板 10/12、卡片 14 是否保留三档，或把 md 并入其中一档。
4. 行图标按钮尺寸、间距与按钮字号；多选标签内边距与普通 Select 对齐。
5. 卡片阴影层级、暗色主题状态色对比度、页面内零散阴影清理。
6. 工作台 composer 文本图标按钮在移动端的 40/44px 触控高度；本轮仅记录到公共工作台样式，未越界修改。
7. 收件箱零计数分组是否折叠；应用行危险操作是否增加分隔；用户管理卡内重复标题是否移除。
8. `AuditDetailFooter` 的 `<pre>` 圆角 / 字号是否在公共组件层统一；新建用户 Modal 初始焦点是否改为首个输入框。
9. 桌面数据行 46/48/54px、rail 控件 28/32px、标题栏是否继续收窄、是否做独立深色日志终端。

## 10. 主要证据索引

以下 `test-results/` 路径为本机验证证据（已被 `.gitignore` 排除、不入库）；干净检出中不存在属预期。

- 中台基线：`apps/admin-web/test-results/round4-visual/baseline/`
- 最终五档矩阵：`apps/admin-web/test-results/round4-design/final-matrix/`
- 最终交互冒烟：`apps/admin-web/test-results/round4-design/final-interact/`
- 全局报告：`apps/admin-web/test-results/round4-design/system/`（ROUND4-DESIGN-SYSTEM-REPORT.md）
- A 报告：`apps/admin-web/test-results/round4-design/A-workbench-task/`（ROUND4-SLICE-A-REPORT.md）
- B 报告：`apps/admin-web/test-results/round4-design/B-list-exec-artifacts/`（ROUND4-B-REPORT.md）
- C 报告：`apps/admin-web/test-results/round4-design/C-resources-inbox/`（ROUND4-C-REPORT.md）
- D 报告：`apps/admin-web/test-results/round4-design/D-system-audit-cost/`（ROUND4-SLICE-D-REPORT.md）
- 桌面第一轮：`apps/executor-desktop/test-results/round4-design/`（round4-design-report.md）
- 桌面第二轮：`apps/executor-desktop/test-results/round4-design/polish2/`（polish2-report.md）

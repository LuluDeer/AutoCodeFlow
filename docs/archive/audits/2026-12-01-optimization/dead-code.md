# 死代码与重复实现审计（2026-12-01）

- 仓库：`/data/project/AutoCodeFlow`，分支 `develop`，HEAD `28f8f41d`。**开工时工作区干净**（`git status --porcelain` 空）；**审计期间有并行实现切片在同一工作树落下改动**（12:48–12:52 批量删除本报告 A 档部分文件），详见下方「并发实现状态」。
- 索引：CodeGraph 1.6.4，`codegraph status` → **✓ Index is up to date**（Files 3,379 / Nodes 69,855 / Edges 196,450）。
- 方法（按 `AGENTS.md` §1）：先 `codegraph query / callers / impact`，再用 grep 出「命中数 = 0」的实证；每个候选都反查了动态 `import()`、字符串 testid、测试 fixture、`scripts/` 入口、`design-system/` 预览面。
- 检索统一排除：`node_modules`、`.codegraph`、`.git`、`dist`、`coverage`、`test-results`、`artifacts`，以及 **`apps/admin-web/node_modules/.vitest-cache`**——该缓存里存的是**上一版编译产物**，`grep LegacyFlow` 在里面能命中 6+ 行（含已不存在的测试名「LegacyFlow 默认折叠并标注 Advanced」），是本仓最容易把已删引用「复活」的死代码假阳性来源。
- 只读审计：除本文件外未改动任何仓库文件（未跑 `tsc -b`，避免写 `.tsbuildinfo`）。
- 验收级别：**静态探查**（CodeGraph + grep）。文中「验证命令」是执行口径，本轮未实跑；标「静态推断」的结论不外推到「删了必绿」。

## 汇总

| 档位 | 条数 | 预计删除行数 |
|---|---|---|
| A 安全删除 | 7 | **≈ 1,210**（死文件 781 + i18n 键 14 + 孤儿脚本 415） |
| B 需改测试 | 3 | 222（组件 197 + e2e helper 25）+ 测试代码约 60 |
| C 需产品确认 | 2 | 0 直接删；重复实现收敛净减约 80 行，1 处日键口径缺陷需定方向 |
| 合计 | 12 | ≈ 1,430（其中 ~1,210 可直接删） |

**Top3**
1. **`LegacyFlow.tsx` 已彻底下线，但 e2e 编排脚本还在驱动它**：`codegraph callers` = 0，`grep -rn "from ['\"][^'\"]*LegacyFlow"` = 0；而 `apps/admin-web/e2e/workbench-legacy.helper.ts:15-20` 仍 `expect(getByTestId('workbench-legacy-toggle')).toBeVisible()` + 按已被删除的 goal 占位符判态 → `scripts/verify-hardening-browser.sh:293`、`scripts/fullstack-verify-workbench.sh:262` 现在必然超时红（B-10）。
2. **「为测试而活」的组件簇**：`RecentFailuresCard` / `DashboardOnboardingSection` / `AvgDurationCard` 均无生产 importer，真实语义已迁到 `components/dashboard/sections/DashboardAnalysisGrid.tsx:80/84` 与 `sections/DashboardQuickLinks.tsx:52/59`；其中 `DashboardOnboardingSection` 只剩一句**无效 `vi.mock`**（A-2 / A-3 / B-8）。
3. **`audit-design-tokens.mjs`（apps/admin-web/scripts/，415 行，已删除）曾是零调用孤儿**：排除表 `:111-114` 引用的 4 个 CSS 全部**已不存在**，`--fix` 与阴影审计从未实现，且无任何 package.json / CI / Makefile 入口（A-7）。

---

## 并发实现状态（审计期间工作树漂移，必须与报告一起读）

本报告开工时工作树干净；**12:48–12:52 有并行实现切片在同一工作树落下改动**（`23 files changed, 30 insertions(+), 836 deletions(-)`），落点与本报告 A 档完全重合。为避免「报告让人删已删的文件」，逐条对账：

| 编号 | 目标 | 现状（盘面实测） | 证据 |
|---|---|---|---|
| A-1 | `LegacyFlow.tsx` | **已删除** | `test -e` → DELETED；`git status` 记 `D` |
| A-2 | `AvgDurationCard.tsx` + `KpiSummary.avgDurationMs` | **已删除 + 字段已移除** | `git diff KpiRow.tsx` 显示 `-  avgDurationMs?: number;` |
| A-3 | `DashboardOnboardingSection.tsx` + 死 `vi.mock` | **已删除 + mock 已移除** | `git diff dashboard-consistency-cross-page.test.tsx` 删 11 行 |
| A-4 | `ExecutiveCockpitSection.tsx` | **已删除** | DELETED |
| A-5 | `EmptyState.tsx` / `useDeviceType.ts` / `feedback/index.ts` / `assets/react.svg` | **已删除** | 四项均 DELETED |
| A-6 | 7 个 i18n 孤儿键 | **已清除（zh+en 各 7 行）** | `git diff locales/zh.ts` 删 `onboarding.complete.*`、`workbench.field.goal/params`、`workbench.goal/params.placeholder`、`workbench.preview.action` |
| A-7 | `audit-design-tokens.mjs`（原 apps/admin-web/scripts/，已删除） | **已完成**（本轮删除；非 docs 引用 0 命中） | GONE |
| B-8 | `RecentFailuresCard.tsx` + 2 用例 | **已完成（2026-12-02）** | DELETED（组件 118 行 + 2 例；页面级同语义断言承接） |
| B-9 | `CostPostureCard.tsx` | **已完成（2026-12-02）** | DELETED（79 行 + 3 例；dualBasis 语义由 `costReasonLabel` 纯函数与 ActivationStatsPage 三例承接） |
| B-10 | e2e `workbench-legacy.helper.ts` + 3 spec | **待做**（且因 A-1 已删，**当前必红**） | helper PRESENT，spec 未改 |
| C-11 | `.env.example` 3 个死键 | **已完成（2026-12-02）** | 删除 `PULL_STALL_TIMEOUT_MS`/`EXECUTOR_TASK_SANDBOX`（executor-node）+ `VITE_APP_TITLE`（admin-web）；`check-env-drift` 0 |
| C-12 | 重复实现簇 | **已完成（2026-12-02）** | D1 状态文案收敛（模块补 waiting_approval，删 rail 私有副本）；D2 CLI 7 份着色 → `ui.ts statusColor` 单一表；D3 parity 测试运行时 import 真实函数；D4 日键统一 UTC（两侧 + 跨零点用例） |

**给集成者的两条硬提醒**：
1. **A-1 已删但 B-10 未做** ⇒ 此刻 `scripts/verify-hardening-browser.sh` 与 `scripts/fullstack-verify-workbench.sh` 指向的 UI 入口已不存在，这两个脚本必然是红；`e2e/legacy/e2e-release-chain-fullstack.spec.js` 经 `scripts/e2e-full.sh` 挂在 CI `e2e-full` job 上，需确认该 job 当前是「已知红」还是「该同步删/改」。
2. 本报告**未**对上述已落地的删除执行任何验证（未跑 tsc/vitest）；`836 deletions` 的行为等价性由实施切片自己举证，本报告只提供删前证据。

---

## A. 安全删除（无生产引用，删后不牵连活引用）

### A-1 · 死文件 · `LegacyFlow.tsx`（本仓路径已删除，151 行）

- **CodeGraph**：`codegraph callers LegacyFlow` → `Callers of "LegacyFlow" (0)`；`codegraph impact LegacyFlow -d 2` → 仅自身符号。
- **引用证据**：
  - `grep -rn "LegacyFlow" apps/admin-web/src --include=*.ts --include=*.tsx` → 4 命中，3 在自身（`:28` / `:63` / `:70`），第 4 处 `pages/WorkbenchPage.tsx:3` 是**注释**：「旧版草稿/预览确认双轨（LegacyFlow / planCard / draftCard / 下部折叠区）已下线」。
  - `grep -rn "from ['\"][^'\"]*LegacyFlow" apps packages` → **0 命中**（无 import，含懒加载形态）。
  - 反向证据：`grep -rn "workbench-legacy-toggle" apps/admin-web/src` → 仅 2 命中，且都是 `expect(...).toBeNull()`（`__tests__/bizcard-main-path.test.tsx:115`、`__tests__/diagwb-workbench-main-path.test.tsx:249`）——测试本身在断言该 UI **已消失**。
- **方案**：整文件删除。同目录兄弟文件对它的 import 计数为 0（`format` 0 / `session-status` 5 / `stream` 3 / `types-public` 17 / `types` 25 / `WorkbenchCenter` 2 / `WorkbenchShell` 2），删后无悬空 import。
- **风险**：低。唯一连带是 e2e（B-10），**必须同批处理**：只删组件不改 e2e，等于把「红」从「断言已下线元素」换成「找不到已删约定」，两次红没有意义。
- **验证**：`cd apps/admin-web && npx tsc -b`；`npx vitest run src/__tests__/bizcard-main-path.test.tsx src/__tests__/diagwb-workbench-main-path.test.tsx`。

### A-2 · 死文件 + 死字段 · `components/dashboard/AvgDurationCard.tsx`（63 行）

- **CodeGraph**：`codegraph callers AvgDurationCard` → `(0)`。
- **引用证据**：`grep -rn "AvgDurationCard" apps packages scripts design-system` → 3 命中，全在自身（`:11` / `:24` / `:30`）；`docs/design/dashboard-contract.md:263` 上一轮已判「63 行，无任何 importer，纯死代码」。
- **连带死字段**：`components/dashboard/KpiRow.tsx:26` 的 `KpiSummary.avgDurationMs?: number`，`grep -n "avgDurationMs" src/components/dashboard/KpiRow.tsx` → 仅 `:26` 一条，零读取。
  - **别误删**：`src/api/metrics.ts:11`、`src/api/execution-reports.ts:21` 的 `avgDurationMs` 是**后端契约字段**，必须保留。
- **方案**：删文件 + 删 `KpiRow.tsx:26` 该可选字段（`DashboardPage.tsx:197` 传入的 summary 仍可携带该字段，不影响收敛）。
- **风险**：低。若未来把「平均时长」接回 KPI 区，`dashboard.avgDuration` / `dashboard.avgHint` 两条词条**先别删**（见 A-6）。
- **验证**：`npx tsc -b`（漏改的消费者会立刻报错）；`npx vitest run src/__tests__/dashboard-positioning.test.tsx src/__tests__/dashboard-role-cards.test.tsx`。

### A-3 · 死文件 + 无效 `vi.mock` · `components/onboarding/DashboardOnboardingSection.tsx`（69 行）

- **CodeGraph**：`codegraph callers DashboardOnboardingSection` → `(0)`。
- **引用证据**：`grep -rn "DashboardOnboardingSection" apps/admin-web/src` → 4 命中，3 在自身；唯一外部命中是 `__tests__/dashboard-consistency-cross-page.test.tsx:75` 的 `vi.mock(...)`（`:74-84`，11 行）。
- **无效 mock 判据**：该测试 `:14` 只 import `DashboardPage`；DashboardPage 的 onboarding 消费方是 `components/dashboard/DashboardEmptyGuide.tsx:19 → onboarding/OnboardingGuideCard`，被 mock 的模块**不在依赖图内**。它伪造的 `quick-tasks` / `quick-executions` testid，真实来源已是 `components/dashboard/sections/DashboardQuickLinks.tsx:52`、`:59`（真实 `<Link>`），故 `:211`、`:219` 的断言照旧成立。
- **方案**：删组件文件 + 删 `dashboard-consistency-cross-page.test.tsx:74-84`（含注释）。
- **风险**：低（「删 mock 后仍绿」属**静态推断**，前提是同一 testid 不会有两处来源——mock 目标不进图，已排除）。
- **验证**：`npx vitest run src/__tests__/dashboard-consistency-cross-page.test.tsx`。

### A-4 · 死文件（被 V5 取代的重复实现）· `ExecutiveCockpitSection.tsx`（已删除，56 行）

- **引用证据**：`grep -rn "ExecutiveCockpitSection" apps/admin-web/src` → **1 命中，即 `:25` 自身导出**。
- **取代关系**：它也渲染 `data-testid="boss-cockpit"`（`:29`），但该 testid 的真实来源是 `components/dashboard/DashboardCockpitSection.tsx:33`；`__tests__/boss-cockpit.test.tsx:5` 自述契约范围是「**DashboardPage.tsx**」，`:31` 也只 import DashboardPage。
- **方案**：删文件。头注 `:22-23` 提到的 `TtfvCard` 全仓已无文件（`find apps/admin-web/src -name '*Ttfv*'` → 空），注释本身也已过期。
- **风险**：低。连带：`utils/cost-reason-label.ts:3-6` 的「保留理由」注释与本条 + B-9 一同失效，需刷新（否则下轮又被当「在用」）。
- **验证**：`npx vitest run src/__tests__/boss-cockpit.test.tsx src/__tests__/dashboard-role-cards.test.tsx src/__tests__/dashboard-positioning.test.tsx`。

### A-5 · 零引用簇 · `components/EmptyState.tsx`(178) + `hooks/useDeviceType.ts`(251) + `components/feedback/index.ts`(12) + `src/assets/react.svg`(1)

- **引用证据（逐个 import 形态，非名字匹配）**：
  - `grep -rn --include=*.ts --include=*.tsx -E "from ['\"][^'\"]*EmptyState['\"]" apps/admin-web/src` → **0 命中**（非 import 的唯一命中是 `components/feedback/ErrorState.tsx:9` 的一句注释）。
  - `grep -rn --include=*.ts --include=*.tsx -E "from ['\"][^'\"]*useDeviceType['\"]" apps/admin-web/src` → **0 命中**。
  - `grep -rn --include=*.ts --include=*.tsx -E "from '\.\./(components/)?feedback'" apps/admin-web/src` → **0 命中**（barrel 的 5 个 re-export 全靠 `components/feedback/*` 直接路径被消费）。
  - `grep -rn "react.svg" apps/admin-web --include=*.ts --include=*.tsx --include=*.html --include=*.json` → **0 命中**（Vite 脚手架残留）。
- **替代关系**：`hooks/useIsMobile.ts` 是在用轻量实现（`useDeviceType.ts:134` 自述「比 useDeviceType 更轻量」），`__tests__/artifacts-page.test.tsx:14` 消费的是它。
- **方案**：四者一并删除。`EmptyState.tsx:4` 是 `feedback.css` 的一处 import 入口，但该 CSS 另有 `StateBlock.tsx:2`、`ErrorState.tsx:2`、`Skeleton.tsx:2`、`LoadingState.tsx:4`、`feedback/index.ts:1` 引用，样式不丢。
- **风险**：低。`public/robots.txt` 之类 public 资源不在此列（不经 import 图，按 public 语义存活）。
- **验证**：`npx tsc -b`；`npx vitest run src/__tests__/state-error-localization.test.tsx`。

### A-6 · 死配置（守卫未覆盖）· i18n 孤儿键 7 条

- **守卫边界实测**：`apps/admin-web/package.json` 的 `lint:i18n` = `i18n-scan.mjs --selftest/--check`（扫**硬编码中文**）+ `i18n-key-check.mjs`（扫 `zh`/`en` **缺键**）。两者都**没有**「已定义但零引用」的反向判据：`grep -n "unused\|orphan\|未使用\|孤儿" apps/admin-web/scripts/i18n-scan.mjs apps/admin-web/scripts/i18n-key-check.mjs` → 只命中 `N-04 基线陈旧反向检查`（查的是**基线条目**陈旧，不是词条未被使用）。
  - 实跑 `node scripts/i18n-key-check.mjs --json` → `{"usedCount":4114,"zhCount":5096,"enCount":5096,"missingBoth":[],"missingZh":[],"missingEn":[]}`：缺键 0，孤儿不判。
- **本次锁定的零引用键**（逐键 `grep -rn "t('<key>'" apps/admin-web/src --include=*.ts --include=*.tsx`，排除待删文件自身命中；`DashboardPage` 在 `dynamicCallFiles` 内，另验 `grep -n "t(\`" src/pages/DashboardPage.tsx` → 0，排除动态取键）：

| 键 | 唯一使用方（待删） | 其它源文件命中 |
|---|---|---|
| `onboarding.complete.title` | A-3 `DashboardOnboardingSection` | 0 |
| `onboarding.complete.subtitle` | A-3 | 0 |
| `workbench.field.goal` | A-1 `LegacyFlow` | 0 |
| `workbench.field.params` | A-1 | 0 |
| `workbench.goal.placeholder` | A-1（`LegacyFlow.tsx:77`） | 0 |
| `workbench.params.placeholder` | A-1 | 0 |
| `workbench.preview.action` | A-1 | 0 |

- **方案**：随 A-1 / A-3 一并删 `src/locales/zh.ts` 与 `src/locales/en.ts` 各 7 行（共 14 行）。**刻意保留** `dashboard.avgDuration` / `dashboard.avgHint`（A-2 后同样是孤儿，但「平均时长」是可能回滚的指标）。
- **风险**：低，`lint:i18n` 的 `--selftest` 会兜住「判据被改坏」。
- **验证**：`cd apps/admin-web && npm run lint:i18n`。
- **守卫缺口建议（不在本次改动范围）**：给 `i18n-key-check.mjs` 加第 ④ 条「静态键集 − 词条集」反向差集，并把 `dynamicCallFiles` 内的命名空间按前缀白名单放行；否则孤儿键只能靠审计轮人肉回收。

### A-7 · 死脚本 · `audit-design-tokens.mjs`（已删除，415 行）

- **存在性（先纠正上一轮交接的口径）**：文件**不在** `scripts/`，而在 `apps/admin-web/scripts/`——`ls -l scripts/audit-design-tokens.mjs` → `No such file`；`ls -l apps/admin-web/scripts/audit-design-tokens.mjs` → `-rwxrwxr-x 13106`（415 行，Nov 30 14:54）。上一轮 `docs/AGENT_HANDOFF.md:112` 已把路径改对。
- **引用了 4 个已删 CSS**（`:111-114`，`find apps/admin-web/src -name <f>.css` 全部空）：`visual-refresh.css`、`interaction-states.css`（`:245` 又引一次）、`responsive-enhancement.css`、`color-system-fix.css`；同表 `:109 tokens.ts`、`:110 index.css` 仍存在。
- **零调用证据**：`grep -rn "audit-design-tokens" --include=*.json --include=*.yml --include=*.mjs --include=*.md .`（排除 node_modules / 本报告）→ 唯一命中是 `docs/AGENT_HANDOFF.md:112`；`.github/`、`Makefile`、`deploy.sh`、9 份 `package.json` → **0 命中**。
- **自身还有两处未实现**：`DESIGN_TOKENS`（`:21-74`）全文件仅定义处一次命中；`PATTERNS.shadow` 从未使用 ⇒ `findings.shadows` 恒 0（`:350`）却照样打印；`:407` 提示 `npm run audit:tokens -- --fix`，但 9 份 package.json **无此 script**，脚本也**无 `process.argv` 处理** ⇒ `--fix` 结构上不可能生效。
- **方案**：删脚本。**别跑它**——`:396` 会写 `apps/admin-web/design-token-audit-report.json`（会产生未跟踪文件，破坏「工作区干净」前置）。
- **风险**：低（无消费方）。若想保留「设计令牌漂移」能力，应重写为基于现存 `styles/acf-tokens.css` + `acf-base.css` 的版本，而不是修这份引用已删文件的旧脚本。
- **验证**：`grep -rn "audit-design-tokens\|audit:tokens" --include=*.json --include=*.yml . --exclude-dir=node_modules` → 预期 0 命中；`git status --porcelain` 应无新增。

---

## B. 需改测试（组件/入口已死，但测试仍挂载它；先搬断言再删）

### B-8 · `components/dashboard/RecentFailuresCard.tsx`（118 行）+ 2 个「为测试而活」用例

- **CodeGraph**：`codegraph callers RecentFailuresCard` → 唯一 caller 是 `__tests__/notification-bell-error-state.test.tsx:156` 的 `renderCard`。
- **引用证据**：`grep -rn "RecentFailuresCard" apps/admin-web/src` → 5 命中：1 自身 + `notification-bell-error-state.test.tsx:19`（import）、`:162`（挂载）、`:200`（describe 标题）。
- **重复实现证据**：同一套 testid 已在生产路径重建——`components/dashboard/sections/DashboardAnalysisGrid.tsx:80`（`recent-failures-read-failed`）、`:84`（`recent-failures-empty`），头注 `:5-16` 自述「从 DashboardPage **外提**……三态判据逐字保留」；`DashboardPage.tsx:360-361` 把 `failLoading/failError` 传给它。
- **该测试该不该删（按用例拆，别整文件删）**：
  - `:201-208`「读失败 → danger 文案在场」、`:210-217`「读到空数组 → 真·空态」→ 走 `renderCard()` 直接挂载死组件，**断言的是已下线 UI，属「为测试而活」，应删**。
  - `:219-239`「读失败后点 Dashboard 重试」→ 走 `renderDashboard()` 真路径，**必须保留**（该文件唯一有价值的用例）。
  - 连带删：`:19` import、`:156-169` `renderCard` helper（删完上面两例后无调用方）。
- **覆盖不丢的旁证**：页面级同语义断言已存在——`__tests__/dashboard-scheduler-read-failure.test.tsx:215-229`、`__tests__/ui16-batch4-error-state.test.tsx:216-221`。
- **风险**：中低（属**测试面收缩**，需在 PR 描述里显式说明「删 2 例、留 1 例，页面级三态仍有 2 处断言」）。
- **验证**：`npx vitest run src/__tests__/notification-bell-error-state.test.tsx`（预期 2 passed）；`npx vitest run src/__tests__/dashboard-scheduler-read-failure.test.tsx src/__tests__/ui16-batch4-error-state.test.tsx`。

### B-9 · `components/dashboard/CostPostureCard.tsx`（79 行）+ 过期保留理由

- **引用证据**：`grep -rn "CostPostureCard" apps/admin-web/src` → 7 命中，**生产 import 0**：`__tests__/cost-reason-i18n.test.tsx:12`（import）、`:88`（挂载）、`:137`（describe）；其余是 `utils/cost-reason-label.ts:3/5`、`layouts/ExecutiveCockpitSection.tsx:22`、`__tests__/dashboard-role-cards.test.tsx:6`、`__tests__/boss-cockpit.test.tsx:15` 的注释。
- **保留理由已被事实推翻**：`utils/cost-reason-label.ts:5-6` 称「组件文件因**用量页**与驾驶舱测试仍需标缺语义而保留」；但用量页消费的是已抽到 utils 的 `costReasonLabel` 映射，驾驶舱明确不再渲染本组件 → 映射要留、组件可走。
- **方案**：删组件；`cost-reason-i18n.test.tsx:137` 的 describe 改为只覆盖 `costReasonLabel()` 纯函数（映射断言原样保留），并刷新 `cost-reason-label.ts:3-6` 头注。
- **风险**：**中**——该测试是 `costReasonLabel` 的唯一断言载体，**必须先搬断言再删组件**，不能连测试一起丢。
- **验证**：`npx vitest run src/__tests__/cost-reason-i18n.test.tsx`。

### B-10 · 死测试入口 · `apps/admin-web/e2e/workbench-legacy.helper.ts`（25 行）+ 3 份 spec 的死调用

- **问题**：helper 的 `openLegacyFlow()` 先 `expect(page.getByTestId('workbench-legacy-toggle')).toBeVisible()`（`:15-16`），再按占位符 `例如：每周汇总项目状态并生成报告` 判展开态（`:20`）。而：
  - `grep -rn "workbench-legacy-toggle" apps/admin-web/src` → **0 个生产命中**（只有两处测试断言它 `toBeNull()`）；
  - `grep -rn "workbench.goal.placeholder" apps/admin-web/src` → 唯一使用方是待删的 `LegacyFlow.tsx:77`；
  - `pages/WorkbenchPage.tsx` 全文无 `LegacyFlow` 引用（A-1）。
  → 该 helper **必然超时失败**：测试还在驱动已下线 UI。
- **受影响 spec（均 import 该 helper）**：`e2e/hardening-browser.spec.ts:19`（`:220`/`:296`/`:364` 调用）、`e2e/workbench-session-fullstack.spec.ts:17`（`:198`）、`e2e/legacy/e2e-release-chain-fullstack.spec.js:26`（`:247`）。
- **谁在跑**：`apps/admin-web/playwright.config.ts:9` 的 `testIgnore: '**/legacy/**'` 把 legacy 排除；legacy 由根 `playwright.e2e.config.js:15` 精确圈定，经 `scripts/e2e-full.sh` 在 CI `e2e-full` / `e2e-full-windows` 执行；另两份由 `scripts/verify-hardening-browser.sh:293`、`scripts/fullstack-verify-workbench.sh:262` 手动编排（**非 CI**）。
- **方案（三选一，取决于产品是否保留 Advanced 入口）**：
  1. 不回归 → 删 helper + 三份 spec 中的 `openLegacyFlow(...)` 调用及依赖它的填充步骤；
  2. 只是换了挂载位置 → 修定位器（换成新入口真实 testid），**不要**只调超时；
  3. CI 仍跑 legacy 三份 → 必须先做 1 或 2，否则 `e2e-full` 是常红状态（本轮未跑浏览器，**存疑**）。
- **风险**：中。不确定性集中在「产品是否保留 Advanced 入口」，需前端 owner 一句话确认。
- **验证**：`bash scripts/verify-hardening-browser.sh`、`bash scripts/fullstack-verify-workbench.sh`（浏览器级 L4）；CI 看 `e2e-full` job。

---

## C. 需产品确认

### C-11 · 死配置 · `.env.example` 里 3 个「文档有、代码永不读」的键（其中 1 个值差 2.7 倍）

- **证据（逐键 0 命中）**：

| 键 | 文档定义处 | `process.env.<KEY>` / `import.meta.env.<KEY>` 命中 | 代码实际行为 |
|---|---|---|---|
| `PULL_STALL_TIMEOUT_MS` | `apps/executor-node/.env.example:149`（`=120000`） | `grep -rn "process.env.PULL_STALL_TIMEOUT_MS" apps packages scripts` → **0 行** | `apps/executor-node/src/pull.ts:144` 硬编码 `const PULL_STALL_TIMEOUT_MS = 45_000`（`:395` 使用）——**文档 120s、实际 45s，差 2.7 倍** |
| `EXECUTOR_TASK_SANDBOX` | `apps/executor-node/.env.example:144`（`=none`） | `grep -rn "process.env.EXECUTOR_TASK_SANDBOX" apps packages scripts` → **0 行** | `apps/executor-node/src/config.ts:471` 读的是 **`process.env.TASK_SANDBOX`** ⇒ 按文档设 `EXECUTOR_TASK_SANDBOX=bwrap` **静默无效**（沙箱不生效，且无告警） |
| `VITE_APP_TITLE` | `apps/admin-web/.env.example:27`（`=AutoCodeFlow`） | `grep -rn "VITE_APP_TITLE" apps/admin-web/src` → **0 行** | 无消费者；`apps/admin-web/index.html:36` 标题写死 |

- **根因（可写进治理建议）**：`scripts/check-env-drift.mjs:6-10` 只断言「**代码消费面 ⊆ .env.example**」，反向不判 ⇒「文档里定义、代码永不读」这一类结构上不可能红。
- **方案**：
  - `PULL_STALL_TIMEOUT_MS`：**二选一**——把 `pull.ts:144` 改为读 env（保留 45_000 为默认值，文档改 45000 并写清语义），或从 `.env.example:149` 删除该行。
  - `EXECUTOR_TASK_SANDBOX`：把 `.env.example:144` 的键名改为 `TASK_SANDBOX`（**这是当前的静默失效点，优先级最高**）。
  - `VITE_APP_TITLE`：删行，或让 `index.html` 经 `%VITE_APP_TITLE%` 注入。
- **风险**：`EXECUTOR_TASK_SANDBOX` 属**安全配置**：改名后原本「以为开了 bwrap」的部署会真正启用沙箱（`config.ts:640` 注明执行路径只认 `bwrap`，缺 binary 是 fail-closed）——上线前需确认目标机器有 bubblewrap，否则会从「静默无沙箱」变成「任务直接失败」。
- **验证**：`node scripts/check-env-drift.mjs`（现有正向判据仍绿）+ 对改名后执行器做一次真实 `TASK_SANDBOX=bwrap` 启动冒烟（`apps/executor-node` 有 `prepare-failure-reason.spec.ts:243-267` 覆盖 bwrap fail-closed 文案）。

### C-12 · 重复实现簇（4 组，其中 1 组是口径缺陷）

**D1 会话状态文案：模块 + 同一目录私有副本，且已漂移**
- 两份：正统 `components/workbench/statusLabel.ts:13` `sessionStatusLabel`（同文件 `toolStatusLabel:37`、`approvalStatusLabel:57`）；私有副本 `components/workbench/WorkbenchSessionRail.tsx:48` `statusLabel`，被 `:151`、`:229` 消费。
- 消费者旁证：`grep -rn "sessionStatusLabel\|toolStatusLabel\|approvalStatusLabel" apps/admin-web/src` → 模块外 9 命中（`WorkbenchTimeline.tsx:27/158/210/354`、`inspector/InspectorFacts.tsx:25/157`、`WorkbenchSessionPanel.tsx:20`、`__tests__/webux-turnaround-i18n.test.ts:10-30`）⇒ 模块是事实标准。
- 差异两处：① rail 多 `case 'waiting_approval'`（`:58`）→ `workbench.approval.status.pending`，模块**没有**该分支；② 兜底不同——模块 `default → t('statusLabel.status.unknown', {status})`（`statusLabel.ts:32`），rail `default → status`（`:61`，回显英文原值）。
- 收敛：模块补 `waiting_approval` 分支，删 rail `:48-61` 改 import；副作用是 rail 的未知状态从「英文原值」变为本地化兜底（**有意修正，PR 里点名**）。风险低。

**D2 CLI 状态着色：7 份实现 / 同一状态不同颜色**
- 例：`packages/acf-cli/src/commands/tasks.ts:125`（`running → chalk.cyan`，`:129`）vs `commands/approval.ts:104`（`running → chalk.green`，`:105`）；`stopped` 在 approval 判 red（`:106`）、在 `apps.ts:137` 判 gray。其余 5 份：`apps.ts:135`、`deploy.ts:43`、`executors.ts:45`、`agent.ts:75`、`sop.ts:96`。
- 消费者：各命令自己的表格（`tasks.ts:190/218/345/525…`、`approval.ts:191/220/263`、`apps.ts:160`、`deploy.ts:96`、`executors.ts:129/160`、`agent.ts:58`、`sop.ts:54`）。
- 收敛：`packages/acf-cli/src/ui.ts`（已是 CLI 唯一终端层）导出 `statusColor(kind, status)` + 一张 kind→status→color 表。**需产品定色板**（同一 `running` 到底 cyan 还是 green），故归本档。

**D3「实际在跑」换算：两份，靠手抄快照表防漂移**
- `packages/acf-cli/src/commands/executors.ts:82` `actualRunningCount()` vs `apps/admin-web/src/utils/executor-metrics.ts:23` `resolveRunningCount()`。
- 差异（**刻意**、已写进注释）：`reservedSlots` 为 `null/undefined` 时 CLI 返 `null`（无从算起），web 回落 `occupied`（`executor-metrics.ts:28`）；其余分支同口径。
- **真实缺陷**：`packages/acf-cli/src/__tests__/executors-metric-parity.test.ts:146` 把 web 侧 import **注释掉**，期望表是手工冻结快照 ⇒ web 改规则**不会红**，漂移检测形同虚设。
- 收敛：CLI 侧改为「null 语义显式化」（返回 `{running, basis}`），或在 parity 测试中恢复 import、用真实函数生成期望值。

**D4 日键 `YYYY-MM-DD`：一份 UTC、一份本机时区（口径缺陷，风险最高）**
- `apps/admin-api/src/modules/task/log-retention/log-partition.util.ts:28` → `toISOString().slice(0,10)`（**UTC**）
- `apps/executor-node/src/file-logger.ts:25-30` → `getFullYear/getMonth/getDate`（**本机**）
- 后果：东八区 00:30 的同一瞬间，node 日志分片落在 **D+1**、admin 日志分区落在 **D**，保留清理与分片切换相差一天；`log-retention/` 目录**无 spec**，UTC 口径零测试。
- 收敛：两处统一为显式时区参数（建议 UTC 为存储口径、展示层再转本地），并补一条跨零点用例。**需确认**：历史分区名是否已落库/落盘（改名会影响清理范围），故归本档。

---

## 存疑 / 不计入 12 条

1. **`styles/console-v4.css`（129 行）——死文件还是漏了 import？**
   - 「死」的证据：`grep -rn "import .*console-v4\|@import.*console-v4\|require(.*console-v4" apps/admin-web/src apps/admin-web/index.html` → **0 命中**；`grep -rn "console-v4" apps/admin-web/src` → 5 命中，4 处是注释（`styles/dashboard-v2.css:4`、`styles/workbench-v5.css:6`、`:69`、`styles/workbench-v2.css:1`），1 处自身 `:9`。
   - 「不能当纯遗留删」的证据：它定义的类仍在活代码里用（`v4-workspace` 8 命中、`v4-col` 6 命中，见 `pages/workbench/WorkbenchShell.tsx`）；`.v4-col`（flex/column/gap/min-width）与 `.v4-workspace` 三栏 `240px 1fr 300px` **全仓仅此文件定义**，其它 CSS 只有 `.cxwb-center-scroll.v4-col-scroll` 这类双类覆盖；`styles/workbench-v5.css:69` 的注释直接假定它已加载（「为了压过 console-v4.css 的 .v4-workspace 默认列定义」）。
   - 结论：**漏 import 的样式债**，两条路互斥（删 = 接受栅格消失；补 import = 改现有栅格），单测测不出。
   - 验证（浏览器级）：`npx playwright test --config=playwright.workbench.config.ts`，对照三栏在 ≥1280 / <1280 / <819 三档列宽。
2. **`pages/workbench/workbench-helpers.test.ts` 文件名与内容不符**：所暗示的模块不存在（`ls src/pages/workbench/workbench-helpers.*` → 只有自身），但内容 import 的是活模块 `./stream` / `./format`，vitest `include` 会照常执行 → **非死代码**，仅建议改名 `stream-format.test.ts`；其头注「Not run by this slice」与 vitest 配置矛盾，属过期注释。
3. **`scripts/**` 里 26 个无机器入口的脚本**：`report-sibling-implementations.mjs`、`metrics-health-collect.mjs`、`verify-config.cjs`、`north-star-api-reconcile.mjs`、`gui-x11-s2-xvfb-verify.mjs`、`smoke-round16.mjs`、`stop-isolated.sh` 等——多数有 `docs/` 或 `deploy/` 说明（`deploy/gost/PROBE.md:35` 引 `probe-acf-tunnel.sh`），属**手工运维工具**而非死代码；未逐个人肉确认，故不计入。A-7 的 `audit-design-tokens.mjs` 之所以单列，是因为它同时命中「零入口 + 引用已删文件 + 功能未实现」三条。

## 附：本轮明确排除的假阳性（避免下轮重复劳动）

1. **`apps/admin-web/node_modules/.vitest-cache/`**：上一版编译产物，`grep "LegacyFlow"` 命中 6+ 行（含已不存在的测试名）。检索必须排除，否则「死代码」结论会被自己推翻。
2. **`src/pages/*.tsx` 的 basename 检索**：全部经 `router-pages.tsx` 的 `lazy(() => import('./pages/XxxPage'))` 装载，只匹配 `from '…'` 会误报「仅测试引用」。
3. **`ShortcutHelpModal` / `GlueEditor` / `CommandPalette`**：同样 `import()` 懒加载（`layouts/MainLayout.tsx:44/48-49`、`TaskDetailPage.tsx:121`、`components/task-form/TaskFormGlueSection.tsx:18`），非死代码。
4. **`package.json` 脚本入口**：9 份 package.json 的 `scripts` 逐条（cd 感知）做文件存在性判定 → **0 条指向缺失文件**；`bundle:executor` 指 `apps/executor-desktop/scripts/bundle-executor.sh`（存在）。「死脚本」全部集中在 `scripts/**` 与 `apps/admin-web/scripts/**` 里**未被任何 package.json / CI / Makefile / compose 接线**的文件（名单见存疑 3）。
5. **admin-web 的 `*Redesign.css` / `*.bak` / `*.backup` / `*.old` / `legacy*.css`**：`find` 全空；`styles/` 的 token 层是 `acf-tokens.css` + `acf-base.css`（`main.tsx:17-18` 显式 import，5 / 2 处引用），**不存在**重复 token 层。
6. **尺寸棘轮**：`grep -c "<basename>" scripts/source-size-baseline.json` 对全部待删文件为 0，`check:size-caps` 无陈旧条目风险。
7. **`design-system/`**：`grep -rn "AvgDurationCard\|DashboardOnboardingSection\|LegacyFlow\|CostPostureCard\|ExecutiveCockpitSection" design-system/` → 0 命中，无预览面残留。

## 未执行 / 边界

- 未跑 `tsc -b`、`vitest`、`playwright`（只读取证要求不落盘；`tsc -b` 会写 `.tsbuildinfo`）。「删后仍绿」均为**静态推断**，最高验收级别 = **静态探查**。
- 未覆盖：`apps/executor-desktop` 渲染层与 `executor-python` 的死文件、`packages/*` 导出面（除 acf-cli）、`design-system/*` 未被 app 消费的组件（只 grep 了上述 5 个符号）。

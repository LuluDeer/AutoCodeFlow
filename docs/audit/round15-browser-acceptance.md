# Round 15 · task-59：docs-screenshots / ux-walkthrough 浏览器级验收补齐

- **分支/HEAD**：`develop` / `66666b6e`；执行人 owner-quality-3；只读 + 只写测试/报告，**未改生产代码**
- **结论**：R14 卡住的「本机缺 Chromium」已解除，两个脚本均**真跑通过（exit 0）**；最高证据级别 = **浏览器/真机（第 4 级）**。真机跑出 **1 个 P0 级真缺陷**（全站 antd 弹层不可用，见 §4），另有 1 个走查夹具缺口（非产品缺陷，§6）。

## 1. 环境事实

| 项 | 事实 |
|---|---|
| 系统 | macOS arm64；Node v26.x |
| 系统浏览器 | Google Chrome **158.0.8127.108**（`/Applications/Google Chrome.app`，Safari 亦在，但 Playwright 不驱动） |
| Playwright | **1.65.1**（`apps/admin-web/node_modules`，`playwright-core`） |
| 初始 ms-playwright 缓存 | **不存在**（`~/Library/Caches/ms-playwright/` 无此目录）→ 即 R14 的 `chromium_headless_shell-1255` 报错根因 |
| 本轮补装 | `./node_modules/.bin/playwright install chromium` + `playwright install chromium-headless-shell`，**成功** |
| 补装后浏览器 | Chromium **159.0.8154.6**（`chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app`） |
| 磁盘占用 | chromium-1255 **377M** + chromium_headless_shell-1255 **206M** + ffmpeg-1013 2.9M = **586M** |
| 网络事实 | `cdn.playwright.dev` 可达但慢（约 0.55MB/s，192MB 主包约 6 分钟）；`storage.googleapis.com` 可达。首次安装因上次残留 `.dirlock` 挂在 0 字节，`rm -rf ~/Library/Caches/ms-playwright/__dirlock` 后正常 |
| 后端 | 本机 Docker `infra-postgres-1`(5432 healthy) + `infra-redis-1`(6379 healthy)；admin-api 的**构建产物服务**（编译后的 bundle 直接运行，非源码直跑）起在 **:3105**（`DB_HOST=127.0.0.1 REDIS_HOST=127.0.0.1` 覆盖 .env 的容器主机名） |

## 2. 跑了什么

### 2.1 `docs-screenshots.mjs` — 真跑（真 admin-api + 真 PG + 真 Chromium）

```bash
# 依赖：vite dev :5176（/api 代理到 :3105）+ admin-api :3105 + demo-seed
node scripts/docs-screenshots.mjs --base-url http://127.0.0.1:5176 --password "$INITIAL_ADMIN_PASSWORD" --out /tmp/docs-shots-test
# ✔ 完成：26 张 → /tmp/docs-shots-test    EXIT=0
```
- 脚本自身判据全部通过：每张 **1760×1100**（PNG IHDR 实测）、26/26 语言×页面组合无缺、单张最大 229KB < 350KB 上限。
- 关键输出（节选）：`✔ zh/dashboard 1760×1100 194KB` … `✔ en/notifications 1760×1100 130KB`，共 26 行 ✔，无 warning/skip。
- 数据前置：`scripts/demo-seed.mjs` 播种成功（3 tasks / 3 SOPs，`ACF_SEED_SUMMARY {"tasks":3,"sops":3}`）。**副作用说明**：本机 `autoflow` 库因此新增 3 个 demo- 前缀任务与 3 条 demo-sop- 前缀 SOP（数据，非代码）。

### 2.2 `ux-walkthrough.mjs` — 真跑（真 Chromium + `page.route` 夹具，无后端）

```bash
WALKTHROUGH_CHROME_PATH="$HOME/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing" \
WALKTHROUGH_BASE_URL=http://localhost:5176 node scripts/ux-walkthrough.mjs
# [ux-walkthrough] report written to .../test-results/ux-walkthrough/report.md    EXIT=0
```
- 覆盖：37 页 × 3 视口（375×812 / 600×900 / 1280×800）= 111 次访问 + 12 交互 × 2 视口 + 暗色 37×2 + 暗色交互 3。
- 报告断言（`report.md` 总览）：`≤600px 横向溢出页：无`；`疑似空白页(body<40 字符)：无`；`console 错误/pageerror 页：app-detail@375/600/1280`（404 端点见 §6，夹具缺口）；`交互态 A 级发现：task-detail@375(1 项)` ← 即 §4 真缺陷。
- **未覆盖**：ux-walkthrough 全程 `page.route('**/api/**')` 夹具供数，**不证明后端真跑**（真后端由 §2.1 docs-screenshots 覆盖）。

## 3. 产物清单

| 路径 | 数量 | 体积 | 说明 |
|---|---|---|---|
| `apps/admin-web/test-results/…/ux-walkthrough/*.png` | **212** | **17.3MB** | 375px 静止 37 + 600px 37 + 1280px 37 + 交互 `*-open` 24 + 暗色 `*-dark` 77（含 3 张 `*-open-dark`） |
| `apps/admin-web/test-results/…/ux-walkthrough/report.md` | 1 | 50KB | 逐页明细 + 交互态表 + 暗色表 |
| `apps/admin-web/test-results/…/round15-docs-screenshots/*.png` | **26**（13+13） | **3.7MB** | 全部 1760×1100，92–229KB/张 |
| `apps/admin-web/test-results/…/round15-evidence/dropdown-broken.png` | 1 | — | §4 缺陷证据（点「更多」无菜单） |
| `apps/admin-web/test-results/…/round15-evidence/dropdown-with-transition-property-fix.png` | 1 | — | 同一操作 + 候选修复后的对照（菜单正常出现） |

`ls -la` 节选（zh 目录 13 张，全部 1760×1100）：
```text
-rw-r--r--  94252  applications.png      -rw-r--r-- 183425  audit.png
-rw-r--r-- 198543  dashboard.png         -rw-r--r-- 106622  demo-template-run.png
-rw-r--r-- 234649  execution-detail.png  -rw-r--r-- 112251  executions.png
-rw-r--r-- 212637  executor-detail.png   -rw-r--r-- 141737  executors.png
-rw-r--r-- 138082  notifications.png     -rw-r--r-- 119297  sops.png
-rw-r--r-- 131023  task-detail.png       -rw-r--r-- 158990  task-templates.png
-rw-r--r-- 120423  tasks.png
```
> 产物均在根 `.gitignore` 的 `test-results/` 下（`git check-ignore` 已确认），不入库；docs-screenshots 用 `--out` 重定向，**未覆盖** `docs/assets/screenshots/` 的已入库图片。

## 4. 真缺陷（真浏览器跑出来的，低级别发现不了）

**P0｜全站 antd 弹层（Dropdown / Select / Popover / Tooltip / DatePicker）全部错位到屏幕外，用户点开即不可见、不可点。**

- **文件:行**：`apps/admin-web/src/styles/acf-base.css:61-66`
  ```css
  *, *::before, *::after {
    transition-duration: var(--acf-dur-normal) !important;   /* 220ms，!important */
    transition-timing-function: var(--acf-ease) !important;
  }
  ```
  未限定 `transition-property`（默认 `all`），于是 `left/top/inset` 也带 220ms 过渡。`@rc-component/trigger` 的 `useAlign.onAlign()` 会把弹层 `style.left/top` 先置 0 再**同帧**读 `getBoundingClientRect()` 量尺寸；过渡让测量读到旧位置（`-1000vw/-1000vh`），算出的偏移被写回，弹层永久停在 `inset: -8000px …`。
- **触发条件**：任何 antd 弹层。实测点位：任务详情页「更多」菜单（`/tasks/t-1001`）、列表页筛选 Select（`/tasks`）、顶栏项目选择器。**375/600/1280 三个视口、headed 与 headless、dev 与 production build 全部复现**，重复 8 次/视口全部失败（375 与 1280 各 8/8，非抖动）。
- **证据**：`.ant-dropdown` 的 `getBoundingClientRect().y = -8000/-8120`，`elementFromPoint` 为 null → 菜单实际未渲染到视口内；`ux-walkthrough` 报告 `task-detail@375` 报 `waiting for locator('[data-testid="version-history"]')` 超时（元素在 -8017px）。
- **反证**：仅给 `*` 补 `transition-property: background-color, border-color, color, box-shadow, opacity, transform !important;` 后，同一操作弹层 `y=189`，菜单正常出现（截图 `round15-evidence/dropdown-with-transition-property-fix.png`）。用最小 antd 复现页单独注入该 `*` 规则即复现 `-8000px`，不注入则 `y=44` → 排除应用其余代码。
- **旁证**：`@media (prefers-reduced-motion: reduce)`（`acf-motion.css:92-105`）把 `transition-property` 置 `none`，该模式下弹层正常（`y=189`）——即「开了减弱动效的用户反而正常」，进一步锁定就是这条全局 transition。
- **建议修法**：`acf-base.css:61-66` 的 `*` 规则补 `transition-property` 白名单（如上）；或把 `left/top/inset/width/height` 排除。**不要**用 `transition: none` 一刀切（会杀掉抽屉/弹窗动效）。改后需回归 `ux-walkthrough` 的 `task-detail@375` + 列表页任一 Select。
- **优先级**：**P0**（全站筛选/菜单/项目切换不可用；`<Select>` 在 `src/pages`+`src/components` 共 93 处）。
- **责任边界**：该规则在 `647ef57f`（2026-12-01 样式层单链接线）引入，属**产品代码**；本轮按要求未改。

## 5. 按 AGENTS §4.4 定级

| 脚本 | 定级 | 依据 | 不能证明什么 |
|---|---|---|---|
| `docs-screenshots` | **第 4 级 浏览器/真机** | 真 Chromium 159 + 真 admin-api(:3105) + 真 PG/Redis，产物 26 张已落盘并逐张校验 1760×1100 | 前端为 **vite dev**（非 production 构建）；未验证截图内容语义（只验尺寸/数量/体积） |
| `ux-walkthrough` | **第 4 级 浏览器/真机（渲染层真实，传输层夹具）** | 真 Chromium 159 渲染 37 页 × 3 视口 + 12 交互 + 暗色，212 张截图 + 报告 | `page.route` 供数，**不证明后端真跑**；暗色「人工目检」小节仍待人工补 `dark-notes.md` |

> 补充：为排除「dev server 特有」，另用 `vite build`（跳过 `tsc -b`：`src/__tests__/i18n-source-guard.test.ts:32` 对 `scripts/lib/strip-comments.mjs` 缺类型声明，是**既有**构建阻塞，非本轮引入）+ `vite preview :4176` 验证 §4 缺陷在**生产构建产物**中同样复现（`y=-8000`），故该缺陷不是 dev-only。

## 6. 未覆盖项

1. **`app-detail` 的 404**：`GET /app-deployments/applications/app-2001/events` —— 该端点后端**真实存在**（`app-deployment.controller.ts:182`），是 `ux-walkthrough.mjs` 的 ROUTES 夹具缺口，**非产品缺陷**；console error 仅此一页。
2. `docs-screenshots` 未校验图像**内容语义**（是否白屏/错版）；本报告仅人工抽看 `zh/dashboard`、`en/task-detail`、`zh/applications` 三张为正常页面。
3. `ux-walkthrough` 暗色「白底残留」只做自动辅助扫描，「人工目检」小节为空（脚本设计如此）。
4. 未跑 CI 权威 e2e 套件（`playwright.config.ts` 的 testDir）；本轮只跑两个脚本。
5. `npm run build`（含 `tsc -b`）**当前在 HEAD 就是红的**（上述 i18n 测试类型错），属既有问题，未修。

## 7. 下次要在 CI 上补什么

1. **镜像预装浏览器**：CI job 固定 `npx playwright install --with-deps chromium chromium-headless-shell`（或缓存 `~/.cache/ms-playwright`，本机实测 586MB），并把版本钉到 `@playwright/test` 同版，避免「CI 有网才装」的抖动。
2. **docs-screenshots 进 CI**：`demo.sh` 起隔离栈（PG/Redis/admin-api/admin-web）+ `demo-seed` + `docs-screenshots --out <artifact>`，断言 26 张 / 1760×1100 / ≤350KB，产物作为 CI artifact 上传（当前只在本机跑，且默认会写 `docs/assets/`）。
3. **ux-walkthrough 进 CI**：`npm run dev` 后台 + `WALKTHROUGH_BASE_URL` 指向它，**不加** `WALKTHROUGH_CHROME_PATH`（走 `chromium.executablePath()`），断言 exit 0 且 report.md 无 `A 级发现`（本轮正是该断言会红——`task-detail@375`）。
4. **给 §4 加静态守卫**：CI 加一条「`*` 上的 `transition-duration` 必须同时声明 `transition-property` 且不含 `left/top/inset`」的 CSS 检查，否则同类回归还会重现（jsdom 与现有单测都发现不了）。
5. **推荐纳入冒烟**：在 `docs-screenshots` 或 ux 脚本里加一条极小的「打开任一 antd Select 并断言 `.ant-select-dropdown` 的 y>0」检查——这是本轮唯一挡住 P0 的断言，成本极低。

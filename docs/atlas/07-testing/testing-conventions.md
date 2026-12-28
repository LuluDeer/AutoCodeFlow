# 测试约定
> 所属: docs/atlas/07-testing · 最后核对: 2026-12-28 · 对应代码: 各应用 jest/vitest/pytest 配置、package.json（根）、Makefile、scripts/check.mjs、scripts/ui-audit/

## 命名约定（全仓一致，均已核实）

| 后缀 | 框架 | 用在哪 |
|---|---|---|
| `*.spec.ts` | Jest | admin-api / executor-node 单测（`testRegex: ".*\\.spec\\.ts$"`） |
| `*.e2e-spec.ts` | Jest（独立配置） | admin-api 集成 e2e（`test/jest-e2e.json`，正则 `.e2e-spec.ts$`） |
| `*.test.ts` / `*.test.tsx` | vitest | admin-web（jsdom）、acf-cli、mcp-server（`include: ['src/**/*.test.ts']`） |
| `test_*.py` | pytest | executor-python、autoflow-sdk、四个 python lib、registry-pypi |
| `*.selftest.ts` | 自研断言 | executor-desktop 主进程自测（`src/main/`，tsc 编译后跑） |
| `*.selftest.mjs` / `*.selftest.sh` | 自研断言 | scripts/ 工具自检、executor-desktop 渲染层 `src/renderer/**/*.selftest.*` 与 `tests/*.selftest.mjs`，全过退出码 0 |
| `e2e-*.spec.js` | Playwright | 根级全链（`testMatch: '**/e2e-*.spec.js'`，四份 legacy spec 共 52 例） |
| `*.spec.js`（`e2e/` 目录） | Playwright | desktop 冒烟（`e2e/desktop-smoke.spec.js` 8 例，独立配置）与 `apps/admin-web/e2e/*.spec.ts` 页面走查（`playwright.config.ts`，testDir `./e2e`） |

命名示例（照抄即可）：

- `apps/admin-api/src/modules/task/__tests__/task.service.spec.ts`
- `apps/admin-api/test/tasks.e2e-spec.ts`
- `apps/admin-web/src/__tests__/task-form-page.test.tsx`
- `apps/executor-node/src/routes/execute.spec.ts`
- `apps/executor-python/tests/test_registration.py`
- `apps/executor-desktop/src/main/updater.selftest.ts`
- `apps/executor-desktop/tests/local-workspace-tools.selftest.mjs`、`scripts/load-test.selftest.mjs`、`apps/admin-web/e2e/legacy/e2e-full.spec.js`（根级全链入口，52 例）

## 与 Makefile / dev.sh 的关系

- `make test` / `make lint` / `make typecheck` **全部委托**根 package.json（`npm run test:unit` 等），Makefile 不维护命令清单（ARCH-20）。
- `make check`（`scripts/check.mjs`）是日常改动后的增量验收门：`codegraph sync` → 受影响包 typecheck → 改动文件 eslint → 相邻单测（`executor-desktop` 渲染层改动补跑 `test:renderer`）。
- `make ui-audit` / `make ui-audit-selftest` / `make ui-audit-diff` 是前端视觉/几何布局验收入口（真 Chromium 25 维探针，双端 186 例基线），不在 `make check` 内，涉及页面布局/样式时必须单独跑。
- `dev.sh` 只负责起开发环境（infra、install、迁移、4 服务），**不含任何测试步骤**——验证永远显式跑。
- `scripts/ci-local.sh` 可在本地一条命令复刻 ci.yml 全部 job（远端无凭证时的等价物）。

## 组织约定

- **admin-api**：模块内就近 `src/modules/<mod>/__tests__/`（`__tests__` 下 1387 个 spec，含同目录共 1420 个）；集成 e2e 集中在 `test/`（127 个 `*.e2e-spec.ts` + `helpers/app.helper.ts`）；大型夹具放 spec 旁子目录（如 `application/__tests__/deploy-fixture/manifest.json`）。
- **admin-web**：常用断言集中在 `src/__tests__/`（694 个文件），新能力允许就近 `__tests__/` 或与源码同目录（合计 810 个）；公共 fixture 放 `src/__tests__/`（如 `ThemeToggleFixture.tsx`）。
- **executor-node**：spec 与被测源码同目录或同域子目录（`routes/`、`__tests__/`、`lib/`、`middleware/`，全 `src/` 共 114 个）。
- **executor-python**：`tests/` 平铺 97 个 `test_*.py` + `conftest.py`（autouse 的 event loop 清理 fixture）；覆盖率配置在 `.coveragerc`（`omit = tests/*`）。
- **executor-desktop**：自测文件与被测代码同目录（`src/main/**/*.selftest.ts` 139 个 + `src/renderer/**/*.selftest.*` + `tests/*.selftest.mjs`），无独立单测框架。
- **packages**：每包独立测试套件与配置（acf-cli/mcp-server 用独立 `vitest.config.ts`，node-sdk 用 package.json jest 键），互不共享 node_modules（无 workspace hoisting，ARCH-20）。
- **新增测试放哪**（速判）：后端业务 → 模块 `__tests__`；前端 → `src/__tests__` 或就近 `__tests__`；契约相关 → 消费 contract-fixtures 向量而非另造样例；跨服务/真机 → 并入根 e2e 或 scripts 真机自测并在 [VERIFY-MATRIX](../../VERIFY-MATRIX.md) 登记；页面布局/样式 → 在 `scripts/ui-audit/` 的页面清单中登记并跑 `make ui-audit`。

## mock 纪律

1. **越往上越真**：单测允许 mock 模块边界（axios、typeorm repository）；集成 e2e bootstrap 完整 AppModule + 真 PG/Redis（`createTestApp()`）；根级 e2e 与 scripts 真机门禁一律真实进程，**不依赖 .env**（`scripts/e2e-full.sh` 头注明文：测试专用值显式传入）。
2. **不给安全纪律开后门**：SSRF 守卫（`assertSafeHttpUrl`）回环地址直接拒绝、**无测试开关**——arch31-outbox 自测因此改用 DB 级并发而非走 HTTP 回调面（脚本头注为证）。需要回环目标的全链测试走 `EXECUTOR_ALLOW_PRIVATE_NETWORK=true` 显式配置，而不是给守卫加豁免。
3. **pytest 全量 strict**（executor-python `filterwarnings = error`）：新增警告要么修代码要么在 pytest.ini 精确豁免并注明复查条件（现有两条豁免均注明"升级后应复核回收"），禁止一刀切 ignore。
4. **e2e 防抖三件套**（改动 e2e 编排时不得破坏）：每次全新空库、节流放大（`LOGIN_THROTTLE_LIMIT/THROTTLE_LIMIT=10000`）、回调密钥两端显式同值（`EXECUTION_CALLBACK_SECRET`）。
5. **生成物入库 + CI diff 防漂移**：openapi.json、api-types.ts、desktop ncc bundle 均为"产物入库"，改动后必须重新生成并提交，CI 用 git diff 拦截（`api-types-drift` / `desktop-bundle-drift` job）。
6. **自测脚本写头注**：scripts/ 下每个 selftest 都在头注说明"为什么必须真机跑 / 为什么用这种并发形态"，新增脚本沿用此格式（排查时先读头注）。

## i18n 文案标点约定（R6-P3，第 6 轮审计 P3 落点）

**口径（唯一）**：**用户可见标点只允许出现在词条值里**，`apps/admin-web/src/**` 的 JSX / 字符串里
不得出现中文标点 `：（）【】，。、；！？　`。zh 侧用全角，en 侧用半角 + 该语言应有的空格
（`：`→`: `、`（）`→`() `、`、`→`, `、`；`→`; `）。语言无关的排版符号（`—` em dash、`…` 省略号、
`·` 中点）不在此列——它们在 en 里同样正确。

按「key 是否被复用」分两种落法（都属同一口径，不要引入第三种）：

| 场景 | 做法 | 例 |
|---|---|---|
| key 只在该「标签 + 标点」语境出现 | 直接把标点并进词条值 | `'execDetail.interpreter.poolDir': '池目录：'` / `'Pool directory: '` |
| key 在别处被复用（表头/表单标签，**不带**标点） | 加 `<key>_colon` 变体，值里带本语言标点；**不改基词条**、不复制上下文不同的 key | `agents.col.tool`（表头 `工具`）+ `agents.col.tool_colon`（详情 `工具：`/`Tool: `） |
| 列表分隔符（`join(...)`） | 用共享词条 `common.listSep.{semicolon,comma,space}` | `.join(t('common.listSep.semicolon'))` |
| 需要计数/ID 插值 | 整句进词条，用 `{{var}}` 插值 | `'taskForm.window.add': '添加维护窗口（{{current}}/{{max}}）'` |

**禁止**：`isZh ? '：' : ': '` 这类按语言在代码里取标点的写法（判断散到各处、不可测、新增
语言必漏）。它会让「标点归语言资源」这条不变量失去唯一落点。

**判据（命中即红，无基线豁免）**：`apps/admin-web/src/__tests__/i18n-punctuation-guard.test.ts`
① `t('…')` 紧邻全角标点（可跨空白/花括号/换行/`+`/引号）；② 全角标点单独成字面量
（`{'：'}`、`.join('；')`）。该测试自带「守卫有牙」用例（合成违规必须被抓、合规写法必须放过），
手工反证：把任一处改回 `{t('agents.col.tool')}：` 立即红。

> 为什么放在测试而不是 `apps/admin-web/scripts/i18n-scan.mjs`：后者只认 CJK **汉字**，全角标点不是汉字、
> 也不影响键的存在性，故既有的两道 i18n 守卫（硬编码中文扫描 / 缺键检查）结构上都看不见这个
> 缺陷形态——它只在英文界面可见。详见该测试文件头注。

## 改动后必跑（最小回归集）

| 改动类型 | 必跑 | 可选/兜底 |
|---|---|---|
| 任意代码改动（首选） | `make check`（`codegraph sync` → 受影响包 typecheck → 改动文件 eslint → 相邻单测；Markdown 改动同时查文档结构/样式） | 跨多包/不确定影响面 → `make check --all` 或整套：`npm run test:unit` + `npm run typecheck:all` |
| admin-api 某模块 | `make check` / `npm run test:api` | 改了 controller/DTO → `npm run test:e2e -- --runInBand`；改了 DTO → `openapi:export` + `gen:api-types` |
| 数据库迁移 | 空库 `migration:run` ×2（第二次须 no-op）+ `node scripts/check-migrations.mjs` + `node scripts/check-migration-symmetry.mjs` | 枚举/索引漂移 `check-enum-drift.mjs` / `check-index-drift.mjs`；CI `admin-api-migrations` job 全套；月度含 revert 演练 |
| executor-node | `cd apps/executor-node && npm run lint && npm run build && npx jest` | 覆盖率门 `npm test -- --coverage`（78/62/80/80）；全链改动 → `bash scripts/e2e-full.sh` |
| executor-python | `npm run test:python`（自带 `--cov --cov-fail-under=86`） | 回调/注册语义 → 真机项对照 [VERIFY-MATRIX](../../VERIFY-MATRIX.md) |
| admin-web | `npm run test:web` + `npm run typecheck` + `npm run build` | 改页面/布局/样式/响应式 → `make ui-audit TARGET=web PAGES=<页> FAIL_ON=err`（必要时 `make ui-audit-selftest` 与 `make ui-audit-diff`）；改词条 → `make i18n-units` / `make check-i18n-units` |
| 客户端四包（cli/mcp/双 SDK） | 对应包测试（契约面向量会联动） | admin-api 信封改动 → 四端全跑 + `npm run test:unit` |
| scripts/ 下工具 | 对应 `*.selftest.*`（见 [contract-and-selftest](contract-and-selftest.md) 清单） | 真机门禁脚本按其头注跑 live 形态 |
| 桌面端 | `cd apps/executor-desktop && npm run test:main && npm run test:renderer`（144 步 + 67 步） | 改了主进程/IPC → `npm run test:e2e` 冒烟 8 例 |
| nginx/反代配置 | `npm run test:nginx-sse` | 见 [nginx-and-reverse-proxy](../06-infra/nginx-and-reverse-proxy.md) |
| 不确定影响面 | `npm run test:unit` + `npm run typecheck:all` | 终极兜底 `bash scripts/e2e-full.sh`（52 例）；`make test`（委托 `npm run test:unit`，ARCH-20） |

## 常见场景 → 先读哪篇

| 你要做什么 | 先读 |
|---|---|
| 改 admin-api 某模块，想知道现有测试覆盖了什么 | [admin-api-testing](admin-api-testing.md) + 模块文档（[01-apps/admin-api/modules/](../01-apps/admin-api/README.md)） |
| 改前端页面/组件 | [frontend-testing](frontend-testing.md) + [admin-web README](../01-apps/admin-web/README.md) |
| 改执行器（node/python/desktop） | [executors-testing](executors-testing.md) + 对应执行器文档 |
| 改信封/DTO/API 契约 | [contract-and-selftest](contract-and-selftest.md) + [rest-api](../05-interfaces/rest-api.md) |
| 排查/新增全链场景 | [e2e-testing](e2e-testing.md) + [task-lifecycle](../04-flows/task-lifecycle.md) |
| 发版前最终验证 | 真机矩阵 [VERIFY-MATRIX](../../VERIFY-MATRIX.md) + [06-infra/deployment-and-ci](../06-infra/deployment-and-ci.md) |

## 已知覆盖薄弱点（如实记录，2026-12-28 复核）

- **admin-api**：coverage 统计显式排除 `main.ts`、`app.module.ts`、`data-source.ts`、`config/configuration.ts`、`http-exception.filter.ts`、`shutdown-guard.util.ts`、`migrations/**`——装配与生灭路径无单测，靠迁移 job 与 e2e 兜底。门槛是防倒退地板（**branches 70 / functions 76 / lines 87 / statements 86**），不保证均衡；新增条件分支最易触线。
- **executor-node**：已配置覆盖率地板（statements 78 / branches 62 / functions 80 / lines 80）且 CI `executor-node-test` 显式 `--coverage` 判定；`lint:node` 已接入 eslint（`apps/executor-node/eslint.config.js`），CI 侧 `npm run lint` 已运行，并由 `scripts/check-lint-gates.mjs` 守卫「每个子项目都有 lint 门」。
- **admin-web**：vitest 已接入 `ci.yml`（PR 4 分片 `admin-web-test`；develop push/手动 4 片合并覆盖率门 `admin-web-coverage`，阈值 statements 64 / branches 56 / functions 59 / lines 66）；jsdom 仍有局限（真实布局/遮挡/对比度/窄屏由 25 维 `make ui-audit` 与根 e2e 兜底）。
- **executor-python**：源码侧覆盖率地板 **86%**（pytest.ini `--cov-fail-under=86`，`.coveragerc` 已把 `tests/*` 排除出分母）。
- **e2e 覆盖**：admin-api 集成 e2e 已扩至 127 个 `*.e2e-spec.ts`（覆盖认证、审批、数字员工、个人节点、成本口径、审计与迁移真库等）；根级全链仍是 **52 例**（legacy 四份 spec：48 + 1 + 2 + 1），审批/RBAC/SSRF/私服/pull 派发/token 轮换有红线用例，其余域按 UI 走查粒度，清单见 [e2e-testing](e2e-testing.md)。CI `e2e-full` step 名仍写 `48-case`，只是首份 spec 的数，四份合计 52。
- **桌面端**：无 jest/vitest 单元框架，全部为自研自测脚本（`test:main` 144 步 + `test:renderer` 67 步）与 **8 例** Electron 冒烟（`desktop-e2e-smoke` 随每次 develop push 运行）；`test:desktop` 已计入根 `test:unit`。
- **真机门禁**：arch31 三件套、nginx-sse、qa05、private-registry:live 等仍为本地/真机轮跑，真正的回归拦截依赖人工按 [VERIFY-MATRIX](../../VERIFY-MATRIX.md) 执行；`make ui-audit` 为本地/验收轮工具（不在 CI 内）。
- **文档口径**：本目录各篇数字按配置文件与实际 spec 声明静态复核；实跑用例数（parametrize/pytest 展开、jest 运行期）以最近一次 CI 输出为准。发现实际数字与文档不符时，按 [仓库维护规则](../README.md) 以代码为准并回改文档。

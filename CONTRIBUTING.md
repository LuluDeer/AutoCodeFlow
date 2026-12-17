# Contributing / 参与贡献

<p><a href="#english"><b>English</b></a> · <a href="#中文"><b>中文</b></a></p>

> **Audience / 受众**: Open-source contributors filing issues, improving docs, or submitting PRs to AutoCodeFlow / 计划向 AutoCodeFlow 提交问题反馈、文档改进或代码 PR 的开源贡献者。
> **Status / 状态**: Stable / 稳定 · **Last checked / 最后核对**: 2026-12-17
> Development setup, branching & commit conventions, dual-domain licensing, local verification, and PR workflow / 开发环境搭建、分支与提交规范、分域许可条款、本地验证命令及 PR 协作流程。

---

## English

### 1. Before You Start

Use the right entry point for your contribution to avoid rework:

| Scenario | Recommended Path |
|---|---|
| Confirmed bug or new feature | Open an issue using the template to align on scope and design before writing code |
| Typos, comments, doc fixes, or small self-contained fixes | Open a PR directly |
| Usage questions, configuration advice, or open-ended design ideas | Start a thread in [GitHub Discussions](https://github.com/LuluDeer/AutoCodeFlow/discussions) |
| Security vulnerability | **Do not open a public issue** — report privately via [SECURITY.md](SECURITY.md) |

New to the project? Browse the [Docs Hub](docs/README.md) to understand the architecture layers, then follow the [Development Guide](docs/development.md) to configure your local debugging environment.

### 2. Environment Setup

#### Runtime & Toolchain Requirements

| Tool | Version | Notes |
|---|---|---|
| Node.js | `>=24` | Declared in root `package.json`; `npm@11.19.0` is recommended |
| Python | `3.12` + `uv` | Used by the Python executor and helper libraries; the install script falls back to `venv` and `pip` if `uv` is not installed |
| Docker & Docker Compose | Compose `>=2.24.3` | Runs local PostgreSQL 16 and Redis 7 infrastructure |

> The root `package.json` intentionally **disables workspace dependency hoisting**—each app and shared package manages its own lockfile and dependency directory. Do not switch package managers (such as `pnpm` or `yarn`) or install application dependencies at the repository root.

#### Quick Local Stack Startup

```bash
git clone https://github.com/LuluDeer/AutoCodeFlow.git
cd AutoCodeFlow
cp .env.example .env           # Fill in required local environment variables per comments
make install                   # Install core control-plane and executor dependencies
make dev                       # Start PostgreSQL/Redis, run DB migrations, and launch dev services
```

Additional notes:

- `make install` covers `apps/admin-api`, `apps/admin-web`, `apps/executor-node`, and `apps/executor-python`. If your changes touch the desktop executor (`apps/executor-desktop`) or shared packages (`packages/*`), run `npm ci` or install Python dependencies inside that package directory.
- Run `make db-migrate` to apply database migrations on their own. For multi-terminal debugging and troubleshooting, see the [Development Guide](docs/development.md).
- The platform mainline and its companion SDK / CLI / MCP packages release in lockstep (source of truth: `version.txt` and [GitHub Releases](https://github.com/LuluDeer/AutoCodeFlow/releases)). The desktop executor and Python task helper libraries each follow independent release tracks.

### 3. Branching & Commit Guidelines

#### Branching Model

- `main`: Stable release branch with linear history, updated only by the release process.
- `develop`: Daily integration branch. Create working branches from `develop` and target `develop` with your PRs.

Recommended branch naming:

```text
feat/<short-topic>      New feature
fix/<short-topic>       Bug fix
docs/<short-topic>      Documentation-only change
refactor/<short-topic>  Refactoring (no behavior change)
test/<short-topic>      Test additions or fixes
chore/<short-topic>     Build, dependency, or tooling maintenance
```

#### Commit Messages (Conventional Commits)

Follow Conventional Commits (`<type>(<scope>): <concise summary>`; omit `scope` for cross-cutting changes). Both English and Chinese summaries are welcome.

```text
fix(executor): avoid dropping buffered logs when callback token expires

Previously, an expired callback token caused the entire buffered log batch
to be discarded. Refresh state first and retry delivery instead.
```

- Common `type`s: `feat`, `fix`, `docs`, `refactor`, `test`, `perf`, `chore`, `ci`.
- Common `scope`s: `admin-api`, `admin-web`, `executor-node`, `executor-python`, `executor-desktop`, `sdk`, `cli`, `mcp`, `docs`.
- Use the body to explain motivation and impact boundaries; keep each commit focused on a single concern for easier review and rollback.

#### Developer Certificate of Origin (DCO)

Every commit must include a `Signed-off-by` line certifying that you have the right to contribute the work under the applicable license for that directory, per the [Developer Certificate of Origin 1.1](https://developercertificate.org/):

```bash
# Append Signed-off-by to a commit automatically
git commit -s

# Retroactively sign off unmerged commits on your branch
git rebase --exec 'git commit --amend --no-edit -s' develop
```

Commits missing a `Signed-off-by` line will be asked to sign off before merge.

### 4. Dual-Domain Licensing

AutoCodeFlow applies component-scoped open-source licensing:

| License Domain | Scope |
|---|---|
| **AGPL-3.0-only** (root [`LICENSE`](LICENSE)) | Control plane (`apps/admin-api`, `apps/admin-web`), executors (`apps/executor-node`, `apps/executor-python`, `apps/executor-desktop`), private registries (`apps/registry-npm`, `apps/registry-pypi`), docs site (`packages/docs-site`), and repository root |
| **MIT** (`LICENSE` inside each package) | Shared integration & task-script packages: `@autocodeflow/sdk` (`packages/autocodeflow-node-sdk`), `autoflow-sdk` (`packages/autoflow-sdk`), `@autocodeflow/cli` (`packages/acf-cli`), `autocodeflow-mcp-server` (`packages/mcp-server`), Python task helper libraries (`packages/autocodeflow-ai`, `packages/autocodeflow-db`, `packages/autocodeflow-http`, `packages/autocodeflow-notify`), plus protocol contracts & test fixtures (`packages/executor-protocol`, `packages/contract-fixtures`) |

By submitting changes to any directory, you agree to release them under that directory's license. **Do not copy source code directly across license domains**; if you need to share capabilities across boundaries, open an issue to align with maintainers first. See [`docs/LICENSE-EXCEPTIONS.md`](docs/LICENSE-EXCEPTIONS.md) for MIT package independence notes and review criteria.

### 5. Code & Architecture Conventions

| Area | Key Conventions | Reference |
|---|---|---|
| Control-plane backend (`apps/admin-api`) | Modular NestJS layers; validate inputs with DTOs and `class-validator`; throw structured business error codes | [Development Guide](docs/development.md) |
| Control-plane frontend (`apps/admin-web`) | React function components and Hooks; style with Ant Design tokens; place UI copy in i18n resource bundles | [Admin Web Structure](docs/atlas/01-apps/admin-web/README.md) |
| Executors (`apps/executor-*`) | Follow the cross-platform executor protocol contract; when editing `apps/executor-node`, rebuild the embedded desktop bundle in the same commit | [Executor Contract](docs/atlas/01-apps/executor-contract.md) |
| Database migrations (`apps/admin-api/src/migrations`) | Manage all schema changes via migrations with unique timestamps registered in the migration index | [Migrations Guide](docs/atlas/03-data/migrations.md) |
| Public API & types | Update [API Reference](docs/api-reference.md) and regenerate OpenAPI / frontend types when changing external endpoints | [API Reference](docs/api-reference.md) |
| Environment variables | Register new settings in `apps/admin-api/src/config/configuration.ts`, `.env.example`, and the configuration docs | [Env Vars Reference](docs/atlas/06-infra/env-vars.md) |

If your change affects authentication, task scheduling, data models, the executor protocol, or the release pipeline, read the [Architecture Decision Records](docs/adr/README.md) first. When departing from an existing trade-off, explain your rationale in the PR and add a new ADR if needed.

### 6. Development & Local Verification

#### Common Verification Commands

```bash
npm run test:unit        # Run full-repo unit tests (or per-module: test:api / test:web / test:node / test:python)
npm run test:quick       # Run JS/TS tests affected by current git changes
npm run test:docs        # Run doc consistency checks (links, orphans, structure, paths, anchors, style, CLI flags & examples)
npm run typecheck:all    # Run full-repo TypeScript type checking
npm run lint:all         # Run full-repo linting
npm run ci:preflight     # Pre-push gate combining repo consistency guards and full type checking
```

**Tests only grow**: include regression tests with bug fixes and unit coverage with new features. See [Testing Overview](docs/atlas/07-testing/README.md) for test tiers and consistency-check authoring guidelines.

#### Troubleshooting Common CI Failures

PRs automatically run build, test, contract-drift, documentation, and security checks. Common failure causes:

| Check | Common Cause |
|---|---|
| Unit & build checks (e.g., `admin-api-test`, `admin-web-build`, `executor-python-test`) | Failing unit test, TypeScript error, or frontend build failure |
| `api-types-drift` | Backend DTO or endpoint changed without regenerating OpenAPI and frontend type definitions |
| `check-migrations` | Migration timestamp conflict, missing index registration, or `npm run test:docs` link/style failures |
| `desktop-bundle-drift` | `apps/executor-node` source changed without rebuilding the embedded desktop bundle |
| `secret-scan` / `npm-audit` / `pip-audit` | Suspected credential committed, or an unreviewed vulnerability introduced in dependencies |

### 7. Documentation Guidelines

When changes affect external behavior, configuration, CLI flags, APIs, or deployment, update the corresponding docs in the same PR:

- Follow [`docs/DOCS-STYLE.md`](docs/DOCS-STYLE.md) for doc layering, header metadata, version conventions, screenshots, and archiving.
- Add an entry link in [`docs/README.md`](docs/README.md) for every new user-facing doc to avoid orphan pages.
- Place one-off investigations, reports, or historical retrospectives in `docs/archive/` rather than the repository root.
- Run `npm run test:docs` before pushing to confirm all doc checks pass.

### 8. Pull Request Workflow

1. Branch off the latest `develop`, implement and verify your changes, and ensure every commit includes `Signed-off-by`.
2. Push your branch and open a Pull Request targeting `develop` (never directly against `main`).
3. Fill out the PR template completely, including the commands you ran and their results under Testing & Verification.
4. Wait for all CI checks to pass; use the table above to diagnose and fix any failures.
5. Respond to review feedback promptly and delete your merged feature branch afterward.

`main` keeps a linear history and blocks force-pushes. Regular changes merged into `develop` are released by maintainers following the [Release Process](docs/atlas/08-workflows/release-process.md).

### 9. Code of Conduct

Participating in AutoCodeFlow means agreeing to follow [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md). If you encounter harassment or unacceptable behavior, contact the maintainers through the private channels listed there.

---

## 中文

### 一、开始之前

不同参与场景建议优先走对应入口，减少返工：

| 场景 | 建议做法 |
|---|---|
| 明确的缺陷或新功能 | 先按模板新建 Issue 对齐需求与方案，再开始编码 |
| 错别字、注释、文档修正或小范围修复 | 可直接创建 PR |
| 使用咨询、配置探讨或方案不确定 | 在 [GitHub Discussions](https://github.com/LuluDeer/AutoCodeFlow/discussions) 发起讨论 |
| 安全漏洞 | **请勿提交公开 Issue**，按 [SECURITY.md](SECURITY.md) 私密上报 |

首次参与项目建议先浏览 [文档中心](docs/README.md) 了解架构分层，再按 [开发指南](docs/development.md) 完成本地调试环境配置。

### 二、环境准备

#### 运行时与工具链要求

| 工具 | 版本要求 | 说明 |
|---|---|---|
| Node.js | `>=24` | 根 `package.json` 已声明引擎约束，配套推荐 `npm@11.19.0` |
| Python | `3.12` + `uv` | 用于 Python 执行器与辅助库；未安装 `uv` 时安装脚本会自动回退到 `venv` 与 `pip` |
| Docker & Docker Compose | Compose `>=2.24.3` | 用于拉起本地 PostgreSQL 16 与 Redis 7 基础设施 |

> 仓库根 `package.json` 刻意**不启用 workspace 依赖提升**，各应用与共享包独立维护各自的锁文件与依赖目录。请勿在仓库根目录切换包管理器（如 `pnpm` / `yarn`）或在根目录安装业务依赖。

#### 快速启动本地栈

```bash
git clone https://github.com/LuluDeer/AutoCodeFlow.git
cd AutoCodeFlow
cp .env.example .env           # 按注释填写本地必填环境变量
make install                   # 安装控制面与执行器核心依赖
make dev                       # 启动 PG/Redis、执行数据库迁移并拉起开发服务
```

补充说明：

- `make install` 覆盖 `apps/admin-api`、`apps/admin-web`、`apps/executor-node` 与 `apps/executor-python`。如果改动涉及桌面执行器（`apps/executor-desktop`）或共享包（`packages/*`），请进入对应子目录执行 `npm ci` 或安装对应 Python 依赖。
- 单独执行数据库迁移可运行 `make db-migrate`；更多多终端调试与排障步骤见 [开发指南](docs/development.md)。
- 平台主线与配套 SDK / CLI / MCP 保持版本同步（事实源见 `version.txt` 与 [GitHub Releases](https://github.com/LuluDeer/AutoCodeFlow/releases)），桌面执行器与 Python 任务辅助库组各自按独立版本线发布。

### 三、分支与提交规范

#### 分支模型

- `main`：稳定发布分支，保持线性历史，仅由发布流程合入。
- `develop`：日常开发集成分支，贡献者请从 `develop` 切出工作分支，并将 PR 目标指向 `develop`。

推荐分支命名：

```text
feat/<简短描述>       新功能
fix/<简短描述>        缺陷修复
docs/<简短描述>       纯文档修改
refactor/<简短描述>   重构（不改变外部行为）
test/<简短描述>       测试补充或修正
chore/<简短描述>      构建、依赖或工具链维护
```

#### 提交信息（Conventional Commits）

提交标题采用 Conventional Commits 风格，支持中英文摘要：`<type>(<scope>): <简洁摘要>`（跨模块时可省略 `scope`）。

```text
fix(executor): 回调令牌过期后不再整批丢弃日志

原有逻辑在回调令牌过期时会直接丢弃整个批次的缓冲日志，改为先刷新状态再重试上报。
```

- 常用 `type`：`feat`、`fix`、`docs`、`refactor`、`test`、`perf`、`chore`、`ci`。
- 常用 `scope`：`admin-api`、`admin-web`、`executor-node`、`executor-python`、`executor-desktop`、`sdk`、`cli`、`mcp`、`docs`。
- 正文优先说明变更动机与影响边界；单个提交聚焦单一主题，便于评审与回滚。

#### 开发者原创声明（DCO）

所有提交必须附带 DCO 签署行（`Signed-off-by`），表明你有权按本仓库对应目录的开源协议贡献该内容，并遵守 [Developer Certificate of Origin 1.1](https://developercertificate.org/) 条款：

```bash
# 单次提交自动附带 Signed-off-by
git commit -s

# 对尚未合入的分支历史批量补签
git rebase --exec 'git commit --amend --no-edit -s' develop
```

未附带签署行的提交在评审阶段会被要求补签后再行合入。

### 四、许可证分域

AutoCodeFlow 按组件职责实行分域开源许可：

| 许可域 | 覆盖范围 |
|---|---|
| **AGPL-3.0-only**（见根 [`LICENSE`](LICENSE)） | 控制面（`apps/admin-api`、`apps/admin-web`）、执行器（`apps/executor-node`、`apps/executor-python`、`apps/executor-desktop`）、私有制品库（`apps/registry-npm`、`apps/registry-pypi`）、文档站（`packages/docs-site`）及仓库根目录 |
| **MIT**（见各包目录内 `LICENSE`） | 面向集成与任务脚本的共享包：`@autocodeflow/sdk`（`packages/autocodeflow-node-sdk`）、`autoflow-sdk`（`packages/autoflow-sdk`）、`@autocodeflow/cli`（`packages/acf-cli`）、`autocodeflow-mcp-server`（`packages/mcp-server`）、Python 任务辅助库组（`packages/autocodeflow-ai`、`packages/autocodeflow-db`、`packages/autocodeflow-http`、`packages/autocodeflow-notify`），以及协议契约与测试夹具（`packages/executor-protocol`、`packages/contract-fixtures`） |

向任一目录提交改动，即表示你同意将该改动按该目录对应的许可证发布。**请勿跨许可域直接复制源码**；确需复用能力时，请先通过 Issue 与维护者确认归属边界。各 MIT 子包的独立性说明与复核约定见 [`docs/LICENSE-EXCEPTIONS.md`](docs/LICENSE-EXCEPTIONS.md)。

### 五、代码与架构约定

| 领域 | 关键约定 | 参考文档 |
|---|---|---|
| 控制面后端（`apps/admin-api`） | NestJS 模块化分层；入参使用 DTO 与 `class-validator` 校验；错误统一抛出结构化业务错误码 | [开发指南](docs/development.md) |
| 控制面前端（`apps/admin-web`） | React 函数组件与 Hooks；样式遵循 Ant Design token；界面文案统一走多语言资源目录 | [中台前端结构](docs/atlas/01-apps/admin-web/README.md) |
| 执行器（`apps/executor-*`） | 遵循跨端执行器协议契约；修改 `apps/executor-node` 源码时须在同一提交中重新打包桌面端内嵌产物 | [执行器协议](docs/atlas/01-apps/executor-contract.md) |
| 数据库迁移（`apps/admin-api/src/migrations`） | 表结构变更必须通过迁移管理，确保时间戳唯一并在迁移索引中登记 | [迁移机制](docs/atlas/03-data/migrations.md) |
| 公开 API 与类型 | 调整对外接口时同步更新 [API 参考](docs/api-reference.md) 与生成的 OpenAPI / 前端类型 | [API 参考](docs/api-reference.md) |
| 环境变量 | 新增配置须同步登记在 `apps/admin-api/src/config/configuration.ts`、`.env.example` 与配置文档 | [环境变量表](docs/atlas/06-infra/env-vars.md) |

如果改动涉及身份认证、任务调度、数据模型、执行器协议或发布机制，建议先阅读 [架构决策记录](docs/adr/README.md)。若新方案与既有设计取舍不同，请在 PR 中说明理由，必要时补充新的决策记录。

### 六、开发与本地验证

#### 常用验证命令

```bash
npm run test:unit        # 运行全仓单元测试（也可按模块单独跑 test:api / test:web / test:node / test:python）
npm run test:quick       # 仅运行受当前 git 变更影响的 JS/TS 测试
npm run test:docs        # 运行文档一致性检查（链接、孤儿、目录规范、路径、锚点、风格、CLI 旗标与示例）
npm run typecheck:all    # 运行全仓 TypeScript 类型检查
npm run lint:all         # 运行全仓代码风格检查
npm run ci:preflight     # 推送前综合预检（聚合仓库一致性守卫 + 全量类型检查）
```

**测试只增不减**：修复缺陷时请补充回归测试，新增能力时请附带对应单测覆盖。完整的测试分层与一致性校验脚本编写方式见 [测试体系总览](docs/atlas/07-testing/README.md)。

#### 常见 CI 失败定位

PR 提交后会自动运行构建、测试、契约漂移、文档与安全扫描等多类检查，常见失败原因如下：

| 检查项 | 常见触发原因 |
|---|---|
| 单元与构建检查（如 `admin-api-test`、`admin-web-build`、`executor-python-test`） | 单测未通过、类型错误或前端构建失败 |
| `api-types-drift` | 修改了后端 DTO 或接口但未重新生成 OpenAPI 与前端类型定义 |
| `check-migrations` | 迁移时间戳冲突、漏登记，或文档链接与格式未通过 `npm run test:docs` |
| `desktop-bundle-drift` | 修改了 `apps/executor-node` 源码但未同步重打桌面端内嵌包 |
| `secret-scan` / `npm-audit` / `pip-audit` | 提交中疑似含真实凭据，或引入了未登记复查的已知依赖漏洞 |

### 七、文档规范

当改动影响对外行为、配置项、命令行参数、API 或部署方式时，请在同一 PR 中同步更新对应文档：

- 写作分层、文首三行格式、版本号口径、截图要求与归档规则统一以 [`docs/DOCS-STYLE.md`](docs/DOCS-STYLE.md) 为准。
- 新增对外文档必须在 [`docs/README.md`](docs/README.md) 建立入口链接，避免产生无法触达的孤儿文档。
- 一次性调研、报告或历史复盘请放入 `docs/archive/`，不要直接新增在仓库根目录。
- 提交前运行 `npm run test:docs` 确认文档检查全部通过。

### 八、PR 提交流程

1. 从最新 `develop` 切出分支完成修改与自测，确认每个提交均包含 `Signed-off-by`。
2. 推送分支并向 `develop` 发起 Pull Request（不要直接指向 `main`）。
3. 完整填写 PR 模板，在「测试与验证」中给出实际执行的命令与结果摘要。
4. 等待 CI 全部通过，如有失败先对照上文排查并修正。
5. 及时响应维护者评审意见；合入后删除已合并的特性分支。

`main` 分支保持线性历史并禁止强推，常规变更合入 `develop` 后由维护者按 [发布流程](docs/atlas/08-workflows/release-process.md) 统一推进发版。

### 九、行为准则

参与 AutoCodeFlow 社区协作即代表你同意遵守 [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)。如遇骚扰或不当行为，请按该文档提供的私密渠道联系维护者。

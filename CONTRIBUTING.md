# Contributing / 参与贡献

<p><a href="#english"><b>English</b></a> · <a href="#中文"><b>中文</b></a></p>

> **Audience / 受众**: Open-source contributors filing issues, improving docs, or submitting PRs to AutoCodeFlow / 计划向 AutoCodeFlow 提交问题反馈、文档改进或代码 PR 的开源贡献者。
> **Status / 状态**: Stable / 稳定 · **Last updated / 最后更新**: 2026-12-26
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

**Docs only?** Skip the local stack. With Node.js, npm and Python 3 installed, run `npm run test:docs` at the repository root. See the [documentation guidelines](#7-documentation-guidelines) for generated files. To try the product before contributing, follow the [Quick Start](docs/quickstart.en.md).

### 2. Environment Setup

#### Runtime & Toolchain Requirements

| Tool | Version | Notes |
|---|---|---|
| Node.js + npm | Node.js `>=24` | See `engines.node` and `packageManager` in the [root manifest](package.json) |
| Python | `3.12` recommended | `make install` prefers `uv`, falling back to `venv` and `pip`. For executor tests, also install [test dependencies](apps/executor-python/requirements-dev.txt) in the executor's virtual environment |
| Bash, Make, Docker & Docker Compose | Compose `>=2.24.3` recommended | The local stack runs PostgreSQL and Redis in Docker and application processes on the host |

> The root manifest does not use workspace dependency hoisting. Use npm inside the relevant JS/TS project, not at the repository root. `npm ci` requires a lockfile; source-only packages such as `packages/workbench-ui` are consumed by the host apps.

#### Quick Local Stack Startup

```bash
git clone https://github.com/LuluDeer/AutoCodeFlow.git
cd AutoCodeFlow
git switch develop
make install
for d in . apps/admin-api apps/executor-node apps/executor-python; do
  [ -e "$d/.env" ] || [ -L "$d/.env" ] || cp "$d/.env.example" "$d/.env"
done
```

**Edit the files before starting.** The sample database credentials and database names do not match across templates. Use unique local secrets; do not commit any `.env` files.

1. In the root `.env`, set `POSTGRES_PASSWORD`. In `apps/admin-api/.env`, match `DB_USERNAME`, `DB_PASSWORD` and `DB_DATABASE` to the root `POSTGRES_USER`, `POSTGRES_PASSWORD` and `DB_DATABASE`. Use `127.0.0.1` for `DB_HOST` and `REDIS_HOST` and leave `REDIS_PASSWORD` empty for the [local infrastructure](infra/docker-compose.yml).
2. In the API file set distinct `JWT_SECRET`, `JWT_REFRESH_SECRET`, `SEC_SECRETS_KEY` and `EXECUTOR_SECRET` values (generate each separately with `openssl rand -hex 32`), plus a strong `INITIAL_ADMIN_PASSWORD`. Set the same `EXECUTOR_SECRET` in both executor files. For same-host development use `ADMIN_API_URL=http://localhost:3105` and `EXECUTOR_PULL_MODE=true` in both so the API need not push to a loopback address.
3. Run `make dev` in a trusted development environment. It applies migrations before starting the API, Web and both executors. The Python executor listens on all interfaces. Check `curl -fsS http://127.0.0.1:3105/api/health/ready` from another terminal. On a fresh database sign in to the [local UI](http://localhost:5176) as `admin` with your initial password.
4. Press `Ctrl-C` to stop application processes and run `make infra-down` to stop the containers without deleting their data.

`make install` does not install desktop or shared package dependencies. Follow the [Development Guide](docs/development.md) for separate installs, individual services and tests.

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

Run from the repository root. Pick checks that cover what you changed:

| Change | Command | Limits |
|---|---|---|
| Docs or examples | `npm run test:docs` | Checks links, formatting, README slices, CLI flags and example syntax. For the SDK site, also run `npm run check:docs-site-sync` and `npm run build:docs-site` |
| Local JS/TS edits | `make check` | Type checks, lint and nearby tests. Use `make check NO_SYNC=1` without a CodeGraph index. No matching tests is not a tested change |
| One app | `npm run test:api`, `npm run test:web`, `npm run test:node`, `npm run test:python` or `npm run test:desktop` | Choose the affected suite. `npm run test:quick` uses Git changes for selected Jest/Vitest suites only, not Python or desktop |
| Cross-package changes | `npm run test:unit`, `npm run typecheck:all`, `npm run lint:all` | Install dependencies per package. These do not replace integration or browser tests |
| Before pushing | `npm run check:precommit` or `npm run ci:preflight` | The optional first command checks file size, guard wiring, docs and types. The second runs the repository guard chain and type checks. Neither runs the full CI pipeline |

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
- Edit the bilingual [README](README.md) first. Run both extraction steps from [README Sync](.github/workflows/readme-sync.yml), including the navigation footers, and commit `README.en.md` and `README.zh.md` with the source. CI checks these files before merge.
- Add an entry link in [`docs/README.md`](docs/README.md) for every new user-facing doc to avoid orphan pages.
- Place one-off investigations, reports, or historical retrospectives in `docs/archive/` rather than the repository root.
- Run `npm run test:docs` before pushing to confirm all doc checks pass.

### 8. Pull Request Workflow

1. Branch off the latest `develop`, implement and verify your changes, and ensure every commit includes `Signed-off-by`.
2. Push your branch and open a Pull Request targeting `develop` (never directly against `main`).
3. Fill out the [PR template](.github/PULL_REQUEST_TEMPLATE.md). List the commands actually run, their results, and any integration or browser paths you could not verify.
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

**只改文档？** 不用启动服务。准备 Node.js、npm 和 Python 3 后，在根目录运行 `npm run test:docs`；生成文件的处理见[文档规范](#七文档规范)。只想先体验产品，请看[快速上手](docs/quickstart.md)。

### 二、环境准备

#### 运行时与工具链要求

| 工具 | 版本要求 | 说明 |
|---|---|---|
| Node.js + npm | Node.js `>=24` | 以[根清单](package.json) 的 `engines.node` 与 `packageManager` 为准 |
| Python | 推荐 `3.12` | `make install` 优先用 `uv`，否则回退到 `venv` 与 `pip`；运行执行器单测需在其虚拟环境额外安装[测试依赖](apps/executor-python/requirements-dev.txt) |
| Bash、Make、Docker 与 Docker Compose | 推荐 Compose `>=2.24.3` | PostgreSQL 和 Redis 运行在容器里，应用服务运行在宿主机 |

> 仓库不启用 workspace 依赖提升。请在对应的 JS/TS 项目目录用 npm 安装依赖，不要装在仓库根目录。`npm ci` 要求有锁文件；`packages/workbench-ui` 等源码包由宿主应用直接使用。

#### 快速启动本地栈

```bash
git clone https://github.com/LuluDeer/AutoCodeFlow.git
cd AutoCodeFlow
git switch develop
make install
```

1. 按[开发指南的配置对照表](docs/development.md#本地开发环境启动)准备根目录、API 与两端执行器的 `.env`。**根模板和 API 模板的数据库用户名、密码、库名不同**，必须先对齐。为开发环境单独生成密钥；同机调试使用 PULL 模式。
2. 在可信开发环境运行 `make dev`。它先运行迁移，再启动 API、Web 和两个执行器。Python 执行器会监听所有网卡。另开终端执行 `curl -fsS http://127.0.0.1:3105/api/health/ready`，新库可用 `admin` 与设置的初始密码登录[本地界面](http://localhost:5176)。
3. 按 `Ctrl-C` 停止应用，再用 `make infra-down` 停止基础设施并保留数据。

`make install` 不包含桌面端和共享包的依赖。按需安装、单服务调试和测试的步骤见[开发指南](docs/development.md)。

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

从仓库根目录按改动范围选命令，详见[开发指南的验证说明](docs/development.md#验证测试与质量门)：

| 改动 | 命令 | 注意事项 |
|---|---|---|
| 文档或示例 | `npm run test:docs` | 检查链接、格式、README 切片、CLI 参数和示例语法。涉及 SDK 站点时另跑 `npm run check:docs-site-sync`、`npm run build:docs-site` |
| 本地 JS/TS | `make check` | 类型检查、lint 和相邻单测。未配置 CodeGraph 索引时用 `make check NO_SYNC=1`，零命中不算已验证 |
| 单个应用 | `npm run test:api`、`npm run test:web`、`npm run test:node`、`npm run test:python` 或 `npm run test:desktop` | 按应用选择。`npm run test:quick` 只按 Git 改动选择部分 Jest / Vitest 套件，不含 Python 和桌面端 |
| 跨包 | `npm run test:unit`、`npm run typecheck:all`、`npm run lint:all` | 先安装各包依赖；不替代集成或浏览器验证 |
| 推送前 | `npm run check:precommit` 或 `npm run ci:preflight` | 前者检查源码体积、检查脚本接线、文档和类型；后者运行仓库检查链和类型检查。两者都不是完整 CI |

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
- 先改双语 [README](README.md)，再执行 [README Sync 工作流](.github/workflows/readme-sync.yml) 的英文和中文提取步骤（含尾部导航）。将生成的 `README.en.md` 和 `README.zh.md` 一并提交，合入前 CI 就会校验切片是否一致。
- 新增对外文档必须在 [`docs/README.md`](docs/README.md) 建立入口链接，避免产生无法触达的孤儿文档。
- 一次性调研、报告或历史复盘请放入 `docs/archive/`，不要直接新增在仓库根目录。
- 提交前运行 `npm run test:docs` 确认文档检查全部通过。

### 八、PR 提交流程

1. 从最新 `develop` 切出分支完成修改与自测，确认每个提交均包含 `Signed-off-by`。
2. 推送分支并向 `develop` 发起 Pull Request（不要直接指向 `main`）。
3. 完整填写 [PR 模板](.github/PULL_REQUEST_TEMPLATE.md)，在「测试与验证」中列出实际执行的命令、结果和未覆盖的集成或浏览器路径。
4. 等待 CI 全部通过，如有失败先对照上文排查并修正。
5. 及时响应维护者评审意见；合入后删除已合并的特性分支。

`main` 分支保持线性历史并禁止强推，常规变更合入 `develop` 后由维护者按 [发布流程](docs/atlas/08-workflows/release-process.md) 统一推进发版。

### 九、行为准则

参与 AutoCodeFlow 社区协作即代表你同意遵守 [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)。如遇骚扰或不当行为，请按该文档提供的私密渠道联系维护者。
